# The wasm engine — adoption path for the interscript-rs core

Status: the **wasm** engine is the default (interscript-ts#168); an
omitted `engine` (or `"wasm"`) selects it. The **host** engine (the
TypeScript ISC parser + RegExp executor) is deprecated for
transliteration (`engine: "host"`, one-time warning) and kept for ML
funcall maps through `transliterateAsync` (the wasm build carries no `ml`
feature). The API worker (interscript/api#40) and the site run wasm first
with the same fallback. `transliterateEach` is served by the wasm engine
only (the host executor collapses `any(...)` to its first alternative);
the host executor's removal needs ML funcall maps covered and a major
release.

## What it is

[interscript-rs](https://github.com/interscript/interscript-rs) — the
Rust runtime for ISC maps (parsanol grammar → compiled-rule VM) — compiled
to `wasm32-unknown-unknown` behind the source-string facade this package
ships as its `interscript/engine-wasm` subpath (that repo's `src/wasm.rs`,
feature `wasm`, built by its `tools/wasm/build.sh`):
`new Engine()`, `loadMap(name, source)`, `loadBundle(json)`,
`loadCompiledBundle(json)`,
`transliterate / transliterateLang / transliterateStage /
transliterateEach / transliterateReverse`, `runMapTests`,
`mapDependencies(source)`, `version()`. No fs, no env, no paths: one binary
runs unchanged in Node, a browser, a worker isolate and workerd.

`src/engine/wasm.ts` is the adapter that puts that core behind the
runtime's `Engine` contract (`src/engine/types.ts`), next to the host
engine (`src/engine/host.ts`, the historical runtime, moved behind the same
contract unchanged). `src/engine/module.ts` is the ONE import site of the
subpath.

## Using it

```ts
import { configure, transliterate, transliterateAsync, wasmEngine } from "interscript"
import { iscStrategy } from "interscript"

// 1. Same strategies as the host engine. The ISC strategies carry a raw
//    SOURCE channel (`iscStrategy(...).source`); the wasm engine reads it,
//    so flipping the engine is one option:
configure({ strategies: [iscStrategy({ baseUrl: "/maps" })], engine: "wasm" })
await transliterateAsync("iso-rus-Cyrl-Latn-9-2026", "Кириллица") // "Kirillica"

// 2. Or a configured instance — the worker shape: one pre-packed closure
//    (`iscrs bundle <maps...>`), loaded at boot, no per-request loading:
const engine = wasmEngine({ bundles: [closureJson] })
configure({ engine })
transliterate("iso-rus-Cyrl-Latn-9-2026", "Кириллица")

// 3. Or a PRECOMPILED closure (`iscrs bundle --compiled`): built
//    documents, deserialized with no ISC parse in wasm. At boot:
const engine = wasmEngine({ compiledBundles: [compiledJson] })
// or into an existing engine:
engine.preloadCompiled(compiledJson)
```

Loading is **lazy and per closure**: nothing is parsed until a map is
addressed; the adapter walks the map's declared dependencies with the
engine's pure `mapDependencies`, resolves each source through the
strategies, and hands the not-yet-loaded part of the closure to
`loadBundle` (which orders it dependency-first). Maps already in the
instance are never re-parsed. `loadMap` / `loadMapAsync` preload.
`bundles` / `compiledBundles` (and `preloadCompiled`) load curated
closures up front; the compiled channel takes `iscrs bundle --compiled`
output (`interscript-isc-compiled-bundle` v1, an rs 0.4.8 facade export)
and skips the in-wasm parse and grammar compile.

| call | host engine | wasm engine |
| --- | --- | --- |
| `transliterate(code, input, stage?, language?)` | RegExp executor | `transliterateStage` |
| `transliterateAsync` | same, + ML funcalls | same as sync (after async loading) |
| `loadMap` / `loadMapAsync` | returns `CompiledMap` | returns `EngineMapInfo` (`isCompiledMap` tells them apart) |
| `detect` / `detectAsync` | loader-driven | same ranking over its own instance |
| `transliterateEach` | throws `UnsupportedOperationError` | `transliterateEach` (Ruby order) |
| `reverse` | reverses the document | `transliterateReverse` (same reverse-name resolution) |
| `loadedMaps()` | cache | `mapNames()` |

The wasm facade serves reverse mode and the ruby reverse-name load
fallback (a missing map whose reverse-named sibling is loaded runs that
sibling reversed — the core's `resolve()`; a real map always wins over an
already-loaded reverse-name sibling). Remaining gaps: ML funcall maps
(rababa / secryst) do not run in wasm — `UnsupportedOperationError("…:
unsupported: funcall \"rababa\" …")` — while the host runs them through
`transliterateAsync`; and `transliterateEach` is wasm-only (the host
executor has no alternative enumeration). Engine errors keep the typed
hierarchy: `couldn't locate map` → `MapNotFoundError`, `map logic
error:` → `MapLogicError` (e.g. a missing stage, same message as the
host), `unsupported:` → `UnsupportedOperationError` (the operation
needs something this build lacks, e.g. the `ml` feature); parse and
dependency-cycle failures → `IscLoadError`.

### Booting the module

The glue is a process-wide singleton; the adapter boots it once per
process and every `WasmEngine` owns its own `Engine` over it.

| platform | how the bytes arrive |
| --- | --- |
| Node (default) | the adapter resolves `interscript/engine-wasm` from inside the installed package (the package's own `exports` subpath — no `node_modules` path), reads `engine_bg.wasm` next to the glue and `initSync`s it — synchronous first use. Needs Node ≥ 20.19 (`require(esm)` + `process.getBuiltinModule`; no `node:` import specifier is used, so the browser bundle stays clean). |
| browser / workerd | you run the platform init and hand the namespace over: `import * as engineWasm from "interscript/engine-wasm"; initSync({ module: await (await fetch(new URL("./engine_bg.wasm", import.meta.url))).arrayBuffer() }); wasmEngine({ module: engineWasm })` — or in workerd, `import wasm from "interscript/engine-wasm/engine_bg.wasm"` (the binary is an exported subpath) under a `CompiledWasm` rule and `initSync({ module: wasm })`. Or give `loadModule: async () => engineWasm` for an async bootstrap (`transliterateAsync` / `loadMapAsync`). |

`WasmEngine.memoryBytes()` is the wasm linear memory currently reserved;
`dispose()` frees the `Engine` (the arena goes with the instance that
owns it — but linear memory never shrinks, see below).

## The memory constraint (binding)

Wasm linear memory **never shrinks**, and the reserve is the high-water
mark of the parse arena: roughly **150–250 B of linear memory per byte of
the largest map source parsed in the instance**, plus ~2 MiB. Measured here
(fresh process each, Node 24, engine 0.4.2, maps @ 9cae35c):

| map | source | load | wasm linear memory | RSS delta |
| --- | ---: | ---: | ---: | ---: |
| `var-Cyrl` | 160 B | 22 ms | 3.9 MiB | 36 MiB |
| `iso-rus-Cyrl-Latn-9-2026` | 26 KB | 112 ms | 9.6 MiB | 67 MiB |
| `alalc-ara-Arab-Latn-1997` | 36 KB | 128 ms | 9.0 MiB | 65 MiB |
| `var-kor-Hang-Hang-jamo` | 201 KB | 663 ms | 50.3 MiB | 84 MiB |
| `acadsin-zho-Hani-Latn-2002` | 693 KB | 2 228 ms | 122.8 MiB | 169 MiB |

Corpus curve (first N maps sorted, closure included, fresh process each):

| maps loaded | load | ms / map | wasm linear memory | RSS delta |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 2.4 s | 245 | 122.8 MiB | 167 MiB |
| 57 | 6.8 s | 119 | 122.8 MiB | 169 MiB |
| 167 | 11.9 s | 71 | 259.6 MiB | 290 MiB |
| 464 (whole corpus) | 25.9 s | 56 | 320.6 MiB | 334 MiB |

Consequences for a 128 MB worker:

- **Never load the whole corpus into one engine instance in a worker**
  (~320–380 MiB depending on load order; the figure is a high-water mark).
- A curated closure lands at 10–75 MiB — the 10 parity maps (14 maps with
  dependencies, 561 KB of source) measured **53.5 MiB in workerd**,
  72.0–72.6 MiB in Node, 52.7 MiB in the parity test's load order (the
  reserve is a high-water mark; it moves with load order and runtime). The
  largest map in the set dominates (`var-kor-Hang-Hang-jamo` alone is
  50 MiB).
- The largest single corpus map (`acadsin-zho-Hani-Latn-2002`) needs
  123 MiB on its own — over the budget before any traffic.
- So: bundle the maps a worker actually serves (`iscrs bundle`), keep the
  set curated, and measure the set before shipping it
  (`npx tsx scripts/wasm-coldstart.ts`). Raising the ceiling is a parser
  change (arena sizing), not a packaging one.

## Cold start, memory and throughput

`npx tsx scripts/wasm-coldstart.ts [--workerd] [--json]` — every memory
phase in a fresh child process; absolute numbers are host-dependent, quote
them as same-session ratios. Recorded 2026-12-02, Node 24.14, macOS
aarch64 (load average ~12), engine 0.4.2 @ rs 2e7c531, maps @ 9cae35c.

### Cold start — the 10 parity maps (14 maps with dependencies, 561 KB of source)

| engine / shape | load | retained | notes |
| --- | ---: | --- | --- |
| wasm, lazy per-map load (`loadMap` × 10) | 1 178 ms | 72.6 MiB linear memory; RSS +96 MiB; JS heap +0.8 MiB | first map 121 ms incl. module init 13 ms + grammar compile 22 ms; `var-kor-Hang-Latn-mr-1939` 737 ms (its 201 KB jamo dependency), the rest 11–84 ms |
| wasm, ONE pre-packed bundle (`loadBundle`, 452 KiB JSON) | 559 ms | 72.0 MiB linear memory; RSS +95 MiB | the worker boot shape — half the lazy walk, no per-map round trips |
| host, same closure (TS parser + RegExp executor) | 643 ms | RSS +230 MiB; JS heap +3.5 MiB after gc | first call 46 ms |

Module init (import + compile + instantiate) is 13 ms / 1.7 MiB in Node;
the one-time `.parg` grammar compile 22 ms.

The closure's linear memory varies with load order and runtime by ~35 %
(52.7 MiB in the parity test's load order, 72.6 MiB here, 53.5 MiB in
workerd, same maps): the reserve is an arena high-water mark, so measure
the set on the target runtime before budgeting.

### Steady state (200-row golden subset × 5 loops, warm)

| engine | docs/s | ms/doc | p50 | p99 | cold first call |
| --- | ---: | ---: | ---: | ---: | ---: |
| wasm (Node) | 78 646 | 0.013 | 0.005 ms | 0.128 ms | 113 ms |
| host (Node) | 1 485 | 0.673 | 0.141 ms | 4.369 ms | 46 ms |
| wasm (workerd) | 31 250 | 0.032 | — | — | — |

The wasm engine is ~50–100× faster warm than the host on this set (the
ratio moves with host load); its one-time cost is the closure parse
(~55–60 ms per map, dominated by the largest map).

### workerd (wrangler `dev`, `CompiledWasm` import)

| init | closure `loadBundle` | maps loaded | wasm linear memory | warm docs/s |
| ---: | ---: | ---: | ---: | ---: |
| 1 ms (precompiled module) | 700 ms | 14 | 53.5 MiB | 31 250 |

For a 128 MB worker this leaves under 75 MiB for everything else (JS
heap, the 2.4 MB module, request traffic) — viable for a curated closure,
not for the whole corpus, and not for a set containing
`acadsin-zho-Hani-Latn-2002` (123 MiB alone). The cpu-time budget of the
700 ms boot is the api#40 question.

## Parity

Both engines over the SAME corpus sources, byte for byte
(`test/engine/`):

| suite | rows | maps | result |
| --- | ---: | ---: | --- |
| rs golden capture `isc-wf0.jsonl`, FULL (`PARITY_FULL=1`) | 16 322 | 453 (461 loaded) | host === wasm === golden, 0 deltas; wasm memory 359.7 MiB; 53 s |
| corpus embedded tests, FULL (`PARITY_FULL=1`) | 18 980 | 454 | host === wasm, 0 deltas; both 99.54 % vs the embedded expectations (18 893/18 980 — the known cross-runtime edge cases, identical on both); 62 s |
| recorded subset (default CI): first 20 rows × 10 parity maps | 200 | 10 (14 loaded) | host === wasm === golden; 52.7 MiB |
| in-repo ISC fixtures (wf1, reverse) | all | 9 | host === wasm |

CI shape (`.github/workflows/ci.yml`, `wasm-parity` job): on every pull
request — the adapter specs, the fixture parity, the recorded subset, and
`scripts/verify-engine-wasm.mjs` (the shipped payload against its
provenance record, and no nested `package.json`). The FULL suite runs
nightly and on dispatch (`.github/workflows/wasm-parity-full.yml`, also
recording the cold-start numbers in the job log). `npm test` runs the
adapter specs and the subset whenever the sibling checkouts exist
(`GOLDEN_ROOT` overrides their root), plus the package-layout spec
(`test/engine/package-layout.test.ts`: pack → install into a throwaway
consumer → resolve `interscript/engine-wasm` from there, as shipped).

## Packaging: one package, one version line

The wasm engine is **not a separate npm package** and there is no swap
path. The exact payload that interscript-rs's `tools/wasm/build.sh`
produces is vendored at `packages/engine-wasm/` (glue `engine.js`,
`engine_bg.wasm`, the two `.d.ts` files, `LICENSE`, `README.md`,
`PROVENANCE.md`) and **ships inside the `interscript` tarball**: the root
`files` allowlist carries `packages/engine-wasm`, and the root `exports`
map exposes it as the subpath `interscript/engine-wasm` (the glue;
`types` → `engine.d.ts`) and `interscript/engine-wasm/engine_bg.wasm`
(the binary — the workerd `CompiledWasm` import). The directory has no
`package.json` of its own (a nested manifest would shadow the subpath);
the manifest the rs build writes is recorded in
`packages/engine-wasm/PROVENANCE.md` next to the build record (source
commit, toolchain, sha256 per file).

`src/engine/module.ts` imports the subpath by the package's own name —
Node's self-reference (a package with `exports` and `name` can import its
own subpaths; TypeScript resolves it the same way) — so the ONE import
site works identically in-repo and from inside a consumer's
`node_modules`, with no dependency on the install layout. The Node loader
boots the glue with `require(esm)` through a `createRequire` anchored at
the module's own URL and reads the binary by its exported subpath;
nothing addresses `node_modules` by path.

`packages/engine-wasm/PROVENANCE.md` is the review object:
`scripts/verify-engine-wasm.mjs` checks every shipped file's sha256
against it in CI (`wasm-parity` job) and refuses a nested
`package.json`. Refreshing the payload: rebuild in the rs repo, copy the
output over (never its `package.json`), re-record the table, rerun the
parity suite. No publish, no swap, no second version line — the crate
version that built the binary (`version()`) is recorded in PROVENANCE.md
and travels with the `interscript` version.

Footprint: the tarball grows from 201 kB to 1.17 MB packed (780 kB →
3.4 MB unpacked; `npm pack --dry-run`, npm 11.9.0). The binary is only
instantiated when `engine: "wasm"` is selected (or a `wasmEngine(...)`
instance is configured): the default host engine never imports the glue,
so a host-only consumer pays disk, not memory.
