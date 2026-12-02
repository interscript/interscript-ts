/**
 * The ONE import site of `@interscript/engine-wasm` — the interscript-rs
 * core compiled to WebAssembly (`src/wasm.rs` in interscript-rs, feature
 * `wasm`; the API is documented in that repo's `tools/wasm/README.md`).
 *
 * Vendored, not published: the dependency is `file:packages/engine-wasm`
 * until the owner-gated publish. Nothing here knows that — the import is
 * the bare specifier, so swapping in the published package is a
 * package.json change, not a source change (build record, hashes and the
 * swap path: `packages/engine-wasm/PROVENANCE.md`).
 *
 * Boot contract: the `--target web` glue exposes `initSync` (bytes or a
 * compiled module, no fetch) and an async default init (fetches the
 * `.wasm` next to the glue). The glue is a process-wide singleton —
 * `initSync` returns the live instance when called again — so booting
 * once per process is both necessary and sufficient; every `WasmEngine`
 * owns its own `Engine` over that one instance, and an `Engine` is the
 * unit of isolation (hold one per tenant, drop it to free its maps).
 *
 * Node: there is no fetch for package paths, so the bytes are pre-read.
 * The binary is deliberately NOT in the package's `exports` map, so it is
 * addressed by resolving the exported `./package.json` subpath. The
 * `node:fs` / `node:module` / `node:path` builtins are reached through
 * `process.getBuiltinModule`, never through an import specifier: this
 * module sits in the browser-safe main entry graph, and a `node:` specifier
 * is flagged by every browser bundler (the same reason the filesystem
 * strategies live in `./loaders.node.ts`).
 */

import type { Engine as WasmEngineClass } from "@interscript/engine-wasm"

/** The subset of the `@interscript/engine-wasm` namespace the adapter uses. */
export interface WasmEngineModule {
  readonly Engine: typeof WasmEngineClass
  /** The `dependency "x"` targets a map SOURCE declares (the closure walker). */
  mapDependencies(source: string): string[]
  /** The crate version that built the binary. */
  version(): string
  /** Linear memory reserved by the initialised instance, in bytes (never shrinks). */
  memoryBytes?(): number
}

/** An owned engine instance (`new Engine()`); the unit of isolation. */
export type WasmEngineInstance = InstanceType<WasmEngineModule["Engine"]>

/** The package's namespace, as the dynamic import yields it. */
interface WasmNamespace {
  Engine: typeof WasmEngineClass
  mapDependencies(source: string): string[]
  version(): string
  initSync(module: { module: Uint8Array }): WasmExports
  default(): Promise<WasmExports>
}

/** What `initSync` / `init` return — the instance exports (the memory is all we read). */
interface WasmExports {
  readonly memory: { readonly buffer: ArrayBuffer }
}

interface NodeProcess {
  readonly versions?: { readonly node?: string }
  readonly getBuiltinModule?: (id: string) => unknown
}

const nodeProcess = (): NodeProcess | undefined =>
  typeof process === "undefined" ? undefined : (process as NodeProcess)

/** A Node builtin reached without an import specifier (absent off Node). */
function nodeBuiltin<T>(id: string, probe: (value: T) => boolean): T | undefined {
  const value = nodeProcess()?.getBuiltinModule?.(id) as T | undefined
  return value && probe(value) ? value : undefined
}

interface NodeFs {
  readFileSync(path: string): Uint8Array
}
interface NodePath {
  dirname(path: string): string
  join(...parts: string[]): string
}
interface NodeModule {
  createRequire(url: string | URL): NodeRequire
}

function notBootable(what: string): Error {
  return new Error(
    `the wasm engine could not boot (${what}). In Node the default loader needs ` +
      `Node >= 20.19 (require(esm) + process.getBuiltinModule); elsewhere hand the ` +
      `engine an initialised module: wasmEngine({ module }) — see docs/WASM-ENGINE.md`,
  )
}

/** Wrap the namespace and the initialised exports as the adapter's module. */
function wrap(mod: WasmNamespace, exports: WasmExports): WasmEngineModule {
  return {
    Engine: mod.Engine,
    mapDependencies: (source) => mod.mapDependencies(source),
    version: () => mod.version(),
    memoryBytes: () => exports.memory.buffer.byteLength,
  }
}

/** The `.wasm` next to the installed package: `<resolved package.json>/engine_bg.wasm`. */
function packagedBytes(fs: NodeFs, path: NodePath, require: NodeRequire): Uint8Array {
  const manifest = require.resolve("@interscript/engine-wasm/package.json")
  return fs.readFileSync(path.join(path.dirname(manifest), "engine_bg.wasm"))
}

let booted: WasmEngineModule | undefined
let booting: Promise<WasmEngineModule> | undefined

/**
 * Boot synchronously — the Node path (`initSync` over pre-read bytes).
 * Memoised per process; the glue refuses nothing on a second call, this
 * just never makes one.
 */
export function bootWasmModuleSync(): WasmEngineModule {
  if (booted) return booted
  const fs = nodeBuiltin<NodeFs>("node:fs", (m) => typeof m.readFileSync === "function")
  const path = nodeBuiltin<NodePath>("node:path", (m) => typeof m.join === "function")
  const loader = nodeBuiltin<NodeModule>(
    "node:module",
    (m) => typeof m.createRequire === "function",
  )
  if (!fs || !path || !loader) throw notBootable("no node builtins")
  // require(esm): the glue is ESM with no top-level await, so a CommonJS
  // require of it is synchronous where Node allows it (>= 20.19).
  const require = loader.createRequire(import.meta.url)
  let mod: WasmNamespace
  try {
    mod = require("@interscript/engine-wasm") as WasmNamespace
  } catch (e) {
    throw new Error(
      `${notBootable("require(esm) unavailable").message} (${(e as Error).message})`,
      {
        cause: e,
      },
    )
  }
  booted = wrap(mod, mod.initSync({ module: packagedBytes(fs, path, require) }))
  return booted
}

/**
 * Boot asynchronously: the dynamic import of the package, then `initSync`
 * over pre-read bytes on Node, the glue's own fetch elsewhere. Memoised
 * per process (concurrent callers share one boot).
 */
export function bootWasmModule(): Promise<WasmEngineModule> {
  if (booted) return Promise.resolve(booted)
  booting ??= (async () => {
    const mod = await import("@interscript/engine-wasm")
    const fs = nodeBuiltin<NodeFs>("node:fs", (m) => typeof m.readFileSync === "function")
    const path = nodeBuiltin<NodePath>("node:path", (m) => typeof m.join === "function")
    const loader = nodeBuiltin<NodeModule>(
      "node:module",
      (m) => typeof m.createRequire === "function",
    )
    const exports =
      fs && path && loader
        ? mod.initSync({
            module: packagedBytes(fs, path, loader.createRequire(import.meta.url)),
          })
        : await mod.default()
    booted = wrap(mod, exports)
    return booted
  })()
  return booting
}
