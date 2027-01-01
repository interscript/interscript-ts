# Interscript-TS

[![CI](https://github.com/interscript/interscript-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/interscript/interscript-ts/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/interscript)](https://www.npmjs.com/package/interscript)

TypeScript runtime for [Interscript](https://www.interscript.org) — interoperable script conversion systems.

Interscript turns the world's transliteration standards from paper tables into executable, verifiable software: authority schemes encoded once in the ISC language, every runtime producing provably identical output, neural models under the same proof regime.

A TypeScript-native engine (a port of the [Ruby runtime](https://github.com/interscript/interscript-ruby)) for modern Node.js, bundlers, and the browser. Parses ISC maps directly (`iscStrategy`); a legacy JSON IR loader remains for precompiled bundles.

## Status

Cross-runtime parity against the Ruby interpreter runs in CI on every push (`npm run test:parity`), releases re-pin the neural-model index and ship the conformance harness (see the [conformance contract](https://github.com/interscript/interscript-models/tree/main/conformance) in interscript-models). Project direction: [interscript-models README](https://github.com/interscript/interscript-models#direction-audit-2026-10).

## Installation

```bash
npm install interscript
```

## Try it

In a browser with no bundler (worker-safe, exact-version pin):

```typescript
import { transliterateAsync } from "https://esm.sh/interscript@5.3.0"
```

Full recipe and evidence: [docs/CDN.md](docs/CDN.md). Editor
autocomplete for injected globals: `dist/playground.d.ts`.

Runnable, CI-verified example scripts — convert, detect-and-chain,
neural diacritization, batch columns, server mode — live in
[examples/](examples/); the test suite runs them on every CI pass, so
they cannot rot.

## Quick start

```typescript
import { transliterate, configure, bundledStrategy } from "interscript"

// Load IR maps from a JSON dictionary (e.g. fetched, bundled, or read from disk)
configure({
  strategies: [bundledStrategy({
    "bgnpcgn-ukr-Cyrl-Latn-2019": { /* IR */ },
  })],
})

transliterate("bgnpcgn-ukr-Cyrl-Latn-2019", "Антон")  // → "Anton"
transliterate("bgnpcgn-deu-Latn-Latn-2000", "Tschüß!") // → "Tschueß!"
transliterate("odni-rus-Cyrl-Latn-2015", "привет")     // → "privet"
transliterate("alalc-amh-Ethi-Latn-2011", "ኢትዮጵያ")    // → "ʼiteyop̣eyā"
```

## Workflow extension (ISC-WF-1)

Maps can reuse rule blocks and condition rows on a language. A
`ruleset` is spliced at a `use` position (recursively, across declared
dependencies); `use ... override { ... }` replaces rows on byte-exact
from-equality; a `languages` declaration plus `when` guards let the
caller select a language per call — guards are inert without a
selection:

```typescript
// W3: select one of the map's declared languages; guards are inert
// when no (or an undeclared) language is passed
transliterate("some-map-id", "...", undefined, "kur")
```

The constructs are additive: maps that don't use them transliterate
identically. The corpus adoption so far is the Thai leading-vowel
shared ruleset (W1/W2, `libs/thai-latn.isc`); W3 conditioning is
exercised by the conformance fixtures. Normative text: interscript/maps
`docs/isc-wf-1.md`.

## Filesystem loader (Node)

```typescript
import { configure, transliterate, filesystemStrategy } from "interscript"

configure({ strategies: [filesystemStrategy("./maps")] })
// reads `./maps/<systemCode>.json` on demand, caches
```

## Engines: wasm (default) and host

Two engines implement one contract (`Engine`, `src/engine/types.ts`).
The **wasm** engine is the default: it is byte-identical to the host
engine on the golden capture and uses about a third of its memory. The
**host** engine — the TypeScript ISC parser + RegExp executor — is
deprecated for transliteration (`engine: "host"`) and kept for ML funcall
maps, which the runtime routes to it automatically through
`transliterateAsync`. The
**wasm** engine is the
[interscript-rs](https://github.com/interscript/interscript-rs) core
compiled to WebAssembly, fed ISC *source* through the same strategies
list. It ships **inside this package** — the payload is vendored at
`packages/engine-wasm/` and exposed as the `interscript/engine-wasm`
subpath; there is no separate npm package and no second version line:

```typescript
import { configure, transliterate, wasmEngine } from "interscript"
import { iscStrategy } from "interscript"

// same strategies as the host engine; the ISC strategies carry a raw
// source channel the wasm engine reads
configure({ strategies: [iscStrategy({ baseUrl: "/maps" })], engine: "wasm" })

// or a configured instance: a pre-packed closure (iscrs bundle), a
// platform-initialised module for browser / workerd, ...
const engine = wasmEngine({ bundles: [closureJson] })
configure({ engine })
```

A precompiled closure (`iscrs bundle --compiled`, rs 0.4.8) carries the
built documents directly — no ISC parse in wasm:
`wasmEngine({ compiledBundles: [compiledJson] })`, or
`preloadCompiled(json)` on an existing `WasmEngine`.

Parity is CI-enforced: host === wasm === the rs golden capture, byte for
byte, on the recorded subset on every pull request and on the whole
corpus (16k golden rows + 19k embedded-test rows, 461 maps) nightly.
Cold-start, memory and throughput numbers, the packaging (the engine
travels in the tarball — 1.24 MB packed, 1.18 MiB — and is only instantiated
when `engine: "wasm"` is selected; the default host engine never loads
it), and the worker memory budget (~150–250 B of wasm
linear memory per byte of the largest map source; never load the whole
corpus into one instance in a 128 MB isolate) are in
[docs/WASM-ENGINE.md](docs/WASM-ENGINE.md).

## Map-level ML: `rababa config:` capability matrix

`rababa config: "<key>"` resolves `<key>` in two steps
(interscript-models `SPEC.md` §6):

1. a registered legacy config (`"200"`, the `rababa-configs` default)
   runs the Rababa CBHG ONNX export unchanged;
2. otherwise a key shaped like an IMF model id (`-`-separated,
   `[A-Za-z0-9._-]`) resolves through the `models.yaml` index
   (`INTERSCRIPT_ML_INDEX` / `INTERSCRIPT_ML_CACHE`, verified cache hit
   or sha256-verified download — never a bare URL) and runs the
   artifact's runtime: `kind: plane` zips through the plane K-pass
   model, IMF v1 zips through the IMF v1 greedy decode.

Unshaped keys keep the legacy ``No rababa config registered under '…'``
error without touching the index. `rababa_reverse` (harakat stripping)
is deterministic and needs no model. A bare `rababa` (no `config:`) is a
`MapLogicError` (`rababa requires config:`) on every surface — it never
falls back to a default config.

| path | `rababa config: "200"` | `rababa config: "<model-id>"` | `rababa_reverse` |
|---|---|---|---|
| wasm engine (`engine: "wasm"`, the default) | map loads; running refuses with `UnsupportedOperationError` (the wasm module has no `ml` feature) | same `Unsupported` refusal | runs |
| host engine (`engine: "host"`, and the automatic `transliterateAsync` fallback for ML funcall maps) | yes — CBHG ONNX through `onnxruntime-node` / `onnxruntime-web` | yes — plane or IMF v1 through the `imf` registry (`onnxruntime-node` in Node, `onnxruntime-web` in browsers) | yes |

## CLI

```bash
npx interscript -s bgnpcgn-ukr-Cyrl-Latn-2019 -i input.txt --maps-dir ./maps
```

Reads stdin if `-i` is omitted; writes stdout if `-o` is omitted.

## Architecture

| Principle | Implementation |
|-----------|----------------|
| **OCP** | Discriminated unions for AST; new node kinds add via variants + executor registry entries |
| **MECE** | One responsibility per module: `errors`, `types`, `stdlib`, `loader`, `loaders`, `detector`, `runtime/{context,compile-item,executor,interpreter}`, `engine/{types,host,wasm,module}` (the engine contract, the host engine over the runtime, the wasm adapter, the one wasm import site) |
| **DRY** | `compileItem` shared by all executors; `ExecutionContext` shared state |
| **Model-driven** | `types.ts` defines domain (Stage, Rule, Item); everything else references it |
| **Performance** | Trie-based parallel replace (O(n) single pass), cached maps, lazy alias resolution |

### Public API

| Ruby | TypeScript |
|------|------------|
| `Interscript.transliterate(systemCode, string)` | `transliterate(systemCode, input, stage?)` |
| `Interscript.transliterate_each(systemCode, string)` | `transliterateEach(systemCode, input, stage?)` (wasm engine) |
| `iscrs reverse` | `reverse(systemCode, input, stage?)` |
| `Interscript.load(systemCode)` | `loadMap(systemCode)` |
| `Interscript.detect(input, output)` | `detect(input, output, opts?)` |

### Generating JSON IR

The Ruby gem ships `Compiler::JsonIR` (PR [#757](https://github.com/interscript/interscript-ruby/pull/757)):

```bash
cd interscript-ruby
bundle exec rake compile:json_ir[target_directory]
```

Or programmatically:

```ruby
require "interscript/compiler/json_ir"
Interscript::Compiler::JsonIR.call(Interscript.parse(map_name)).code
```

## Development

```bash
npm ci
npm test              # 118 unit + property + edge tests
npm run test:coverage # 80% thresholds enforced
npm run test:bench    # benchmark suite (regression detection)
npm run test:parity   # Ruby parity tests (requires fixtures)
npm run test:engine   # engine adapter specs + host/wasm parity (golden subset with the sibling checkouts)
npm run lint
npm run build
```

Generate fresh parity fixtures (requires Ruby + interscript gem):

```bash
npm run gen:parity
```

## Test coverage

- **Unit:** stdlib, interpreter, executor, compile-item, loader, errors, detector
- **Property:** deterministic PRNG; round-trip, idempotence, longest-match invariants
- **Edge cases:** empty input, 10k chars, astral plane, determinism
- **Parity:** byte-exact comparison with Ruby interpreter across 5 sample maps
- **Bench:** trie reuse, parallel replace, end-to-end transliteration

## Browser support

Contextual rules compile to lookbehind/lookahead assertions, so the
runtime requires a browser engine with RegExp lookbehind: Safari 16.4+,
Chrome 62+, Firefox 78+, Edge 79+ (and any bundler target that does not
transpile `RegExp` semantics away). Older Safari builds fail at match
time rather than mis-transliterating.

## License

BSD-3-Clause — Ribose Inc.

## See also

- [Interscript Ruby](https://github.com/interscript/interscript-ruby) — reference runtime
- [Interscript maps](https://github.com/interscript/maps) — map corpus
- [Interscript.org](https://www.interscript.org) — main site
