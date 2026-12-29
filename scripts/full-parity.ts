/**
 * Full-parity runner: replays every Ruby-generated fixture sample through
 * interscript-ts and compares against Ruby's output.
 *
 * Maps are loaded from the ISC corpus (the sibling interscript/maps
 * checkout, or MAPS_DIR) via iscBundledStrategy — the same .isc sources
 * Ruby ran against. Every fixture sample is classified as pass, diff,
 * error, or missing-map.
 *
 * Run: npx tsx scripts/full-parity.ts
 * Corpus: MAPS_DIR=/path/to/maps (default: ../../maps next to this repo)
 */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { configure, reset, transliterate } from "../src/index.js"
import { iscBundledStrategy } from "../src/isc/loader.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = resolve(HERE, "../test/fixtures/full-parity.json")

/** Locate the ISC corpus: maps/ + libs/ dirs (or a flat maps dir). */
function resolveCorpus(): { root: string; mapsDir: string; libsDir: string | undefined } {
  const candidates = [
    process.env.MAPS_DIR,
    resolve(HERE, "../../maps"),
    resolve(HERE, "../../interscript.org/public/maps"),
  ].filter((p): p is string => Boolean(p))

  for (const candidate of candidates) {
    const nested = resolve(candidate, "maps")
    if (existsSync(nested)) {
      const libs = resolve(candidate, "libs")
      return { root: candidate, mapsDir: nested, libsDir: existsSync(libs) ? libs : undefined }
    }
    if (existsSync(candidate)) {
      const libs = resolve(candidate, "..", "libs")
      return { root: candidate, mapsDir: candidate, libsDir: existsSync(libs) ? libs : undefined }
    }
  }
  throw new Error(`No ISC corpus found (tried: ${candidates.join(", ")})`)
}

interface Fixture {
  system_code: string
  input: string
  expected: string
  ruby_actual: string
}
interface Payload {
  samples: Fixture[]
  skipped: { system_code: string; input: string; error: string }[]
}

const corpus = resolveCorpus()
const sources: Record<string, string> = {}
// libs first, maps second: a map shadows a same-named library (Ruby's
// locate order).
for (const dir of [corpus.libsDir, corpus.mapsDir]) {
  if (!dir) continue
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".isc")) continue
    sources[f.replace(/\.isc$/, "")] = readFileSync(resolve(dir, f), "utf8")
  }
}

const payload = JSON.parse(readFileSync(FIXTURES, "utf8")) as Payload

reset()
configure({ strategies: [iscBundledStrategy(sources)] })

const tested: { system_code: string; input: string; expected: string; actual: string }[] = []
const errors: { system_code: string; input: string; error: string }[] = []
const missing: { system_code: string; input: string }[] = []
let passed = 0

for (const fx of payload.samples) {
  if (!(fx.system_code in sources)) {
    missing.push({ system_code: fx.system_code, input: fx.input })
    continue
  }
  let actual: string
  try {
    actual = transliterate(fx.system_code, fx.input)
  } catch (e) {
    errors.push({
      system_code: fx.system_code,
      input: fx.input,
      error: (e as Error).message,
    })
    continue
  }
  if (actual === fx.ruby_actual) {
    passed++
  } else {
    tested.push({
      system_code: fx.system_code,
      input: fx.input,
      expected: fx.ruby_actual,
      actual,
    })
  }
}

const grouped = new Map<string, { count: number; first: (typeof tested)[number] }>()
for (const t of tested) {
  const existing = grouped.get(t.system_code)
  if (existing) existing.count++
  else grouped.set(t.system_code, { count: 1, first: t })
}

const total = payload.samples.length
const failed = tested.length + errors.length + missing.length
const passRate = total === 0 ? "NaN" : ((passed / total) * 100).toFixed(1)

console.log("=== Full Parity Report ===")
console.log(`Corpus: ${corpus.root} (${Object.keys(sources).length} .isc sources)`)
console.log(
  `Total samples: ${total} across ${new Set(payload.samples.map((s) => s.system_code)).size} maps`,
)
console.log(`Passed: ${passed}`)
console.log(`Diffs: ${tested.length} across ${grouped.size} maps`)
console.log(
  `Errors: ${errors.length} across ${new Set(errors.map((e) => e.system_code)).size} maps`,
)
console.log(`Missing maps: ${missing.length}`)
console.log(`Pass rate: ${passRate}%`)

if (tested.length > 0) {
  console.log()
  console.log("Maps with diffs:")
  for (const [code, info] of [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`  ${code} (${info.count} diffs)`)
    console.log(`    input:    ${JSON.stringify(info.first.input)}`)
    console.log(`    expected: ${JSON.stringify(info.first.expected)}`)
    console.log(`    actual:   ${JSON.stringify(info.first.actual)}`)
  }
}

if (errors.length > 0) {
  console.log()
  console.log("Errors by message:")
  const byError = new Map<string, { count: number; code: string; input: string }>()
  for (const e of errors) {
    const existing = byError.get(e.error)
    if (existing) existing.count++
    else byError.set(e.error, { count: 1, code: e.system_code, input: e.input })
  }
  for (const [error, info] of [...byError.entries()].sort((a, b) => b[1].count - a[1].count)) {
    console.log(`  ${info.count} — ${info.code}: ${error.slice(0, 160)}`)
  }
}

if (missing.length > 0) {
  console.log()
  console.log("Missing maps:")
  for (const code of [...new Set(missing.map((m) => m.system_code))].sort()) {
    console.log(`  ${code} (${missing.filter((m) => m.system_code === code).length} samples)`)
  }
}

if (payload.skipped.length > 0) {
  console.log()
  console.log(`Ruby skipped: ${payload.skipped.length}`)
  const byReason = new Map<string, number>()
  for (const s of payload.skipped) {
    byReason.set(s.error, (byReason.get(s.error) ?? 0) + 1)
  }
  for (const [reason, count] of [...byReason.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log(`  ${count} — ${reason.slice(0, 100)}`)
  }
}

if (failed > 0) {
  process.exitCode = 1
}
