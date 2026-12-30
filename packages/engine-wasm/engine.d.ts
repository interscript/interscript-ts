/* tslint:disable */
/* eslint-disable */

/**
 * The map runtime: a name-keyed set of loaded ISC map documents.
 */
export class Engine {
    free(): void;
    [Symbol.dispose](): void;
    hasMap(name: string): boolean;
    /**
     * Load a self-contained map bundle (`iscrs bundle` output, or any
     * `{"format":"interscript-isc-bundle","version":1,"maps":{...}}`
     * document). Maps build dependency-first. Per-map tolerant: one
     * unbuildable map fails itself and its importers, and the report
     * says which — the rest of the bundle still loads. Only a malformed
     * bundle document throws.
     */
    loadBundle(json: string): LoadReport;
    /**
     * Load a PRECOMPILED bundle (`iscrs bundle --compiled` output, or
     * any `{"format":"interscript-isc-compiled-bundle","version":1,
     * "maps":{...}}` document): maps deserialize straight into built
     * documents — no ISC parse, no grammar compile. Same dependency-first,
     * per-map tolerant report as `loadBundle`.
     */
    loadCompiledBundle(json: string): LoadReport;
    /**
     * Load one map source under `name` (the address transliteration
     * uses). Its dependencies must already be loaded — the error names
     * every one that is not. Loading an existing name replaces it.
     */
    loadMap(name: string, source: string): MapInfo;
    /**
     * How many maps are loaded (dependencies included).
     */
    mapCount(): number;
    /**
     * The `MapInfo` of a loaded map, or `undefined`.
     */
    mapInfo(name: string): MapInfo | undefined;
    /**
     * Loaded map names, sorted.
     */
    mapNames(): string[];
    /**
     * An empty engine. Maps arrive through `loadMap` / `loadBundle`.
     */
    constructor();
    /**
     * Run a loaded map's embedded tests.
     */
    runMapTests(name: string): TestReport;
    /**
     * Executable stage names of a loaded map, sorted.
     */
    stageNames(name: string): string[];
    /**
     * `Interscript.transliterate_each(map, string)` — every result of
     * the to-side `any(...)` alternatives, enumerated as Ruby's
     * cartesian product (first choice varies slowest). `stage` defaults
     * to `main`; `language` is the ISC-WF-1 W3 selection
     * (`undefined`/`null` = none).
     */
    transliterateEach(name: string, text: string, stage?: string | null, language?: string | null): string[];
    /**
     * ISC-WF-1 W3: transliterate with a language selection. Passing
     * `undefined`/`null` is no selection; selecting a language the map
     * does not declare behaves like no selection.
     */
    transliterateLang(name: string, text: string, language?: string | null): string;
    /**
     * Reverse-mode transliteration (`iscrs reverse`): run one named
     * stage of the document REVERSED (`Document#reverse` parity;
     * dependencies reverse with it). `name` resolves like
     * `transliterateStage` — the loaded document, else the loaded
     * reversed-name sibling reversed — and the resolved document is
     * reversed before execution.
     */
    transliterateReverse(name: string, stage: string, text: string, language?: string | null): string;
    /**
     * Run one named stage of a loaded map.
     */
    transliterateStage(name: string, stage: string, text: string, language?: string | null): string;
    /**
     * `Interscript.transliterate(map, string)` — stage `main`, no
     * language selection.
     */
    transliterate(name: string, text: string): string;
}

/**
 * What a `loadBundle` call produced — the maps that built and the maps
 * that did not, with the reason.
 */
export class LoadReport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * How many maps did not build.
     */
    readonly failed: number;
    /**
     * `"map name: error"` per failed map, sorted by name — the boot log
     * line a worker owes its operator.
     */
    readonly failures: string[];
    /**
     * The names that built, sorted.
     */
    readonly loadedNames: string[];
    /**
     * How many maps the bundle brought into the engine (dependencies
     * included).
     */
    readonly loaded: number;
    /**
     * True when every map built.
     */
    readonly ok: boolean;
}

/**
 * What a loaded map looks like from the outside.
 */
export class MapInfo {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The whole record as a JSON string (for hosts that would rather
     * log or forward one value).
     */
    toJson(): string;
    /**
     * The dependency documents this map needed, sorted.
     */
    readonly dependencies: string[];
    /**
     * ISC-WF-1 W3 declared languages.
     */
    readonly languages: string[];
    readonly name: string;
    /**
     * ISC-WF-1 W1 named rulesets.
     */
    readonly rulesets: string[];
    readonly stages: string[];
    /**
     * The `system "..."` code the map source declares.
     */
    readonly systemCode: string;
    /**
     * Embedded test count.
     */
    readonly tests: number;
}

/**
 * A map's embedded test run.
 */
export class TestReport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly failed: number;
    readonly failures: string[];
    /**
     * `passed > 0 && failed == 0` — a map with no tests is not a pass.
     */
    readonly ok: boolean;
    readonly passed: number;
}

/**
 * `Engine::loadBundle` on the process-wide default engine.
 */
export function loadBundle(json: string): LoadReport;

/**
 * `Engine::loadCompiledBundle` on the process-wide default engine.
 */
export function loadCompiledBundle(json: string): LoadReport;

/**
 * `Engine::loadMap` on the process-wide default engine.
 */
export function loadMap(name: string, source: string): MapInfo;

/**
 * The `dependency "x"` targets a map SOURCE declares, in declaration
 * order — the closure walker a lazy host uses to know what to fetch
 * before it can load a map. Pure: nothing is loaded.
 */
export function mapDependencies(source: string): string[];

/**
 * Names of the maps currently loaded in the default engine, sorted.
 */
export function mapNames(): string[];

/**
 * `Engine::runMapTests` on the process-wide default engine.
 */
export function runMapTests(name: string): TestReport;

/**
 * Install the panic hook. `#[wasm_bindgen(start)]` makes the generated
 * glue call this on EVERY bootstrap path (`init`, `initSync`), so a
 * panic reaches the console as a message instead of a bare
 * `RuntimeError: unreachable`.
 */
export function start(): void;

/**
 * `Engine::transliterate` on the process-wide default engine.
 */
export function transliterate(name: string, text: string): string;

/**
 * `Engine::transliterateEach` on the process-wide default engine.
 */
export function transliterateEach(name: string, text: string, stage?: string | null, language?: string | null): string[];

/**
 * `Engine::transliterateReverse` on the process-wide default engine.
 */
export function transliterateReverse(name: string, stage: string, text: string, language?: string | null): string;

/**
 * The crate version that produced this binary — the value to record
 * next to a parity sha.
 */
export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly iscrs_alloc: (a: number) => number;
    readonly iscrs_engine_free: (a: number) => void;
    readonly iscrs_engine_new: () => number;
    readonly iscrs_free: (a: number, b: number) => void;
    readonly iscrs_has_map: (a: number, b: number, c: number) => number;
    readonly iscrs_last_error: (a: number, b: number, c: number) => number;
    readonly iscrs_last_load_report: (a: number, b: number, c: number) => number;
    readonly iscrs_load_bundle: (a: number, b: number, c: number) => number;
    readonly iscrs_load_compiled_bundle: (a: number, b: number, c: number) => number;
    readonly iscrs_load_map: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly iscrs_map_count: (a: number) => number;
    readonly iscrs_map_info: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly iscrs_map_names: (a: number, b: number, c: number) => number;
    readonly iscrs_run_map_tests: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly iscrs_transliterate: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly iscrs_transliterate_each: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly iscrs_transliterate_lang: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly iscrs_transliterate_reverse: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly iscrs_transliterate_reverse_stage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly iscrs_transliterate_stage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly iscrs_version: (a: number, b: number) => number;
    readonly __wbg_engine_free: (a: number, b: number) => void;
    readonly __wbg_loadreport_free: (a: number, b: number) => void;
    readonly __wbg_mapinfo_free: (a: number, b: number) => void;
    readonly __wbg_testreport_free: (a: number, b: number) => void;
    readonly engine_hasMap: (a: number, b: number, c: number) => number;
    readonly engine_loadBundle: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_loadCompiledBundle: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_loadMap: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly engine_mapCount: (a: number) => number;
    readonly engine_mapInfo: (a: number, b: number, c: number) => number;
    readonly engine_mapNames: (a: number) => [number, number];
    readonly engine_new: () => number;
    readonly engine_runMapTests: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_stageNames: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_transliterate: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly engine_transliterateEach: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly engine_transliterateLang: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly engine_transliterateReverse: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly engine_transliterateStage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly loadBundle: (a: number, b: number) => [number, number, number];
    readonly loadCompiledBundle: (a: number, b: number) => [number, number, number];
    readonly loadMap: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly loadreport_failed: (a: number) => number;
    readonly loadreport_failures: (a: number) => [number, number];
    readonly loadreport_loaded: (a: number) => number;
    readonly loadreport_loadedNames: (a: number) => [number, number];
    readonly loadreport_ok: (a: number) => number;
    readonly mapDependencies: (a: number, b: number) => [number, number, number, number];
    readonly mapNames: () => [number, number];
    readonly mapinfo_dependencies: (a: number) => [number, number];
    readonly mapinfo_languages: (a: number) => [number, number];
    readonly mapinfo_name: (a: number) => [number, number];
    readonly mapinfo_rulesets: (a: number) => [number, number];
    readonly mapinfo_stages: (a: number) => [number, number];
    readonly mapinfo_systemCode: (a: number) => [number, number];
    readonly mapinfo_tests: (a: number) => number;
    readonly mapinfo_toJson: (a: number) => [number, number];
    readonly runMapTests: (a: number, b: number) => [number, number, number];
    readonly start: () => void;
    readonly testreport_failed: (a: number) => number;
    readonly testreport_failures: (a: number) => [number, number];
    readonly testreport_ok: (a: number) => number;
    readonly testreport_passed: (a: number) => number;
    readonly transliterate: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly transliterateEach: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly transliterateReverse: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly version: () => [number, number];
    readonly parsanol_c_last_error: () => number;
    readonly parsanol_c_parse: (a: bigint, b: number, c: number, d: number) => number;
    readonly parsanol_c_parse_len: (a: bigint, b: number, c: number, d: number, e: number) => number;
    readonly parsanol_c_register: (a: number) => bigint;
    readonly parsanol_c_release: (a: bigint) => void;
    readonly parsanol_grammar_atom_count: (a: number) => number;
    readonly parsanol_grammar_free: (a: number) => void;
    readonly parsanol_grammar_new: (a: number) => number;
    readonly parsanol_grammar_new_with_error: (a: number, b: number) => number;
    readonly parsanol_grammar_root: (a: number) => number;
    readonly parsanol_parg_error: (a: number, b: number) => number;
    readonly parsanol_parg_export: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_free: (a: number) => void;
    readonly parsanol_parg_generate: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_parse: (a: number, b: number) => number;
    readonly parsanol_parg_parse_recovering: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_parse_with_compatibility: (a: number, b: number, c: number, d: number) => number;
    readonly parsanol_parg_parse_with_reporter: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly parsanol_parse: (a: number, b: number, c: number) => number;
    readonly parsanol_parse_end_pos: (a: number, b: number) => number;
    readonly parsanol_parse_simple: (a: number, b: number) => number;
    readonly parsanol_result_ast_json: (a: number) => number;
    readonly parsanol_result_end_pos: (a: number) => number;
    readonly parsanol_result_error: (a: number) => number;
    readonly parsanol_result_free: (a: number) => void;
    readonly parsanol_result_success: (a: number) => number;
    readonly parsanol_version: () => number;
    readonly parsanol_string_free: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
