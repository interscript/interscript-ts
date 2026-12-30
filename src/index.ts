/**
 * Public API surface of Interscript-TS.
 *
 * Mirrors `interscript-ruby/lib/interscript.rb`:
 *   - transliterate(systemCode, input)
 *   - loadMap(systemCode)
 *   - detect(input, output)
 *
 * The runtime is configured with a map loader (`strategies`) and an
 * execution engine. Callers can supply their own strategies (e.g. for
 * browser fetch, for fs reads) without modifying the interpreter (OCP),
 * and select the engine: the interscript-rs core compiled to WebAssembly
 * (the default; see docs/WASM-ENGINE.md) or the deprecated host TypeScript
 * executor (`engine: "host"`). The runtime below holds no engine logic —
 * it applies the default stage, keeps the host executor for ML funcall
 * maps through `transliterateAsync`, and delegates.
 */

import type { DetectionResult, DetectOptions, SystemCode } from "./types.js"
import type { LoadStrategy } from "./loader.js"
import { HostEngine } from "./engine/host.js"
import { WasmEngine } from "./engine/wasm.js"
import { IscLoadError as IscLoadErrorValue } from "./isc/types.js"
import type { Engine, LoadedMap } from "./engine/types.js"

export {
  InterscriptError,
  MapNotFoundError,
  SystemConversionError,
  DependencyMissingError,
  MapLogicError,
  UnsupportedOperationError,
} from "./errors.js"
export type {
  CompiledMap,
  CompiledMapJson,
  DetectionResult,
  DetectOptions,
  FunctionDef,
  MapInfo,
  SystemCode,
  Stage,
  Rule,
  Item,
  SubRule,
  RunRule,
  FuncallRule,
  ParallelRule,
  SequentialRule,
  StringItem,
  CaptureGroupItem,
  CaptureRefItem,
  AliasItem,
  AnyItem,
  GroupItem,
  RepeatItem,
  StageItem,
} from "./types.js"
export type { LoadStrategy, MapLoader } from "./loader.js"
// Only re-export browser-safe loaders from the main entry. Filesystem
// strategies live in `./loaders.node.ts` and pull in `node:fs`; importing
// them via the main entry would break browser bundles. Node callers
// (CLI, server tests) should import directly from `./loaders.node.js`.
export { normaliseMap, bundledStrategy } from "./loaders.js"
export { httpStrategy, type HttpStrategyOptions } from "./http-loader.js"
export {
  iscStrategy,
  iscBundledStrategy,
  iscSourceLoader,
  type IscStrategyOptions,
} from "./isc/loader.js"
export type {
  IscDocument,
  IscItem,
  IscRule,
  IscRuleset,
  IscStage,
  IscStageItem,
  IscTest,
  IscConstraint,
} from "./isc/types.js"
export { parseIsc } from "./isc/parser.js"
export { IscParseError, IscLoadError } from "./isc/types.js"
export { iscToCompiledMap, type IscToCompiledMapOptions } from "./isc/converter.js"
export { expandDocument, requiredDependencyDocs, type DependencyDocResolver } from "./isc/expand.js"
export { reverseName, reverseMap } from "./reverse.js"
export { setRababaConfig, resetRababaConfigs, type RababaConfigEntry } from "./stdlib/ml.js"
export { isCompiledMap } from "./engine/types.js"
export type {
  Engine,
  EngineMapInfo,
  LoadedMap,
  SourceStrategy,
  SourceProvidingStrategy,
} from "./engine/types.js"
export { sourceOf } from "./loader.js"
export { WasmEngine, wasmEngine, type WasmEngineOptions } from "./engine/wasm.js"
export type { WasmEngineModule, WasmEngineInstance } from "./engine/module.js"

export interface InterscriptConfig {
  /** Strategies consulted in order when loading a map. */
  readonly strategies?: LoadStrategy[]
  /** Default stage to execute if not specified. Default: "main". */
  readonly defaultStage?: string
  /**
   * The execution engine (interscript-ts#167). `"wasm"` and an omitted
   * option both mean the interscript-rs core compiled to WebAssembly over
   * the SAME strategies list (their source channels); pass a
   * `wasmEngine(...)` instance to configure it further (pre-packed
   * bundles, a platform-initialised module, ...). `"host"` selects the
   * legacy TypeScript parser + RegExp executor — deprecated for
   * transliteration (interscript-ts#168) and kept for ML funcall maps,
   * which the wasm build does not carry; the runtime routes those to the
   * host executor automatically.
   */
  readonly engine?: Engine | "host" | "wasm"
}

const DEFAULT_STAGE = "main"

/** Resolve the configured engine selection into an `Engine`. */
let hostDeprecationWarned = false
function warnHostDeprecated(): void {
  if (hostDeprecationWarned) return
  hostDeprecationWarned = true
  console.warn(
    '[interscript] engine: "host" selects the deprecated TypeScript executor ' +
      "(interscript-ts#168). The wasm engine is the default — omit `engine` — and is " +
      "byte-identical on the golden capture. The host executor is kept for ML funcall " +
      "maps, which the runtime routes to it automatically.",
  )
}

function selectEngine(config: InterscriptConfig): Engine {
  const engine = config.engine
  if (engine === "host") {
    warnHostDeprecated()
    return new HostEngine(config.strategies ?? [])
  }
  if (engine === undefined || engine === "wasm") {
    return new WasmEngine({ strategies: config.strategies ?? [] })
  }
  return engine
}

/** The wasm facade's message for a map it cannot build (an ML funcall map). */
function isFuncallUnsupported(e: unknown): boolean {
  return e instanceof IscLoadErrorValue && /unsupported: funcall/.test(e.message)
}

class InterscriptRuntime {
  private readonly _engine: Engine
  private readonly _strategies: LoadStrategy[]
  private readonly defaultStage: string
  /** Lazily created for ML funcall maps when the wasm engine is selected. */
  private _host?: HostEngine

  constructor(config: InterscriptConfig = {}) {
    this._strategies = config.strategies ?? []
    this._engine = selectEngine(config)
    this.defaultStage = config.defaultStage ?? DEFAULT_STAGE
  }

  private host(): HostEngine {
    this._host ??= new HostEngine(this._strategies)
    return this._host
  }

  /** The configured engine (`kind` tells host from wasm). */
  get engine(): Engine {
    return this._engine
  }

  /**
   * Pre-load a map so subsequent transliterate() calls are fast.
   * Throws MapNotFoundError if the map can't be located.
   *
   * Host engine: returns the compiled map. Both engines carry the ruby
   * `Interscript::DSL.parse` reverse-name fallback (a missing map whose
   * reverse-named sibling exists runs that sibling reversed). Wasm
   * engine: loads the map's closure into the wasm instance and returns
   * its descriptor.
   */
  loadMap(systemCode: SystemCode): LoadedMap {
    return this._engine.loadMap(systemCode)
  }

  /** Async pre-load. Required when async strategies (HTTP) are configured
   * and the map isn't already cached. */
  loadMapAsync(systemCode: SystemCode): Promise<LoadedMap> {
    return this._engine.loadMapAsync(systemCode)
  }

  /**
   * Transliterate `input` using `systemCode`. Loads the map on first use,
   * caches it.
   *
   * `language` (ISC-WF-1 W3): selects one of the map's declared
   * languages. When given and declared, `when`-guarded rules listing it
   * apply and all other guarded rules are inert; when omitted (or
   * undeclared), every guarded rule is inert.
   */
  transliterate(systemCode: SystemCode, input: string, stage?: string, language?: string): string {
    return this._engine.transliterate(systemCode, input, stage ?? this.defaultStage, language)
  }

  /**
   * Async transliterate. Required when the configured strategies include
   * async loaders (e.g. httpStrategy) and the map may not be cached.
   * Also handles ML-powered maps (rababa, secryst) — use this instead
   * of transliterate() for any map that might contain ML funcalls.
   */
  async transliterateAsync(
    systemCode: SystemCode,
    input: string,
    stage?: string,
    language?: string,
  ): Promise<string> {
    try {
      return await this._engine.transliterateAsync(
        systemCode,
        input,
        stage ?? this.defaultStage,
        language,
      )
    } catch (e) {
      if (this._engine instanceof WasmEngine && isFuncallUnsupported(e)) {
        return this.host().transliterateAsync(
          systemCode,
          input,
          stage ?? this.defaultStage,
          language,
        )
      }
      throw e
    }
  }

  /**
   * Every possible result of `transliterate` (`Interscript.transliterate_each`
   * parity): the to-side `any(...)` alternatives enumerated as Ruby's
   * cartesian product — the first choice varies slowest. Wasm engine only;
   * the host executor throws `UnsupportedOperationError`.
   */
  transliterateEach(
    systemCode: SystemCode,
    input: string,
    stage?: string,
    language?: string,
  ): string[] {
    return this._engine.transliterateEach(systemCode, input, stage ?? this.defaultStage, language)
  }

  /**
   * Reverse-mode transliteration — the `iscrs reverse` analog: load the
   * map, reverse the document (mirroring rs `reverse_document`, which
   * recursively reverses embedded dependency documents — here the whole
   * dependency closure is reversed and served to execution), then run one
   * stage of the reversed document. Both engines serve it.
   */
  reverse(systemCode: SystemCode, input: string, stage?: string, language?: string): string {
    return this._engine.reverse(systemCode, input, stage ?? this.defaultStage, language)
  }

  /** List all maps currently loaded in the engine. */
  loadedMaps(): readonly SystemCode[] {
    return this._engine.loadedMaps()
  }

  /**
   * Detect which transliteration system best explains how `input` became
   * `output`. Returns candidates ranked by edit distance.
   *
   * Iterates every loaded map; for large map sets, supply `mapPattern`
   * to pre-filter.
   */
  detect(
    input: string,
    output: string,
    opts: DetectOptions = {},
    knownMaps?: Iterable<SystemCode>,
  ): DetectionResult[] {
    return this._engine.detect(input, output, opts, knownMaps)
  }

  /** Async detection — loads candidates through `loadMapAsync`. */
  detectAsync(input: string, output: string, opts: DetectOptions = {}): Promise<DetectionResult[]> {
    return this._engine.detectAsync(input, output, opts)
  }
}

let defaultRuntime: InterscriptRuntime | undefined

/** Configure the default runtime with custom strategies / engine. */
export function configure(config: InterscriptConfig): void {
  defaultRuntime = new InterscriptRuntime(config)
}

function runtime(): InterscriptRuntime {
  if (!defaultRuntime) {
    defaultRuntime = new InterscriptRuntime()
  }
  return defaultRuntime
}

/** The default runtime's engine (`kind` is `"host"` or `"wasm"`). */
export function engine(): Engine {
  return runtime().engine
}

/** Public API — mirrors Interscript.transliterate from Ruby. */
export function transliterate(
  systemCode: SystemCode,
  input: string,
  stage?: string,
  language?: string,
): string {
  return runtime().transliterate(systemCode, input, stage, language)
}

/**
 * Async transliterate. Use when async strategies (httpStrategy) are
 * configured and the map may not be in the cache yet.
 */
export function transliterateAsync(
  systemCode: SystemCode,
  input: string,
  stage?: string,
  language?: string,
): Promise<string> {
  return runtime().transliterateAsync(systemCode, input, stage, language)
}

/**
 * Public API — mirrors Interscript.transliterate_each: every possible
 * result of `transliterate`, enumerated as Ruby's cartesian product of the
 * to-side `any(...)` alternatives (first choice varies slowest).
 */
export function transliterateEach(
  systemCode: SystemCode,
  input: string,
  stage?: string,
  language?: string,
): string[] {
  return runtime().transliterateEach(systemCode, input, stage, language)
}

/**
 * Public API — reverse-mode transliteration (`iscrs reverse`): load
 * `systemCode`, reverse the document (dependencies reverse with the
 * parent), and transliterate `input` through it.
 */
export function reverse(
  systemCode: SystemCode,
  input: string,
  stage?: string,
  language?: string,
): string {
  return runtime().reverse(systemCode, input, stage, language)
}

/**
 * Public API — mirrors Interscript.load. Pre-loads a map into the
 * configured engine. The host engine returns its `CompiledMap`; the wasm
 * engine an `EngineMapInfo` descriptor (`isCompiledMap` tells them apart).
 */
export function loadMap(systemCode: SystemCode): LoadedMap {
  return runtime().loadMap(systemCode)
}

/** Async version — needed when async strategies may be used. */
export function loadMapAsync(systemCode: SystemCode): Promise<LoadedMap> {
  return runtime().loadMapAsync(systemCode)
}

/** Public API — mirrors Interscript.detect. */
export function detect(input: string, output: string, opts?: DetectOptions): DetectionResult[] {
  return runtime().detect(input, output, opts)
}

/**
 * Public API — async detection over a candidate catalogue. Loads each
 * candidate (`opts.systems`, else everything ever loaded) through the
 * async strategies, so ISC/HTTP-backed catalogues need no preloading.
 */
export function detectAsync(
  input: string,
  output: string,
  opts?: DetectOptions,
): Promise<DetectionResult[]> {
  return runtime().detectAsync(input, output, opts)
}

/** Reset the default runtime (mainly for tests). */
export function reset(): void {
  defaultRuntime = undefined
}
