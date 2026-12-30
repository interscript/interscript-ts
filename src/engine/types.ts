/**
 * Engine contract — the seam between the public runtime and a map
 * execution core (interscript-ts#167).
 *
 * Two engines implement it:
 *
 *   - `HostEngine` (`./host.ts`) — the TypeScript ISC parser + RegExp
 *     executor over `LoadStrategy`s. The default; the host engine path
 *     is unchanged by the introduction of this seam.
 *   - `WasmEngine` (`./wasm.ts`) — the interscript-rs core compiled to
 *     WebAssembly (`interscript/engine-wasm`, shipped inside this
 *     package), fed ISC SOURCE through the same strategy contract.
 *
 * `configure({ engine })` selects one for the default runtime. The
 * runtime (`index.ts`) holds no engine-specific logic: adding an engine
 * is implementing this interface, not editing a switch (OCP).
 *
 * Engines are consumed through ONE loading contract — a strategy list
 * consulted in order, sync or async, `undefined` meaning "not mine" —
 * differing only in what a strategy yields: the host engine wants a
 * `CompiledMap` (`LoadStrategy`), the wasm engine wants the raw map
 * source (`SourceStrategy`). The ISC strategies carry both
 * (`iscStrategy(...).source`), so one strategies list serves either.
 */

import type { CompiledMap, DetectionResult, DetectOptions, SystemCode } from "../types.js"

/**
 * The strategy contract both engines share: `LoadStrategy` (compiled maps,
 * the host engine) and `SourceStrategy` (raw ISC source, the wasm engine),
 * with `SourceProvidingStrategy` / `sourceOf` bridging the two — the ISC
 * strategies carry both, so one strategies list serves either engine.
 */
export type { LoadStrategy, SourceStrategy, SourceProvidingStrategy } from "../loader.js"
export { sourceOf } from "../loader.js"

/**
 * What a loaded map looks like from an engine that has no `CompiledMap`.
 * Mirrors `MapInfo` of `interscript/engine-wasm`.
 */
export interface EngineMapInfo {
  readonly systemCode: SystemCode
  /** Executable stage names, sorted. */
  readonly stages: readonly string[]
  /** Named rulesets (ISC-WF-1 W1). */
  readonly rulesets: readonly string[]
  /**
   * The dependencies this map needed, as the ENGINE reports them. The wasm
   * engine lists import names (the `as` aliases and library names of its
   * `dependency` declarations), sorted — not the `CompiledMap.dependencies`
   * targets the host engine carries.
   */
  readonly dependencies: readonly string[]
  /** Declared languages (ISC-WF-1 W3); absent when the map declares none. */
  readonly languages?: readonly string[]
  /** Embedded test count. */
  readonly tests: number
}

/** A loaded map: the host engine's `CompiledMap`, or an engine's descriptor. */
export type LoadedMap = CompiledMap | EngineMapInfo

/** `true` when a loaded map is the host engine's compiled form. */
export function isCompiledMap(map: LoadedMap): map is CompiledMap {
  return "aliases" in map && "functions" in map
}

/**
 * The execution engine. `stage` is always explicit (the runtime applies
 * its `defaultStage` before delegating); `language` is the ISC-WF-1 W3
 * selection.
 */
export interface Engine {
  readonly kind: "host" | "wasm"

  /**
   * Pre-load a map (and its dependency closure) so later calls are
   * fast. Throws `MapNotFoundError` when no strategy has the map.
   * Sync strategies only — an async-only map raises `MapNotFoundError`
   * with the async hint (use `loadMapAsync`).
   */
  loadMap(systemCode: SystemCode): LoadedMap

  /** Async pre-load: awaited strategies, whole transitive closure. */
  loadMapAsync(systemCode: SystemCode): Promise<LoadedMap>

  /** Transliterate through a loaded (or synchronously loadable) map. */
  transliterate(systemCode: SystemCode, input: string, stage: string, language?: string): string

  /** Async transliterate: loads through async strategies first. */
  transliterateAsync(
    systemCode: SystemCode,
    input: string,
    stage: string,
    language?: string,
  ): Promise<string>

  /**
   * Every result of the to-side `any(...)` alternatives
   * (`Interscript.transliterate_each` parity), enumerated as Ruby's
   * cartesian product — the first choice varies slowest. Wasm engine
   * only: the host executor has no alternative enumeration and throws
   * `UnsupportedOperationError`.
   */
  transliterateEach(
    systemCode: SystemCode,
    input: string,
    stage: string,
    language?: string,
  ): string[]

  /** Maps currently loaded in the engine. */
  loadedMaps(): readonly SystemCode[]

  /**
   * Reverse-mode transliteration (`iscrs reverse`): run one named stage
   * of the document reversed (dependency documents reverse with it).
   * Both engines implement it; the wasm engine resolves the request like
   * `transliterate` (loaded document, else the loaded reversed-name
   * sibling).
   */
  reverse(systemCode: SystemCode, input: string, stage: string, language?: string): string

  /** Rank loaded (or `knownMaps`) maps by how well they explain `output`. */
  detect(
    input: string,
    output: string,
    opts?: DetectOptions,
    knownMaps?: Iterable<SystemCode>,
  ): DetectionResult[]

  /** Async detection — loads each candidate through `loadMapAsync`. */
  detectAsync(input: string, output: string, opts?: DetectOptions): Promise<DetectionResult[]>
}
