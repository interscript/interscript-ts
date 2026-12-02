/**
 * Dual-engine parity over the rs golden capture (interscript-ts#167).
 *
 * Replays rows of interscript-rs `tests/golden/isc-wf0.jsonl` — the
 * cross-runtime contract, captured once by `iscrs capture` (native rs) —
 * through BOTH engines over the same corpus sources and requires:
 *
 *   1. host === wasm, byte for byte, on every row (the parity gate);
 *   2. wasm === golden, byte for byte, on every row — the golden IS the
 *      rs engine's own output, so this pins the vendored binary to the
 *      native capture across the wasm boundary (the host's additivity
 *      gate lives in test/golden-isc-wf0.test.ts).
 *
 * Default run: the recorded subset — first 20 rows of each of the 10
 * parity maps (the rs harness's row set). `PARITY_FULL=1` replays the
 * whole capture (every map; the wasm instance then holds the whole
 * corpus — ~380 MiB of linear memory, fine in Node, never in a worker).
 * Skips when the sibling checkouts are absent.
 */

import { describe, it, expect } from "vitest"
import {
  PARITY_MAPS,
  compare,
  corpusSources,
  describeDelta,
  engines,
  goldenRows,
  goldenSubset,
  mapsOf,
} from "./helpers.ts"

const FULL = process.env.PARITY_FULL === "1"
const rows = goldenRows()
const sources = corpusSources()
const selected = rows ? (FULL ? rows : goldenSubset(20)) : []
const maps = mapsOf(selected)

describe.skipIf(!rows || !sources)("dual-engine parity — rs golden capture (isc-wf0)", () => {
  it(
    FULL
      ? "every golden row: host === wasm === golden"
      : "the recorded subset: host === wasm === golden",
    () => {
      if (!rows || !sources) return
      const pair = engines(sources)
      const started = performance.now()
      const deltas = compare(selected, pair)
      const elapsed = ((performance.now() - started) / 1000).toFixed(1)

      // wasm vs the native capture (rs is the binary's own source of truth)
      const fromGolden: string[] = []
      for (const row of selected) {
        let got: string
        try {
          got = pair.wasm.transliterate(row.map, row.src, "main")
        } catch (e) {
          got = `\0error:${(e as Error).message}`
        }
        if (got !== row.out) {
          if (fromGolden.length < 10) {
            fromGolden.push(
              `${row.map}: ${JSON.stringify(row.src)} -> ${JSON.stringify(got)} (golden ${JSON.stringify(row.out)})`,
            )
          } else fromGolden.push(row.map)
        }
      }

      const mib = ((pair.wasm.memoryBytes() ?? 0) / 1048576).toFixed(1)
      console.info(
        `[engine-parity] golden ${FULL ? "FULL" : "subset"}: rows=${selected.length} maps=${maps.length} ` +
          `loaded=${pair.wasm.loadedMaps().length} wasm-mem=${mib}MiB host-vs-wasm-deltas=${deltas.length} ` +
          `wasm-vs-golden-deltas=${fromGolden.length} in ${elapsed}s`,
      )

      expect(
        deltas.map(describeDelta),
        `host/wasm disagree on ${deltas.length} row(s); first deltas:\n${deltas.slice(0, 10).map(describeDelta).join("\n")}`,
      ).toEqual([])
      expect(
        fromGolden,
        `wasm diverges from the rs golden on ${fromGolden.length} row(s):\n${fromGolden.slice(0, 10).join("\n")}`,
      ).toEqual([])
      expect(selected.length).toBeGreaterThan(0)
      // the subset is the recorded one: the 10 parity maps, golden file order
      if (!FULL) expect([...maps].sort()).toEqual([...PARITY_MAPS].sort())
    },
    FULL ? 900_000 : 300_000,
  )
})
