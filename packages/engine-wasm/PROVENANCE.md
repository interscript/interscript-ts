# Provenance — the vendored `@interscript/engine-wasm` payload

This directory is a byte-for-byte copy of the npm package that
`interscript-rs`'s `tools/wasm/build.sh` (the one build path behind
`.github/workflows/wasm-publish.yml`) lays out in that repo's `./wasm`.
It is vendored here because the package is **not yet published** to npm
(publishing is owner-gated). `interscript` depends on it as
`file:packages/engine-wasm`, so the adapter in `src/engine/wasm.ts` can
land and be verified against the real binary before any publish.

Nothing in this directory is edited by hand. To refresh it, rebuild from
the rs repo and copy the output here (then re-record the table below).

## Build record

| | |
| --- | --- |
| source repository | https://github.com/interscript/interscript-rs |
| source commit | `2e7c531a6d28670a220c3d53cba1b4434073f56b` (`v0.4.2-3-g2e7c531`, main) |
| crate version (`version()` from the binary) | `0.4.2` |
| build command | `tools/wasm/build.sh /tmp/is-rs-167/wasm 0.4.2` (wasm-pack `build --target web --out-name engine --release --no-default-features --features wasm`, `wasm-opt -Oz`) |
| rustc | 1.98.0 (88d9e12ae 2026-08-18) |
| wasm-pack | 0.13.1 |
| wasm-bindgen | 0.2.130 |
| built | 2026-12-02, macOS aarch64 host |

## Files (sha256)

```
    31197  e44618879f51dfa227638c9d7e146569132fd4908d1e35faa2966ee1697765d2  engine.js
  2532541  7e776bb81e71a66cd8cabc54a34c22d92b6b51bf05e9e70a7b733c5514698fe3  engine_bg.wasm
    11989  eb376e84e9d5044a011e981dfa4f6100f73d652e719bde7c64f89caac9f42920  engine.d.ts
     5631  d514b149e1635f262a1fe34eb84dee006b160b7ccef917c04c93a970d0167613  engine_bg.wasm.d.ts
      979  14ccca18d01379bb7cda4ca76acfba6efbf323086784ebfbc322c8d1493d2e0a  package.json
    11279  1e93ca2cc020a830f4024938980e29e06f71f2f65b3834f4cb017011faff8949  README.md
     1519  2c5a38410dd8fc6aa755964e87362076949fff583d977bf1cabffd8243df3594  LICENSE
```

Verify: `shasum -a 256 packages/engine-wasm/*` (the `prepare-pkg.mjs` run
in the rs build prints the same rows for the first five files).

`README.md` and `LICENSE` are the copies `prepare-pkg.mjs` places
alongside the payload. `package.json` is the manifest `prepare-pkg.mjs`
writes, verbatim (`files`, `exports`, `sideEffects`, `version: 0.4.2` =
the crate version) — no local edits. The Node loader in
`src/engine/module.ts` reads the `.wasm` bytes by resolving the exported
`./package.json` subpath and joining `engine_bg.wasm`, precisely because
the `exports` map does not expose the binary — so the same loader works
against the published package unchanged.

## Swapping in the published package

When `@interscript/engine-wasm` is published (owner-gated dispatch of
`wasm-publish.yml`):

1. Delete this directory.
2. Replace the dependency in the root `package.json`:
   `"@interscript/engine-wasm": "file:packages/engine-wasm"` →
   `"@interscript/engine-wasm": "<published range>"`, then `npm install`
   to refresh `package-lock.json`.
3. Run `npm run test:parity:engine` (host vs wasm over the golden corpus)
   against the published binary and record its `version()` + sha next to
   the run, as `tools/wasm/README.md` in the rs repo asks.

No source change is needed: `src/engine/module.ts` is the only import
site and imports the bare specifier `@interscript/engine-wasm`.

**Before the next `interscript` publish**: the `file:` spec must have been
swapped. A `file:` dependency is published verbatim in `package.json` and
cannot be installed by consumers. The vendored directory itself never
ships (the root `files` allowlist is `dist`, `README.md`, `LICENSE`).

## Size budget (from the rs README, same artifact sizes)

| artifact | raw | gzip |
| --- | ---: | ---: |
| `engine_bg.wasm` | 2 532 541 B | 933 668 B |
| `engine.js` | 31 197 B | 5 816 B |

The binding constraint is wasm linear memory (never shrinks; ~150–250 B
per byte of the largest map source parsed in the instance) — see
`docs/WASM-ENGINE.md`.

License: BSD-3-Clause (the crate's) — `LICENSE` here.
