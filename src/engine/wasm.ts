/**
 * The wasm engine — `Engine` over `interscript/engine-wasm` (the
 * interscript-rs core shipped inside this package).
 *
 * The interscript-rs core (parse → build → the compiled-rule VM) compiled
 * to WebAssembly, behind the runtime's engine contract. Maps arrive as
 * ISC SOURCE through the same strategy list the host engine takes: the
 * adapter consults each strategy's `source` channel (see
 * `SourceProvidingStrategy`), walks the dependency closure with the
 * engine's own pure `mapDependencies`, and hands the closure to
 * `loadBundle`, which orders it dependency-first.
 *
 * Loading is lazy and per closure: nothing is parsed until a map is
 * addressed, and only the maps a call needs (minus the ones already in
 * the instance) are loaded. That is deliberate — wasm linear memory never
 * shrinks and runs ~150–250 B per byte of the largest map source parsed
 * in the instance (the whole corpus needs ~380 MiB; one 10-map closure
 * ~53 MiB; see docs/WASM-ENGINE.md). One `WasmEngine` = one wasm `Engine`
 * = one memory arena: hold one per tenant or per curated map set and
 * `dispose()` it to free the arena. Never point one at the whole corpus
 * in a memory-capped isolate.
 *
 * Gaps vs the host engine, by construction of the wasm facade:
 *   - ML funcall maps (rababa / secryst) fail in wasm (`unsupported: …`
 *     → `UnsupportedOperationError`); the host runs them through
 *     `transliterateAsync`.
 *   - `transliterateEach` exists only here — the host executor collapses
 *     `any(...)` to its first alternative and has no enumeration
 *     (it throws `UnsupportedOperationError`).
 *
 * The ruby reverse-name load fallback (`loadMap("x-Latn-Cyrl-y")` serving
 * the reverse of `x-Cyrl-Latn-y`, `DSL.parse` parity) IS served: the
 * adapter loads the forward closure when the requested code has no source
 * and calls the core with the requested (reversed) code — the core's own
 * `resolve()` reverses the loaded forward document (interscript-rs#76).
 * A real map always wins over an already-loaded reverse-name sibling.
 */

import type { DetectionResult, DetectOptions, SystemCode } from "../types.js"
import type { LoadStrategy } from "../loader.js"
import {
  DependencyMissingError,
  MapLogicError,
  MapNotFoundError,
  SystemConversionError,
  UnsupportedOperationError,
} from "../errors.js"
import { IscLoadError } from "../isc/types.js"
import { detectCandidates } from "../detector.js"
import { reverseName } from "../reverse.js"
import {
  type Engine,
  type EngineMapInfo,
  type LoadedMap,
  type SourceStrategy,
  sourceOf,
} from "./types.js"
import {
  bootWasmModule,
  bootWasmModuleSync,
  type WasmEngineInstance,
  type WasmEngineModule,
} from "./module.js"

export interface WasmEngineOptions {
  /**
   * The SAME strategies list the host engine takes. Only strategies with a
   * source channel are consulted (`iscStrategy`, `iscBundledStrategy`); a
   * JSON-IR strategy has no ISC source and is skipped.
   */
  readonly strategies?: readonly LoadStrategy[]
  /** Source strategies directly, when no CompiledMap-producing strategy is involved. */
  readonly sources?: readonly SourceStrategy[]
  /**
   * An initialised engine module — the browser / workerd path, where the
   * bytes arrive through the platform (a fetched `ArrayBuffer`, a bundler's
   * `CompiledWasm` import): the consumer runs `initSync` / `init` and hands
   * the namespace over. Without it, the adapter boots the vendored module
   * itself (Node: `initSync` over pre-read bytes).
   */
  readonly module?: WasmEngineModule
  /** Async bootstrap when `module` is absent and the platform needs a fetch. */
  readonly loadModule?: () => Promise<WasmEngineModule>
  /**
   * Pre-packed closures — `iscrs bundle` documents — loaded into the
   * engine before any strategy is consulted. The worker shape: one curated,
   * self-contained bundle per isolate, no per-request loading.
   */
  readonly bundles?: readonly string[]
  /**
   * Precompiled bundles — `iscrs bundle --compiled` documents
   * (`interscript-isc-compiled-bundle` v1) — loaded at boot like
   * `bundles`, but deserialized straight into built documents: no ISC
   * parse and no grammar compile in wasm (interscript-rs#87).
   */
  readonly compiledBundles?: readonly string[]
}

const BUNDLE_FORMAT = "interscript-isc-bundle"
const MAP_LOGIC_PREFIX = "map logic error: "
const NOT_LOCATED_PREFIX = "couldn't locate map"
const UNSUPPORTED_PREFIX = "unsupported: "

/**
 * Translate an engine error message into the typed hierarchy. The wasm
 * boundary carries `Display` strings of the rs `Error` enum (interscript-rs
 * `src/error.rs`); the prefixes are that enum's, one branch per class.
 * `unsupported: …` is the rs `Error::Unsupported` — an operation this
 * build cannot run (e.g. a `rababa` funcall in the `ml`-less wasm core):
 * `UnsupportedOperationError`, never a load error. Anything else is a map
 * that could not be built (parse failed / dependency cycle): the class the
 * host's ISC loader raises for a bad source. Callers prefix the map name
 * where the message lacks it.
 */
function engineError(message: string, systemCode: SystemCode): Error {
  if (message.startsWith(NOT_LOCATED_PREFIX)) return new MapNotFoundError(systemCode)
  if (message.startsWith(MAP_LOGIC_PREFIX))
    return new MapLogicError(message.slice(MAP_LOGIC_PREFIX.length))
  if (message.startsWith(UNSUPPORTED_PREFIX)) return new UnsupportedOperationError(message)
  return new IscLoadError(message)
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function isThenable(value: unknown): value is Promise<unknown> {
  return typeof (value as Promise<unknown> | undefined)?.then === "function"
}

export class WasmEngine implements Engine {
  readonly kind = "wasm" as const

  private readonly sources: readonly SourceStrategy[]
  private readonly moduleOption: WasmEngineModule | undefined
  private readonly loadModuleOption: (() => Promise<WasmEngineModule>) | undefined
  private readonly bundles: readonly string[]
  private readonly compiledBundles: readonly string[]
  /** Requested reverse-name code -> loaded forward code (`DSL.parse` fallback). */
  private readonly reverseAliases = new Map<SystemCode, SystemCode>()
  private core: WasmEngineInstance | undefined
  private disposed = false

  constructor(opts: WasmEngineOptions = {}) {
    const fromStrategies = (opts.strategies ?? [])
      .map(sourceOf)
      .filter((s): s is SourceStrategy => s !== undefined)
    this.sources = [...(opts.sources ?? []), ...fromStrategies]
    this.moduleOption = opts.module
    this.loadModuleOption = opts.loadModule
    this.bundles = opts.bundles ?? []
    this.compiledBundles = opts.compiledBundles ?? []
  }

  /** The crate version behind the engine (`version()` of the binary). */
  version(): string {
    return this.module().version()
  }

  /**
   * Linear memory currently reserved by the wasm instance, in bytes —
   * the high-water mark of every map parsed so far; it never shrinks.
   * `undefined` when the module cannot report it.
   */
  memoryBytes(): number | undefined {
    return this.module().memoryBytes?.()
  }

  /** Whether the wasm `Engine` instance exists (first use boots it). */
  isBooted(): boolean {
    return this.core !== undefined
  }

  /** Release the wasm `Engine`. The instance's linear memory goes with it. */
  dispose(): void {
    if (this.disposed) return
    this.core?.free()
    this.core = undefined
    this.disposed = true
  }

  // --------------------------------------------------------------------
  // Loading
  // --------------------------------------------------------------------

  loadMap(systemCode: SystemCode): LoadedMap {
    const core = this.liveCore()
    if (!core.hasMap(systemCode)) {
      this.commit(core, systemCode, this.resolveClosureSync(core, systemCode))
    }
    return this.info(core, systemCode)
  }

  async loadMapAsync(systemCode: SystemCode): Promise<LoadedMap> {
    const core = await this.boot()
    if (!core.hasMap(systemCode)) {
      this.commit(core, systemCode, await this.resolveClosureAsync(core, systemCode))
    }
    return this.info(core, systemCode)
  }

  /**
   * Load a precompiled bundle (`iscrs bundle --compiled` output,
   * `interscript-isc-compiled-bundle` v1) into the engine, booting it on
   * first use. Maps deserialize straight into built documents — no ISC
   * parse in wasm. Per-map tolerant: a map that fails to build, or a
   * malformed document, throws its typed error.
   */
  preloadCompiled(json: string): void {
    const core = this.liveCore()
    this.commitCompiledBundle(core, json, "(compiled bundle)")
  }

  /** Maps in the instance, dependencies included. */
  loadedMaps(): readonly SystemCode[] {
    const names = new Set(this.core?.mapNames() ?? [])
    for (const [alias, forward] of this.reverseAliases) {
      if (names.has(forward)) names.add(alias)
    }
    return [...names].sort()
  }

  // --------------------------------------------------------------------
  // Execution
  // --------------------------------------------------------------------

  transliterate(systemCode: SystemCode, input: string, stage: string, language?: string): string {
    const core = this.liveCore()
    this.loadMap(systemCode)
    return this.run(systemCode, () =>
      core.transliterateStage(systemCode, stage, input, language ?? null),
    )
  }

  async transliterateAsync(
    systemCode: SystemCode,
    input: string,
    stage: string,
    language?: string,
  ): Promise<string> {
    await this.loadMapAsync(systemCode)
    return this.run(systemCode, () =>
      this.liveCore().transliterateStage(systemCode, stage, input, language ?? null),
    )
  }

  transliterateEach(
    systemCode: SystemCode,
    input: string,
    stage: string,
    language?: string,
  ): string[] {
    const core = this.liveCore()
    this.loadMap(systemCode)
    return this.run(systemCode, () =>
      core.transliterateEach(systemCode, input, stage, language ?? null),
    )
  }

  reverse(systemCode: SystemCode, input: string, stage: string, language?: string): string {
    const core = this.liveCore()
    this.loadMap(systemCode)
    return this.run(systemCode, () =>
      core.transliterateReverse(systemCode, stage, input, language ?? null),
    )
  }

  detect(
    input: string,
    output: string,
    opts: DetectOptions = {},
    knownMaps?: Iterable<SystemCode>,
  ): DetectionResult[] {
    const candidates = [...(knownMaps ?? opts.systems ?? this.loadedMaps())]
    return detectCandidates(
      input,
      output,
      candidates,
      (code) => this.transliterate(code, input, "main"),
      opts,
    )
  }

  async detectAsync(
    input: string,
    output: string,
    opts: DetectOptions = {},
  ): Promise<DetectionResult[]> {
    const core = await this.boot()
    const candidates = [...(opts.systems ?? core.mapNames())]
    for (const code of candidates) {
      try {
        await this.loadMapAsync(code)
      } catch {
        // not loadable through the configured sources: skipped, exactly as
        // the sync detector skips a map it cannot run
      }
    }
    return detectCandidates(
      input,
      output,
      candidates,
      (code) => this.transliterate(code, input, "main"),
      opts,
    )
  }

  // --------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------

  private assertLive(): void {
    if (this.disposed) throw new Error("this wasm engine was disposed; create a new one")
  }

  /** The synchronously-booted instance (the Node path), booting on first use. */
  private liveCore(): WasmEngineInstance {
    this.assertLive()
    if (this.core) return this.core
    return this.start(this.module())
  }

  private async boot(): Promise<WasmEngineInstance> {
    this.assertLive()
    if (this.core) return this.core
    if (this.moduleOption) return this.start(this.moduleOption)
    if (this.loadModuleOption) return this.start(await this.loadModuleOption())
    return this.start(await bootWasmModule())
  }

  /** The module for the sync path: the consumer's, or the vendored one (boots it). */
  private module(): WasmEngineModule {
    return this.moduleOption ?? bootWasmModuleSync()
  }

  private start(mod: WasmEngineModule): WasmEngineInstance {
    const core = new mod.Engine()
    this.core = core
    for (const json of this.bundles) this.commitBundle(core, json, "(bundle)")
    for (const json of this.compiledBundles)
      this.commitCompiledBundle(core, json, "(compiled bundle)")
    return core
  }

  private run<T>(systemCode: SystemCode, call: () => T): T {
    try {
      return call()
    } catch (e) {
      // The boundary throws the rs `Display` string: typed by prefix. An
      // `Error` here is a runtime failure (a wasm panic, a JS bug) — wrapped
      // exactly as the host engine wraps one.
      if (e instanceof Error) {
        throw new SystemConversionError(`Transliteration failed for ${systemCode}: ${e.message}`, {
          cause: e,
        })
      }
      throw engineError(messageOf(e), systemCode)
    }
  }

  private info(core: WasmEngineInstance, systemCode: SystemCode): EngineMapInfo {
    const forward = this.reverseAliases.get(systemCode)
    const info = core.mapInfo(forward ?? systemCode)
    if (!info) throw new MapNotFoundError(systemCode)
    const out: EngineMapInfo = {
      // A reverse-name alias is a reversed document: its system code is
      // the forward code reversed, exactly as the host engine's
      // reverseMap reports it.
      systemCode: forward === undefined ? info.systemCode : reverseName(info.systemCode),
      stages: info.stages,
      rulesets: info.rulesets,
      dependencies: info.dependencies,
      tests: info.tests,
      ...(info.languages.length > 0 ? { languages: [...info.languages] } : {}),
    }
    return out
  }

  /**
   * The forward code behind a reverse-name request when the instance
   * already holds it (a pre-packed bundle, or an earlier load): records
   * the alias. Only consulted after the requested root has NO source of
   * its own — a real map always wins over its reverse-name sibling.
   */
  private reverseAlias(core: WasmEngineInstance, systemCode: SystemCode): SystemCode | undefined {
    const forward = reverseName(systemCode)
    if (forward === systemCode || !core.hasMap(forward)) return undefined
    this.reverseAliases.set(systemCode, forward)
    return forward
  }

  /**
   * The not-yet-loaded closure of `systemCode`, sources resolved
   * synchronously. A strategy returning a Promise is a miss here — the
   * root then raises `MapNotFoundError` with the async hint. A root no
   * strategy provides is retried under `reverseName` (`DSL.parse`
   * parity): the forward closure loads (or is already loaded), the alias
   * is recorded, and the core runs the requested (reversed) code against
   * its reverse-name fallback.
   */
  private resolveClosureSync(
    core: WasmEngineInstance,
    systemCode: SystemCode,
  ): Map<string, string> {
    try {
      return this.walkSync(systemCode)
    } catch (e) {
      if (!(e instanceof MapNotFoundError)) throw e
      const forward = reverseName(systemCode)
      if (forward === systemCode) throw e
      if (this.reverseAlias(core, systemCode) !== undefined) return new Map()
      let closure: Map<string, string>
      try {
        closure = this.walkSync(forward)
      } catch (forwardError) {
        if (forwardError instanceof MapNotFoundError) throw e
        throw forwardError
      }
      this.reverseAliases.set(systemCode, forward)
      return closure
    }
  }

  private walkSync(systemCode: SystemCode): Map<string, string> {
    const walk = this.walkOf(systemCode)
    let sawAsync = false
    for (let code = walk.next(); code !== undefined; code = walk.next()) {
      let source: string | undefined
      for (const strategy of this.sources) {
        const found = strategy(code)
        if (isThenable(found)) {
          sawAsync = true
          continue
        }
        if (found !== undefined) {
          source = found
          break
        }
      }
      if (source === undefined) throw this.miss(systemCode, code, sawAsync)
      walk.visit(code, source)
    }
    return walk.closure
  }

  /** The async twin of `resolveClosureSync`, reverse-name fallback included. */
  private async resolveClosureAsync(
    core: WasmEngineInstance,
    systemCode: SystemCode,
  ): Promise<Map<string, string>> {
    try {
      return await this.walkAsync(systemCode)
    } catch (e) {
      if (!(e instanceof MapNotFoundError)) throw e
      const forward = reverseName(systemCode)
      if (forward === systemCode) throw e
      if (this.reverseAlias(core, systemCode) !== undefined) return new Map()
      let closure: Map<string, string>
      try {
        closure = await this.walkAsync(forward)
      } catch (forwardError) {
        if (forwardError instanceof MapNotFoundError) throw e
        throw forwardError
      }
      this.reverseAliases.set(systemCode, forward)
      return closure
    }
  }

  private async walkAsync(systemCode: SystemCode): Promise<Map<string, string>> {
    const walk = this.walkOf(systemCode)
    for (let code = walk.next(); code !== undefined; code = walk.next()) {
      let source: string | undefined
      for (const strategy of this.sources) {
        const found = await strategy(code)
        if (found !== undefined) {
          source = found
          break
        }
      }
      if (source === undefined) throw this.miss(systemCode, code, false)
      walk.visit(code, source)
    }
    return walk.closure
  }

  /**
   * A closure walk in progress: BFS over declared dependencies, skipping
   * maps the instance already holds. Insertion order is the walk order;
   * `loadBundle` orders the build itself.
   */
  private walkOf(root: SystemCode): {
    readonly closure: Map<string, string>
    next(): SystemCode | undefined
    visit(code: SystemCode, source: string): void
  } {
    const mod = this.module()
    const core = this.liveCore()
    const closure = new Map<string, string>()
    const seen = new Set<SystemCode>([root])
    const queue: SystemCode[] = [root]
    return {
      closure,
      next: () => queue.shift(),
      visit: (code, source) => {
        closure.set(code, source)
        let deps: string[]
        try {
          deps = mod.mapDependencies(source)
        } catch (e) {
          // the source does not parse — the engine cannot even walk it
          throw engineError(`${code}: ${messageOf(e)}`, code)
        }
        for (const dep of deps) {
          if (seen.has(dep) || core.hasMap(dep)) continue
          seen.add(dep)
          queue.push(dep)
        }
      },
    }
  }

  /** A missing ROOT is `MapNotFoundError`; a missing dependency names itself. */
  private miss(root: SystemCode, code: SystemCode, sawAsync: boolean): Error {
    if (code !== root) return new DependencyMissingError(code)
    return new MapNotFoundError(root, { asyncLoadersConfigured: sawAsync })
  }

  /** Load a resolved closure (`{name: source}`) into the instance. */
  private commit(core: WasmEngineInstance, root: SystemCode, closure: Map<string, string>): void {
    if (closure.size === 0) return
    const bundle = JSON.stringify({
      format: BUNDLE_FORMAT,
      version: 1,
      maps: Object.fromEntries(closure),
    })
    this.commitBundle(core, bundle, root)
  }

  private commitBundle(core: WasmEngineInstance, json: string, root: SystemCode): void {
    this.checkBundleReport(core.loadBundle(json), root)
  }

  private commitCompiledBundle(core: WasmEngineInstance, json: string, root: SystemCode): void {
    let report: ReturnType<WasmEngineInstance["loadCompiledBundle"]>
    try {
      report = core.loadCompiledBundle(json)
    } catch (e) {
      // The boundary throws the rs `Display` string (`map logic error:
      // invalid compiled bundle: …` for a malformed document): typed by
      // prefix, like every other engine error.
      throw engineError(messageOf(e), root)
    }
    this.checkBundleReport(report, root)
  }

  private checkBundleReport(
    report: ReturnType<WasmEngineInstance["loadBundle"]>,
    root: SystemCode,
  ): void {
    if (report.ok) return
    // Per-map tolerant on the rs side, loud here: the host's loader throws
    // on a map that does not build. Prefer the failure of the map that was
    // asked for; a dependency's failure row names itself.
    const failures = report.failures
    const own = failures.find((f) => f.startsWith(`${root}: `))
    // A failure row is `"map name: error"` — the name stays in the message.
    throw engineError(own ?? failures[0] ?? `${root}: bundle did not load`, root)
  }
}

/** `configure({ engine: wasmEngine({ strategies: [...] }) })`. */
export function wasmEngine(opts: WasmEngineOptions = {}): WasmEngine {
  return new WasmEngine(opts)
}
