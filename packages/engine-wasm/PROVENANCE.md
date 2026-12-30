# Provenance — the wasm engine payload (`interscript/engine-wasm`)

This directory is the wasm engine the `interscript` package **ships
inside itself**: the build output of `interscript-rs`'s
`tools/wasm/build.sh` (the one build path behind that repo's
`.github/workflows/wasm-publish.yml`), vendored into the package and
served by the root `package.json` `exports` map as the subpath
`interscript/engine-wasm` (the glue) and
`interscript/engine-wasm/engine_bg.wasm` (the binary). There is **no
separate npm package** and no swap path: one package, one version line.

The directory is deliberately **manifest-free** — a nested
`package.json` would be a package of its own and shadow the subpath. The
manifest the rs build writes is recorded below instead;
`scripts/verify-engine-wasm.mjs` checks every file here against the
table below and refuses the directory if a `package.json` appears.

Only two files are edited by hand: `README.md` (the rs README with its
packaging sections rewritten for this layout) and this file. To refresh
the payload, rebuild from the rs repo and copy the output here (never
its `package.json`), then re-record the table below.

## Build record

| | |
| --- | --- |
| source repository | https://github.com/interscript/interscript-rs |
| source commit | `eb109634c2e15944f146a9f122d2f3198e5dff6c` (`v0.4.8`, `release: bump to 0.4.8 (#104)`) |
| crate version (`version()` from the binary) | `0.4.8` |
| build command | `tools/wasm/build.sh <out> 0.4.8` (wasm-pack `build --target web --out-name engine --release --no-default-features --features wasm,capi`, `wasm-opt -Oz`) |
| rustc | 1.98.0 (88d9e12ae 2026-08-18; rustup toolchain 1.98.0) |
| wasm-pack | 0.15.2 |
| wasm-bindgen | 0.2.131 |
| built | 2026-12-30, macOS aarch64 host |
| vendored | 2026-12-30 (in-package) |

## Files (sha256)

```
    40211  183225c093301111829d2f194637432d613e9edd10f81fc9dbe99bc6a3a2fc95  engine.js
  2669441  41a47e6df0205c9e7f2af84fd7f950a8c2a7523c4a6b07e90d2f0198d19bd24d  engine_bg.wasm
    16713  1c726a7638cc392e648f886eeb9d2ddd12e31fa3cf597dcb7735dfab6ed1361d  engine.d.ts
     8504  20883ea8ad62235eb0a0994a00d196c78b88baca01df27273abe5a1edee17719  engine_bg.wasm.d.ts
    28997  b4878ecab4e2cfa3638cdd552e04859aed6e163fed9baaa390d3df6c96df4c5e  README.md
    1519  2c5a38410dd8fc6aa755964e87362076949fff583d977bf1cabffd8243df3594  LICENSE
```

Verify: `shasum -a 256 packages/engine-wasm/*` (the `prepare-pkg.mjs` run
in the rs build prints the same rows for the first four files).

`engine.js`, `engine_bg.wasm`, `engine.d.ts`, `engine_bg.wasm.d.ts` and
`LICENSE` are the copies `prepare-pkg.mjs` places alongside the payload —
byte-identical to the rs build, unedited. `README.md` is the rs README
(27 531 B,
`a56077a50a2b4701a9a5e4b925df19b5565d636c3a84b3211ea42e8080c68524`
as vendored) with only its packaging sections rewritten for this layout:
the title, the in-package intro paragraph, the import specifier, the Node
boot snippet, the size budget's rows and the "building and shipping"
section — the engine documentation in between is the crate's, unchanged.
`PROVENANCE.md` (this file) is local to this package.

## The manifest the rs build writes (not shipped here)

`prepare-pkg.mjs` writes a `package.json` for the standalone-package
layout (979 B, sha256
`7dd5009bf4696134010910a96fbe9944491e4122e43c404d264ceaf8006a8fce` as
vendored). It is **not** kept in this directory — a nested manifest would
shadow the subpath — so its fields are recorded here instead:

| field | value |
| --- | --- |
| `name` | `@interscript/engine-wasm` |
| `version` | `0.4.8` (the crate version; `version()` from the binary) |
| `description` | Interscript ISC map engine compiled to WebAssembly — the interscript-rs runtime, source-string API (no fs, no env, no paths) |
| `license` | `BSD-3-Clause` |
| `type` | `module` |
| `repository` | git `https://github.com/interscript/interscript-rs`, directory `tools/wasm` |
| `homepage` / `bugs` | `https://github.com/interscript/interscript-rs` / `https://github.com/interscript/interscript-rs/issues` |
| `keywords` | interscript, transliteration, isc, wasm, webassembly, i18n, rust |
| `files` | `engine.js`, `engine_bg.wasm`, `engine.d.ts`, `engine_bg.wasm.d.ts`, `README.md` |
| `module` / `types` | `engine.js` / `engine.d.ts` |
| `exports` | `.`: `{ "types": "./engine.d.ts", "default": "./engine.js" }`; `./package.json` |
| `sideEffects` | `[]` |

The equivalent lives in the root `package.json`: the `files` allowlist
carries `packages/engine-wasm`, and the `exports` map serves
`./engine-wasm` (`types` → `engine.d.ts`, `default` → `engine.js`) and
`./engine-wasm/engine_bg.wasm`. The engine keeps its own licence
(`BSD-3-Clause`, `LICENSE` here); the `interscript` package is
`BSD-3-Clause` as well.

## How the runtime reaches it

`src/engine/module.ts` is the ONE import site and imports the package's
own name, `interscript/engine-wasm` — Node's self-reference (a package
with `name` and `exports` can import its own subpaths; TypeScript
resolves it the same way) — so the import is identical in-repo and from
inside a consumer's `node_modules`, and depends on no install layout.
The Node loader boots the glue with `require(esm)` through a
`createRequire` anchored at the module's own URL and reads the binary by
its exported subpath, `interscript/engine-wasm/engine_bg.wasm`.

`test/engine/package-layout.test.ts` proves the layout as shipped: it
packs the tarball, installs it into a throwaway consumer and resolves the
subpath from there (and boots the installed runtime's wasm engine when
the tree is built).

## Footprint

The payload travels in the `interscript` tarball. Measured with
`npm pack --dry-run` (npm 11.21.3, 2026-12-30) on the same built tree:

| `interscript` tarball | packed | unpacked | files |
| --- | ---: | ---: | ---: |
| before (engine a `file:` link, not shipped) | 201.1 kB | 780.2 kB | 256 |
| after (engine inside the package) | 1 241 076 B | 3 580 434 B | 263 |

(after = this tree as measured; this record ships in the tarball, so
editing it moves the packed figure by a byte or two.)

The binary is only instantiated when the wasm engine is selected
(`configure({ engine: "wasm" })`, or a `wasmEngine(...)` instance); the
default host engine never imports the glue.

## Refreshing the payload

1. Rebuild in the rs repo (`tools/wasm/build.sh`); note its commit.
2. Copy `engine.js`, `engine_bg.wasm`, `engine.d.ts`,
   `engine_bg.wasm.d.ts` and `LICENSE` over — never the `package.json`.
3. Re-record the build record and the table above;
   `node scripts/verify-engine-wasm.mjs` must pass.
4. Run the dual-engine parity suite against the new binary
   (`npx vitest run test/engine` with the sibling checkouts; the whole
   capture with `PARITY_FULL=1`) and record its `version()` + sha next
   to the run.

## Size budget (from the rs README, same artifact sizes)

| artifact | raw | gzip |
| --- | ---: | ---: |
| `engine_bg.wasm` | 2 669 441 B | 987 389 B |
| `engine.js` | 40 211 B | 6 654 B |

The binding constraint is wasm linear memory (never shrinks; ~150–250 B
per byte of the largest map source parsed in the instance) — see
`docs/WASM-ENGINE.md`.

License: BSD-3-Clause (the crate's) — `LICENSE` here.
