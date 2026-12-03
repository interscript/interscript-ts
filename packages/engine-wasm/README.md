# The wasm engine (`interscript/engine-wasm`)

The [interscript-rs](https://github.com/interscript/interscript-rs) map
engine compiled to WebAssembly: the same parse → build → execute pipeline
the `iscrs` CLI runs, behind a source-string API with **no filesystem, no
environment, no paths, no clocks**. One binary runs unchanged in a browser,
a worker isolate, workerd and Node.

It ships **inside the `interscript` npm package**: this directory is the
vendored build output, exposed as the package's own subpath
`interscript/engine-wasm` (the glue) and
`interscript/engine-wasm/engine_bg.wasm` (the binary). There is no
separate `@interscript/engine-wasm` package to install, no second version
line, and deliberately no `package.json` here — a nested manifest would
shadow the subpath. The build record (source commit, toolchain, sha256 per
file, the manifest fields the rs build writes) is `PROVENANCE.md`.

```js
import { initSync, Engine } from "interscript/engine-wasm";

initSync({ module: wasmBytes });            // see "Booting" below
const engine = new Engine();
const report = engine.loadBundle(bundle);   // a self-contained map set
if (!report.ok) console.warn(report.failures);

engine.transliterate("iso-rus-Cyrl-Latn-9-2026", "Кириллица");
// => "Kirilliça"  (byte-identical to `iscrs transliterate` — see Parity)
```

Through the runtime you never boot it yourself: `configure({ engine:
"wasm" })` boots the Node path, `wasmEngine({ module })` takes a
platform-initialised namespace (`docs/WASM-ENGINE.md` in the package
repository). The binary is only instantiated when the wasm engine is
selected; the default host engine never loads it.

## API

Two surfaces, one engine: `Engine` is an owned instance (isolated state —
hold one per tenant and drop it wholesale); the module-level functions run
on a process-wide default engine (the whole integration for a worker that
serves one map set).

| | |
| --- | --- |
| `new Engine()` | an empty engine |
| `engine.loadMap(name, source)` → `MapInfo` | load one ISC source under `name`. Its dependencies must already be loaded; the error names every one that is not. Loading an existing name replaces it. |
| `engine.loadBundle(json)` → `LoadReport` | load a self-contained map set, dependency-first. **Per-map tolerant** — see below. |
| `engine.transliterate(name, text)` → `string` | `Interscript.transliterate` (stage `main`, no language selection) |
| `engine.transliterateLang(name, text, language?)` | ISC-WF-1 W3 language selection (`null`/`undefined` = none; an undeclared language behaves like none) |
| `engine.transliterateStage(name, stage, text, language?)` | run one named stage |
| `engine.runMapTests(name)` → `TestReport` | the map's own embedded tests (`{passed, failed, failures, ok}`) |
| `engine.stageNames(name)` / `mapInfo(name)` / `mapNames()` / `mapCount()` / `hasMap(name)` | introspection |
| `loadMap` · `loadBundle` · `transliterate` · `runMapTests` · `mapNames` | the same, on the default engine |
| `mapDependencies(source)` → `string[]` | the `dependency "x"` targets a source declares — the closure walker a lazy host uses before fetching |
| `version()` | the crate version that built the binary (record it next to a parity sha) |

`MapInfo` carries `name`, `systemCode`, `stages`, `rulesets`,
`dependencies`, `languages`, `tests` and `toJson()`.
`LoadReport` carries `loaded`, `loadedNames`, `failed`, `failures`
(`"map: error"` per map) and `ok`.

`loadBundle` is deliberately **not a transaction**: a bundle is a set of
maps a host fetched, not a unit of work. One map that cannot build fails
itself and its importers — with the dependency named in the error — and
the rest still loads. The corpus carries one such map
(`var-ara-Arab-Arab-rababa`, a clean `Unsupported` in every runtime); a
host that needs all-or-nothing asserts `report.ok`.

### Booting

`--target web` glue: an ES module plus `initSync` and an async default
export. Use the **named** `initSync` — the default export is the async
bootstrap, which takes `{module_or_path}` and fetches on its own.

```js
// Node — no fetch for package paths: resolve the glue from inside the
// package and read the bytes next to it (the runtime's own loader
// resolves the binary the same way — by subpath, never by a node_modules
// path).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { initSync } from "interscript/engine-wasm";
const glue = createRequire(import.meta.url).resolve("interscript/engine-wasm");
initSync({ module: readFileSync(join(dirname(glue), "engine_bg.wasm")) });
// the binary is exported in its own right:
//   createRequire(import.meta.url).resolve("interscript/engine-wasm/engine_bg.wasm")

// Browser / worker — same file, same bytes.
const { initSync } = await import("interscript/engine-wasm");
initSync({ module: await (await fetch(new URL("./engine_bg.wasm", import.meta.url))).arrayBuffer() });

// workerd — the wasm is a CompiledWasm module, not an asset:
import wasm from "interscript/engine-wasm/engine_bg.wasm";
initSync({ module: wasm });
```

`initSync` returns the instance exports (`memory` included) — that is how
the numbers below were read.

Strings cross the boundary as UTF-8 both ways. A JS string holding lone
surrogates cannot be encoded as UTF-8; wasm-bindgen replaces them with
U+FFFD on the way in, exactly as the platform's `TextEncoder` does.

## The maps artifact channel

Maps reach the engine as a **bundle**: one JSON document carrying map
SOURCES, verbatim.

```json
{ "format": "interscript-isc-bundle", "version": 1,
  "maps": { "<name>": "<ISC source>", ... } }
```

Pack one from a load path — the named maps plus their dependency closure,
or the whole load path with no arguments:

```
iscrs bundle iso-rus-Cyrl-Latn-9-2026 > one.json
iscrs bundle -o corpus.json            # everything the load path resolves
```

Sources are copied byte-for-byte, so a bundled map is exactly the file the
filesystem runtime parses. The discriminator and version are checked on
load: a stray JSON document fails closed instead of loading as an empty map
set.

### Why sources, not pre-parsed documents

The alternative — shipping a serialized `Document` per map — was evaluated
and is **not implemented**:

- `Document` is not serializable today. It holds `Rc<Document>` dependency
  edges and a `RefCell` compiled-rule cache, and neither the model
  (`Sub` / `Item` / `SubTo` / `StageItem` / `Funcall`) nor the compiled
  instruction programs have serde impls. A pre-parsed artifact means a
  serialization layer across the whole model and the compiled programs —
  native work, in a change whose contract is "no native behavior change".
- What that layer would buy is bounded, and measured (Node, same session as
  the native number below):

  | phase | wasm (Node) |
  | --- | ---: |
  | module compile + instantiate | 4.2 ms / 1.7 MiB |
  | one-time `.parg` grammar compile | 32.7 ms |
  | 10-map closure (14 maps, 561 KiB of source) | 1 030 ms |
  | whole corpus (464 maps, 12.0 MiB of source) | 28 237 ms — 60.9 ms/map |
  | native, same corpus (`rs-bench --phase load`) | 19 034 ms (wasm ≈ 1.48×) |

  So a pre-parsed artifact saves ~60 ms per map at isolate start — and
  costs a serialization layer plus a second artifact format to keep in
  lockstep with the parser.
- It would not shrink the footprint (below): the reserved linear memory is
  the parse arena's high-water mark plus the built documents, and only the
  arena part is transient.
- If a pre-parsed channel is wanted later, the org already has the
  precedent: the TypeScript runtime ships a pre-compiled **JSON-IR
  artifact** (275 ms cold load for the whole corpus, recorded in
  `docs/benchmarks/BASELINES-2026-11.md`). Building the wasm loader on that
  artifact is a far better starting point than inventing a Rust-side
  `Document` serialization.

Decision: **lazy parse in-wasm** (channel b). The bundle stays reviewable
ASCII, needs no codegen step in the maps repo, and keeps the parity claim
trivially true — the bytes the wasm parses are the bytes `iscrs` parses.

Numbers above are one-shot on a contended host (load average 60–470 during
the run), roughly 2× the committed 2026-11 baselines. Quote them as
same-session ratios; re-measure with `tools/wasm-parity/coldstart.mjs`.

## Size budget (workerd: 128 MB memory)

| artifact | raw | gzip |
| --- | ---: | ---: |
| `engine_bg.wasm` | 2 532 541 B (2.42 MiB) | 933 668 B |
| `engine.js` (glue) | 31 197 B | 5 816 B |
| payload as shipped (7 files, `packages/engine-wasm/` inside the `interscript` tarball) | 2.6 MB unpacked | the `interscript` tarball grows from 201 kB to 1.17 MB packed (`npm pack --dry-run`, npm 11.9.0) |
| bundle: 10-map closure | 574 985 B | 102 061 B |
| bundle: whole corpus (465 maps) | 12 598 759 B | 2 384 466 B |

The binding constraint is **not** the binary — it is wasm linear memory,
which never shrinks, so the reserve equals the high-water mark of the
largest map ever parsed in the isolate. Measured per map, fresh isolate
each time:

| map | source | linear memory after load |
| --- | ---: | ---: |
| `var-Cyrl` | 0.3 KiB | 3.9 MiB |
| `alalc-ara-Arab-Latn-1997` | 40 KiB | 9.1 MiB |
| `iso-rus-Cyrl-Latn-9-2026` | 30 KiB | 9.5 MiB |
| `var-kor-Hang-Hang-jamo` | 251 KiB | 50.7 MiB |
| `acadsin-zho-Hani-Latn-2002` | 839 KiB | 123.4 MiB |

Rule of thumb: **~150–250 bytes of linear memory per byte of the largest
map source**, plus ~2 MiB. Consequences for a 128 MB worker:

- A curated set of typical maps (sources under ~40 KiB) lands at
  10–55 MiB — the 14-map parity closure above reserves 53.4 MiB.
- The **whole corpus does not fit**: 379.9 MiB reserved (and ~380 MB is
  also the native RSS order of magnitude — this is the parser's arena, not
  a wasm tax; native simply has no ceiling).
- The largest single corpus map (`acadsin-zho-Hani-Latn-2002`, 839 KiB of
  Han ideographs) needs 123.4 MiB on its own — at the edge of the envelope,
  with no headroom for traffic.

So: bundle the maps a worker actually serves, and measure the set before
shipping it (`coldstart.mjs --maps N`). Raising the ceiling is a parser
change (arena sizing proportional to input length), not a packaging one.

Warm throughput, for the record: 15 687 docs/s (0.064 ms per doc) over the
200-doc parity set × 5 loops, on the loaded 464-map engine.

## Parity: the same binary, the same bytes

`tools/wasm-parity/parity.mjs` runs the recorded subset — 200 rows, the
first 20 golden rows of each of 10 maps chosen for coverage (Han, Ethiopic,
Arabic, Greek, Cyrillic, Armenian, Devanagari, Hangul; a library import, an
aliased map dependency, a two-level chain; the stdlib funcalls that need
the Unicode normalization tables) — through the native CLI, Node, headless
Chromium and workerd, and compares the bytes in one place (the driver
hashes, so there is exactly one sha implementation).

Recorded run, crate 0.4.2 @ `f12ec40` (post-#62, the compiled-VM engine),
rustc 1.98.0, `wasm-opt -Oz`:

| runner | sha256 over `map \t src \t out \n` |
| --- | --- |
| native (`iscrs transliterate`, one process per row) | `ad07c5a262f68abc41490e016543b4ddfd60d1c77df531396e2abc87c67eef18` |
| Node 24.14.0 (`initSync`) | `ad07c5a262f68abc41490e016543b4ddfd60d1c77df531396e2abc87c67eef18` |
| Chromium (Playwright 1.60, `--target web` glue over http) | `ad07c5a262f68abc41490e016543b4ddfd60d1c77df531396e2abc87c67eef18` |
| workerd (wrangler 4.123 `dev`, CompiledWasm import) | `ad07c5a262f68abc41490e016543b4ddfd60d1c77df531396e2abc87c67eef18` |

200/200 rows byte-identical on all four. The same rows also replay through
the engine natively in `cargo test` (`tests/engine.rs`), and the whole
16 322-row golden capture replays through the engine as well.

Reproduce:

```
cargo build --release
tools/wasm/build.sh                      # → ./wasm
node tools/wasm-parity/parity.mjs all    # needs a sibling maps checkout
```

## Building and shipping

`tools/wasm/build.sh` is the one build path — CI and a local run produce the
same payload. wasm-pack needs a cdylib, so the script adds `crate-type` for
the duration of the build and reverts it on exit: the crate stays
rlib-only in the tree because the native release builds are static
binaries and because a host build should link exactly what it linked
before.

The payload is **not published as its own npm package**. interscript-ts
vendors the build output into `packages/engine-wasm/` and ships it inside
the `interscript` tarball under the `interscript/engine-wasm` subpath —
one package, one version line (the crate version that built the binary
is recorded in `PROVENANCE.md` and reported by `version()`). To refresh
it: rebuild in the rs repo, copy `engine.js`, `engine_bg.wasm`,
`engine.d.ts`, `engine_bg.wasm.d.ts` and `LICENSE` over (never the
`package.json` the build writes), re-record the sha256 table in
`PROVENANCE.md`, and run the host-vs-wasm parity suite against the new
binary, recording its `version()` + sha next to the run.

License: BSD-3-Clause (the crate's).
