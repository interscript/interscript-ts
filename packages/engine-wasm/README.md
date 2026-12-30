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
| `engine.transliterateEach(name, text, stage?, language?)` → `string[]` | every result of the to-side `any(...)` alternatives, Ruby's enumeration order (`stage` defaults to `main`) |
| `engine.transliterateReverse(name, stage, text, language?)` → `string` | reverse-mode (`iscrs reverse`): one named stage of the document reversed; dependency documents reverse with it |
| `engine.runMapTests(name)` → `TestReport` | the map's own embedded tests (`{passed, failed, failures, ok}`) |
| `engine.stageNames(name)` / `mapInfo(name)` / `mapNames()` / `mapCount()` / `hasMap(name)` | introspection |
| `loadMap` · `loadBundle` · `transliterate` · `transliterateEach` · `transliterateReverse` · `runMapTests` · `mapNames` | the same, on the default engine |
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

### Update (interscript-rs#87): the precompiled artifact channel

The serialization layer the decision above priced is now implemented
(`src/compiled.rs`, `interscript-isc-compiled-bundle` v1): the built
`Document` model minus the runtime compile caches, with dependency
references by name. `iscrs bundle --compiled` writes one from a load
path; `Engine::load_compiled_bundle(_json)`, wasm `loadCompiledBundle`
and the C ABI's `iscrs_load_compiled_bundle` read it without the ISC
grammar (no parse, no builder, no `.parg` compile). The compiled-rule /
parallel-plan caches are still rebuilt lazily on first use.

Native cold-start CPU (`examples/coldstart.rs`, fresh process per map,
2,000-char benchmark group head): the ten competitor-benchmark groups
drop from 8.7–37.7 ms (Hangul: 317 ms) to 0.18–1.05 ms (Hangul: ~7.7 ms,
of which 2.7 ms artifact parse/preload and 4.7 ms first transliterate —
the trie build for the 11,172-rule jamo table and the 343-rule MR
pipeline). The source bundle stays the default wasm channel — the
compiled format is opt-in and its wasm-side cold start has not been
re-measured here (the `.parg` compile, 32.7 ms above, is exactly what a
compiled bundle skips).

## Size budget (workerd: 128 MB memory)

| artifact | raw | gzip |
| --- | ---: | ---: |
| `engine_bg.wasm` | 2 669 441 B (2.55 MiB) | 987 389 B |
| `capi/engine_capi.wasm` (C ABI only, no glue; not in the npm set) | 2 655 723 B (2.53 MiB) | 965 502 B |
| `engine.js` (glue) | 40 211 B | 6 654 B |
| payload as shipped (7 files, `packages/engine-wasm/` inside the `interscript` tarball) | 2.6 MB unpacked | the `interscript` tarball grows from 201 kB to 1.24 MB packed (`npm pack --dry-run`, npm 11.21.3) |
| bundle: 10-map closure | 574 985 B | 102 061 B |
| bundle: whole corpus (465 maps) | 12 598 759 B | 2 384 466 B |

`engine_bg.wasm` is built with `--features wasm,capi`, so the C-ABI
exports ride along in the module this package ships (`engine.js` carries
their bindings); `capi/engine_capi.wasm` is the C-ABI-only module — not
in this package.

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

Re-recorded on main @ `2e7c531` with the C-ABI exports compiled into the
module (`--features wasm,capi`, `engine_bg.wasm` 2 550 491 B), rustc
1.98.0, maps @ `9cae35c`: the same sha `ad07c5a2…7eef18` on all four
runners — the JS surface is unchanged by the exports (`engine.js` is
byte-identical), and the C ABI in wasmtime joins the table in the next
section.

Reproduce:

```
cargo build --release
tools/wasm/build.sh                      # → ./wasm
node tools/wasm-parity/parity.mjs all    # needs a sibling maps checkout
```

## C ABI: the same engine for wasmtime hosts

`src/wasm.rs` is the JavaScript facade; `src/capi.rs` (feature `capi`) is
the facade for every OTHER host — Ruby through wasmtime-rb
(interscript-ruby#886), Python through wasmtime-py (interscript-py#59),
anything that can call a C function. Twenty `extern "C"` exports over
the SAME `engine::Engine` the JS facade calls — no second engine, no
logic of their own — so the parity record above is this surface's parity
record too. The contract (handles, memory, ownership, status codes,
UTF-8) is the module documentation on `src/capi.rs`; `tests/wasm_capi.rs`
is the acceptance test: the built module instantiated in wasmtime, the
way a non-JS host embeds it.

| export | returns |
| --- | --- |
| `iscrs_version(ptr_out, len_out)` | the crate version (allocated) |
| `iscrs_engine_new()` / `iscrs_engine_free(engine)` | an opaque engine handle |
| `iscrs_alloc(len)` / `iscrs_free(ptr, len)` | host scratch memory / release of any module allocation |
| `iscrs_load_bundle(engine, json_ptr, json_len)` | `0`, `ISCRS_PARTIAL (1)`, or a negative code |
| `iscrs_load_map(engine, name_ptr, name_len, src_ptr, src_len)` | `0` or a negative code |
| `iscrs_transliterate(engine, name_ptr, name_len, text_ptr, text_len, ptr_out, len_out)` | the output text (allocated) |
| `iscrs_transliterate_lang(..., lang_ptr, lang_len, ptr_out, len_out)` | the same, with a language selection (null = none) |
| `iscrs_transliterate_stage(..., stage_ptr, stage_len, ..., ptr_out, len_out)` | the same, one named stage |
| `iscrs_transliterate_each(engine, name_ptr, name_len, stage_ptr, stage_len, text_ptr, text_len, lang_ptr, lang_len, ptr_out, len_out)` | a JSON array of every `transliterate_each` result |
| `iscrs_transliterate_reverse(engine, name_ptr, name_len, text_ptr, text_len, ptr_out, len_out)` | the output text of the reversed document (stage `main`, no language) |
| `iscrs_transliterate_reverse_stage(..., stage_ptr, stage_len, ..., ptr_out, len_out)` | the same, one named stage of the reversed document |
| `iscrs_last_load_report(engine, ptr_out, len_out)` | the JSON `LoadReport` of the last bundle load |
| `iscrs_map_count(engine)` / `iscrs_has_map(engine, name_ptr, name_len)` | counts / `1` or `0` |
| `iscrs_map_names(engine, ptr_out, len_out)` / `iscrs_map_info(engine, name_ptr, name_len, ptr_out, len_out)` / `iscrs_run_map_tests(engine, name_ptr, name_len, ptr_out, len_out)` | JSON (`string[]`, `MapInfo`, `TestReport`) |
| `iscrs_last_error(engine, ptr_out, len_out)` | the message of the last failed call (allocated) |

### Which module a host embeds

`tools/wasm/build.sh` builds two modules from the one crate:

| artifact | features | glue | for |
| --- | --- | --- | --- |
| `engine_bg.wasm` | `wasm,capi` | wasm-bindgen `--target web` | JS hosts (the npm package); ALSO carries the C exports |
| `capi/engine_capi.wasm` | `capi` | none — a plain cargo cdylib, then the same `wasm-opt -Oz` | wasmtime-rb / wasmtime-py |

A non-JS host embeds **`engine_capi.wasm`**: no glue to load, no
`--target web` step, the exports read straight off the instance. The
JS module's C exports exist so one binary can serve both host families
(the test drives them too); from a non-JS host that module is the worse
choice, because of its imports (next section). `engine_capi.wasm` is
not in the npm `files` set — its distribution channel is the owner's
call; the build prints its sha256 next to the publish set.

### The import object, exactly

Neither module is import-free today, for one reason outside this crate:
**parsanol 1.5.6 enables `getrandom/wasm_js` on wasm32** (its
`[target.'cfg(target_arch = "wasm32")'.dependencies]`), so the engine's
parse path seeds its hashers through a JS `crypto.getRandomValues`, and
the wasm-bindgen runtime that import needs comes along. A host must
satisfy the imports at instantiation whether or not they are called.
`tests/wasm_capi.rs` records them with their signatures and counts which
ones the engine actually reaches:

`engine_capi.wasm` (6 imports, all wasm-bindgen runtime; the names were
identical in every build of this session — the hash suffix on
`getRandomValues` is wasm-bindgen's, derived from the import's
description, and moves with its version, not with this crate):

| import | signature | reached from the C exports? |
| --- | --- | --- |
| `__wbindgen_placeholder__.__wbg_getRandomValues_<hash>` | `(i32, i32)` | **yes** — once per bundle load (observed: 1 call for the vendored corpus, 1 for the whole 464-map corpus): write `len` bytes at `ptr` |
| `__wbindgen_placeholder__.__wbindgen_describe` | `(i32)` | no (a no-op is fine) |
| `__wbindgen_placeholder__.__wbindgen_object_drop_ref` | `(i32)` | no (no-op) |
| `__wbindgen_externref_xform__.__wbindgen_externref_table_grow` | `(i32) -> i32` | no (return `-1`) |
| `__wbindgen_externref_xform__.__wbindgen_externref_table_set_null` | `(i32)` | no (no-op) |
| `__wbindgen_externref_xform__.__wbindgen_externref_statics_end` | `() -> i32` | no (return `0`) |

`engine_bg.wasm` (7 imports from `./engine_bg.js`; four names carry a
per-build hash, so a non-JS host would be coupled to the wasm-bindgen
CLI version — the thing the C ABI exists to avoid):
`__wbindgen_throw (i32, i32)`, `__wbindgen_init_externref_table ()`,
`__wbg_getRandomValues_<hash> (i32, i32)`, `__wbg_new_<hash> () ->
externref`, `__wbg_stack_<hash> (i32, externref)`, `__wbg_error_<hash>
(i32, i32)`, `__wbg_generic_<hash> (i32, i32) -> externref`. Only
`getRandomValues` is reached from the C exports.

The stubs a wasmtime host writes are therefore small, and the test's
`stub()` is the reference: define each imported function with the
module's declared type (resolve names by their stable part, never by
hash); `getRandomValues` fills `(ptr, len)` with any bytes — the
engine's outputs do not depend on them (every parity leg below holds
that) — and the rest are no-ops. The random bytes seed hashers only.

**Making the module import-free** is a dependency decision for the
owner, not this change: either parsanol drops `wasm_js` from its
unconditional wasm32 dependency set (or gates it behind a feature), or
this crate adds `getrandom` with the `custom` feature and registers a
deterministic source. Either way `engine_capi.wasm` instantiates with
an EMPTY import object and the stubs above disappear. Until then the
Ruby and Python embeds carry the six stubs.

### Memory contract for embeds

* Pointers and lengths are 32-bit (`i32`) on wasm32; lengths are bytes.
* Inputs: `iscrs_alloc(len)`, write the bytes into linear memory at the
  returned pointer, call, `iscrs_free(ptr, len)`. A null pointer with a
  zero length is the empty input.
* Outputs: every string export writes `(ptr, len)` through its last two
  parameters — 8 bytes of `iscrs_alloc` memory serve both (`p` and
  `p + 4`); copy the bytes out, then `iscrs_free(ptr, len)` with the
  length returned, exactly once. Empty string = null pointer, length 0.
* Allocations grow linear memory: never cache the memory base across
  calls (wasmtime's `memory.read/write` re-read it; a raw pointer does
  not).
* Status: `0` ok, `1` partial bundle load (read
  `iscrs_last_load_report`), negative = failure (read
  `iscrs_last_error`). Inputs that are not UTF-8 are decoded with U+FFFD
  replacement — the `TextEncoder` behaviour of the JS path.
* One engine per thread, no re-entrancy. A panic is a bug; the
  wasm32 target aborts, so it surfaces as a wasmtime trap — drop the
  instance.

### Minimal hosts (UNTESTED STUBS — the real embeds are the follow-ups)

```python
# wasmtime-py — sketch, not yet run; interscript-py#59 is the real one.
from wasmtime import Store, Module, Linker, Engine as WasmEngine, FuncType, ValType
import struct, json

engine = WasmEngine()
module = Module.from_file(engine, "engine_capi.wasm")
linker = Linker(engine)
i32 = ValType.i32()
# The six imports of "The import object, exactly" — by role, not by hash.
for imp in module.imports:
    ty = imp.type
    if "getRandomValues" in imp.name:
        def random(caller, ptr, ln, _ty=ty):          # fill len bytes at ptr
            mem = caller.get("memory")
            mem.write(caller, bytes((ptr + i) & 0xFF for i in range(ln)), ptr)
        linker.define_func(imp.module, imp.name, FuncType(engine, [i32, i32], []), random)
    else:
        linker.define_func(imp.module, imp.name, FuncType(engine, ty.params, ty.results),
                           lambda *a: 0)               # never reached from the C exports
store = Store(engine)
inst = linker.instantiate(store, module)
mem = inst.exports(store)["memory"]
x = inst.exports(store)
def put(b):  p = x["iscrs_alloc"](store, len(b)); mem.write(store, b, p); return p, len(b)
def out(cell):
    p, n = struct.unpack("<II", bytes(mem.read(store, cell, cell + 8)))
    s = bytes(mem.read(store, p, p + n)) if p else b""
    x["iscrs_free"](store, p, n)
    return s.decode()
eng = x["iscrs_engine_new"](store)
p, n = put(open("bundle.json", "rb").read()); assert x["iscrs_load_bundle"](store, eng, p, n) == 0
cell = x["iscrs_alloc"](store, 8)
mp, mn = put("iso-rus-Cyrl-Latn-9-2026".encode()); tp, tn = put("Кириллица".encode())
assert x["iscrs_transliterate"](store, eng, mp, mn, tp, tn, cell, cell + 4) == 0
print(out(cell))                                       # Kirilliça
```

```ruby
# wasmtime-rb — sketch, not yet run; interscript-ruby#886 is the real one.
require "wasmtime"
require "json"

engine = Wasmtime::Engine.new
module_ = Wasmtime::Module.from_file(engine, "engine_capi.wasm")
linker  = Wasmtime::Linker.new(engine)
i32 = Wasmtime::ValType::I32
module_.imports.each do |imp|                          # the six imports, by role
  if imp.name.include?("getRandomValues")
    linker.func_new(imp.module, imp.name, [i32, i32], []) do |_caller, ptr, len|
      _caller.get_export("memory").write(_caller, (0...len).map { |i| (ptr + i) & 0xFF }.pack("C*"), ptr)
    end
  else
    linker.func_new(imp.module, imp.name, imp.type.params, imp.type.results) { 0 }
  end
end
store, inst = Wasmtime::Store.new(engine), nil
inst = linker.instantiate(store, module_)
mem = inst.get_memory(store, "memory")
x = ->(n) { inst.get_func(store, n) }
put = lambda do |b|
  p = x.("iscrs_alloc").call(store, b.bytesize); mem.write(store, b, p); [p, b.bytesize]
end
out = lambda do |cell|
  p, n = mem.read(store, cell, 8).unpack("V2")
  s = p.zero? ? "" : mem.read(store, p, n).force_encoding("UTF-8")
  x.("iscrs_free").call(store, p, n); s
end
eng = x.("iscrs_engine_new").call(store)
p, n = put.call(File.read("bundle.json")); raise unless x.("iscrs_load_bundle").call(store, eng, p, n).zero?
cell = x.("iscrs_alloc").call(store, 8)
mp, mn = put.call("iso-rus-Cyrl-Latn-9-2026"); tp, tn = put.call("Кириллица")
raise unless x.("iscrs_transliterate").call(store, eng, mp, mn, tp, tn, cell, cell + 4).zero?
puts out.call(cell)                                   # Kirilliça
```

### Parity of the C ABI

`tests/wasm_capi.rs` runs the C exports in wasmtime (cranelift, the
modules above) against the native engine — the leg the JS hosts are
pinned to — and `tools/wasm-parity/capi-vs-bindgen.mjs` replays the
same rows through the wasm-bindgen glue in Node, so the two facades are
compared directly as well. Recorded run, crate 0.4.2, rustc 1.98.0,
`wasm-opt -Oz`, maps @ `9cae35c`:

| leg | rows | deltas |
| --- | ---: | ---: |
| golden capture, C ABI in wasmtime vs native engine | 16 322 | 0 |
| golden capture, C ABI vs the frozen bytes (native scores the same) | 16 322 | 0 |
| random inputs (bytes, scripts, controls, invalid UTF-8), C ABI vs native | 3 000 | 0 |
| random inputs, C ABI vs the wasm-bindgen glue in Node (`capi-vs-bindgen.mjs random`; 262 rows are engine errors, compared by message) | 2 000 | 0 |
| golden capture, C ABI vs the wasm-bindgen glue in Node (`capi-vs-bindgen.mjs golden`) | 16 322 | 0 |
| WO20 edge cases (`.fz-wo20/cases`), load verdict + outputs, C ABI vs native | 14 cases / 48 rows | 0 |
| vendored corpus embedded tests, shipped JS module through its C exports vs native | 24 | 0 |

The whole-corpus bundle loads the same 464 maps, with the same single
reported failure, through the C ABI as natively (the load reports are
compared name for name), and the 200-row parity subset hashed over the
C-ABI stream is `ad07c5a262f68abc41490e016543b4ddfd60d1c77df531396e2abc87c67eef18`
— the sha of the four runners above, and of the same subset replayed
through the bindgen glue. The only import reached, on the legs that
record it (the vendored corpus, the whole corpus, and the shipped JS
module's C exports), is `getRandomValues`, once per bundle load.

Reproduce:

```
tools/wasm/build.sh                                           # both modules
cargo test --no-default-features --features capi --lib capi   # the ABI, natively
ISCRS_CAPI_DUMP=1 ISCRS_FUZZ_CASES=/path/to/.fz-wo20/cases \
  cargo test --no-default-features --features capi --test wasm_capi -- --nocapture
node tools/wasm-parity/capi-vs-bindgen.mjs random
node tools/wasm-parity/capi-vs-bindgen.mjs golden             # needs ../maps + iscrs
```

## Building and shipping

`tools/wasm/build.sh` is the one build path — CI and a local run produce the
same payload. wasm-pack needs a cdylib, so the script adds `crate-type` for
the duration of the build and reverts it on exit: the crate stays
rlib-only in the tree because the native release builds are static
binaries and because a host build should link exactly what it linked
before. In that one window it builds both modules (above): the JS module
through wasm-pack (`--features wasm,capi`, `--target web`, `wasm-opt -Oz`),
then the C-ABI module with plain cargo (`--features capi`) and the same
`wasm-opt -Oz` — the optimizer is found on `PATH`, else in the cache
wasm-pack downloads it to; `WASM_OPT=/path` pins one.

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
