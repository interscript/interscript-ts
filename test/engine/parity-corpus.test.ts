/**
 * Dual-engine parity over the corpus fixture set (interscript-ts#167):
 * every map's OWN embedded tests (`tests { ... }` in the .isc source),
 * run through both engines.
 *
 * The row set is the maps corpus (sibling `../maps`, maps + libs — the
 * 450+ map fixture set every runtime's conformance sweep reads) plus the
 * in-repo ISC fixtures. Rows come from the host parser's reading of each
 * source, so both engines are asked the same question about the same map.
 * A corpus map is addressed by its FILE name (the loader's address), the
 * in-repo fixtures by the system code they declare.
 *
 * The gate is agreement: host === wasm, byte for byte, or both raising
 * (the ML funcall map cannot run on either sync path). Pass rates against
 * the embedded expectations are reported per engine — the host's own rate
 * is gated by test/isc/end-to-end.test.ts.
 *
 * The in-repo half always runs. The corpus half is the full suite
 * (`PARITY_FULL=1`; it parses the whole corpus on both engines) and skips
 * otherwise, or without the sibling checkout.
 */

import { describe, it, expect } from "vitest"
import { join } from "path"
import { parseIsc } from "../../src/isc/parser.ts"
import {
  corpusSources,
  describeDelta,
  engines,
  fixtureSources,
  compare,
  type GoldenRow,
  type Sources,
} from "./helpers.ts"

const FULL = process.env.PARITY_FULL === "1"
const FIXTURE_DIRS = [
  join(__dirname, "..", "fixtures", "wf1"),
  join(__dirname, "..", "fixtures", "reverse"),
]
const corpus = FULL ? corpusSources() : undefined

/** Every embedded test of every distinct source, as golden-shaped rows. */
function embeddedTests(
  sources: Sources,
  address: (key: string, systemCode: string) => string,
): GoldenRow[] {
  const rows: GoldenRow[] = []
  const seen = new Set<string>()
  for (const [key, src] of Object.entries(sources)) {
    if (seen.has(src)) continue // fixtures are keyed by stem AND system code
    seen.add(src)
    const doc = parseIsc(src, key)
    const code = address(key, doc.systemCode)
    for (const t of doc.tests) rows.push({ map: code, src: t.input, out: t.expected })
  }
  return rows
}

const localSources: Sources = Object.assign({}, ...FIXTURE_DIRS.map((d) => fixtureSources(d)))
const localRows = embeddedTests(localSources, (_key, systemCode) => systemCode)
const corpusRows = corpus ? embeddedTests(corpus, (key) => key) : []

describe("dual-engine parity — in-repo ISC fixtures (embedded tests)", () => {
  it("host === wasm on every fixture test", () => {
    const pair = engines(localSources)
    const deltas = compare(localRows, pair)
    expect(deltas.map(describeDelta), deltas.slice(0, 10).map(describeDelta).join("\n")).toEqual([])
    expect(localRows.length).toBeGreaterThan(0)
    expect(pair.wasm.loadedMaps().length).toBeGreaterThan(0)
  })
})

describe.skipIf(corpusRows.length === 0)(
  "dual-engine parity — corpus embedded tests (full suite)",
  () => {
    it("host === wasm on every corpus map's own tests", () => {
      if (!corpus) return
      const pair = engines(corpus)
      const started = performance.now()
      const deltas = compare(corpusRows, pair)
      const elapsed = ((performance.now() - started) / 1000).toFixed(1)

      const rate = (engine: "host" | "wasm"): string => {
        let pass = 0
        let ran = 0
        for (const row of corpusRows) {
          try {
            ran++
            if (pair[engine].transliterate(row.map, row.src, "main") === row.out) pass++
          } catch {
            /* ran, not passed */
          }
        }
        return `${((pass / ran) * 100).toFixed(2)}% (${pass}/${ran})`
      }
      const mib = ((pair.wasm.memoryBytes() ?? 0) / 1048576).toFixed(1)
      const maps = new Set(corpusRows.map((r) => r.map)).size
      console.info(
        `[engine-parity] corpus embedded tests (FULL): rows=${corpusRows.length} maps=${maps} ` +
          `loaded=${pair.wasm.loadedMaps().length} wasm-mem=${mib}MiB deltas=${deltas.length} ` +
          `host-vs-expected=${rate("host")} wasm-vs-expected=${rate("wasm")} in ${elapsed}s`,
      )

      expect(
        deltas.map(describeDelta),
        `host/wasm disagree on ${deltas.length} row(s); first deltas:\n${deltas.slice(0, 10).map(describeDelta).join("\n")}`,
      ).toEqual([])
      expect(pair.wasm.loadedMaps().length).toBeGreaterThan(400)
    }, 900_000)
  },
)
