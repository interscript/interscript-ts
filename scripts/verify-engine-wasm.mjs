// Verify the wasm engine payload shipped inside this package
// (packages/engine-wasm, the `interscript/engine-wasm` subpath) against
// the build record in packages/engine-wasm/PROVENANCE.md — every file's
// sha256 must match the recorded row, so a refreshed or tampered binary
// cannot pass as the recorded build without the record being updated
// with it. The directory must also stay manifest-free: a nested
// package.json would be a package of its own and shadow the subpath.
//
//   node scripts/verify-engine-wasm.mjs
//
// The record is the reviewable object (the same convention as the rs
// publish path's prepare-pkg.mjs, which prints these rows at build time).

import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, "../packages/engine-wasm")
const record = readFileSync(join(dir, "PROVENANCE.md"), "utf8")
const present = readdirSync(dir)

// Rows look like `  2532541  7e776b…  engine_bg.wasm` inside a fenced block.
const expected = new Map()
for (const line of record.split("\n")) {
  const m = /^\s*\d+\s+([0-9a-f]{64})\s+(\S+)\s*$/.exec(line)
  if (m) expected.set(m[2], m[1])
}
if (expected.size === 0) {
  console.error("verify-engine-wasm: no sha256 rows found in PROVENANCE.md")
  process.exit(2)
}

let bad = 0
for (const [name, sha] of expected) {
  const actual = createHash("sha256")
    .update(readFileSync(join(dir, name)))
    .digest("hex")
  const ok = actual === sha
  if (!ok) bad++
  console.log(
    `${ok ? "ok  " : "BAD "} ${name}  recorded ${sha.slice(0, 12)}  actual ${actual.slice(0, 12)}`,
  )
}

// The payload files the adapter needs must all be present and recorded.
const payload = ["engine.js", "engine_bg.wasm", "engine.d.ts", "engine_bg.wasm.d.ts"]
const unrecorded = payload.filter((f) => present.includes(f) && !expected.has(f))
const missing = payload.filter((f) => !present.includes(f))
if (unrecorded.length) {
  console.error(
    `verify-engine-wasm: payload files without a recorded sha256: ${unrecorded.join(", ")}`,
  )
}
if (missing.length) {
  console.error(`verify-engine-wasm: payload files missing: ${missing.join(", ")}`)
}
// The engine ships as this package's `./engine-wasm` subpath (root
// package.json `exports`); a manifest here would shadow it. The manifest
// the rs build writes is recorded in PROVENANCE.md instead.
if (present.includes("package.json")) {
  console.error(
    "verify-engine-wasm: packages/engine-wasm/package.json must not exist (it would shadow the ./engine-wasm subpath; record the manifest fields in PROVENANCE.md)",
  )
  process.exit(1)
}
if (bad || unrecorded.length || missing.length) {
  console.error(`verify-engine-wasm: ${bad} file(s) differ from the provenance record`)
  process.exit(1)
}
console.log(`verify-engine-wasm: ${expected.size} files match the provenance record`)
