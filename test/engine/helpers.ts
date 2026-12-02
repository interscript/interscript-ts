/**
 * Shared plumbing for the dual-engine parity suite (interscript-ts#167):
 * both engines over the SAME ISC sources, compared byte for byte.
 *
 * Two corpora:
 *   - the in-repo ISC fixtures (`test/fixtures/{wf1,reverse}/*.isc`) —
 *     always present, no sibling checkout needed;
 *   - the maps corpus (sibling `../maps`) and the rs golden capture
 *     (sibling `../interscript-rs/tests/golden/isc-wf0.jsonl`) — located
 *     exactly as the existing golden specs locate them (`GOLDEN_ROOT`
 *     overrides the sibling root); `undefined` when absent, so a spec can
 *     skip instead of fail on a standalone checkout.
 *
 * Engines are driven directly (not through `configure`): the suite holds
 * one host engine and one wasm engine side by side and asks each the same
 * question. The public facade is exercised by test/engine/wasm-engine.test.ts.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseIsc } from "../../src/isc/parser.ts"
import { iscBundledStrategy } from "../../src/isc/loader.ts"
import { HostEngine } from "../../src/engine/host.ts"
import { WasmEngine } from "../../src/engine/wasm.ts"
import type { SystemCode } from "../../src/types.ts"

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
export const SIBLING_ROOT = process.env.GOLDEN_ROOT ?? resolve(REPO_ROOT, "..")
export const MAPS_DIRS = [join(SIBLING_ROOT, "maps", "maps"), join(SIBLING_ROOT, "maps", "libs")]
export const GOLDEN_WF0 = join(SIBLING_ROOT, "interscript-rs", "tests", "golden", "isc-wf0.jsonl")

/**
 * The 10 maps the rs wasm parity harness runs (interscript-rs
 * `tools/wasm-parity/parity.mjs`), chosen there for script and dependency
 * coverage; the default subset of the golden spec is their first rows.
 */
export const PARITY_MAPS: readonly SystemCode[] = [
  "iso-rus-Cyrl-Latn-9-2026",
  "alalc-ara-Arab-Latn-1997",
  "alalc-amh-Ethi-Latn-1997",
  "alalc-zho-Hani-Latn-2012",
  "bgnpcgn-ell-Grek-Latn-1962",
  "var-kor-Hang-Latn-mr-1939",
  "alalc-hye-Armn-Latn-2022",
  "un-mar-Deva-Latn-2016",
  "bgnpcgn-mkd-Cyrl-Latn-1981",
  "din-grc-Grek-Latn-31634-2011-t1",
]

export type Sources = Record<string, string>

/**
 * `*.isc` files of a directory, keyed by file stem AND by the system code
 * each declares — the way test/reverse.test.ts keys its fixtures, since a
 * `dependency "stem"` target may address a map whose `system` code differs.
 */
export function fixtureSources(dir: string): Sources {
  const sources: Sources = {}
  if (!existsSync(dir)) return sources
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".isc"))) {
    const src = readFileSync(join(dir, f), "utf8")
    sources[f.replace(/\.isc$/, "")] = src
    sources[parseIsc(src, f).systemCode] = src
  }
  return sources
}

/** The maps corpus (maps + libs), keyed by file stem; `undefined` without the sibling. */
export function corpusSources(): Sources | undefined {
  if (!MAPS_DIRS.some((d) => existsSync(d))) return undefined
  const sources: Sources = {}
  for (const dir of MAPS_DIRS) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".isc"))) {
      sources[f.replace(/\.isc$/, "")] = readFileSync(join(dir, f), "utf8")
    }
  }
  return sources
}

export interface GoldenRow {
  readonly map: string
  readonly src: string
  readonly out: string
}

/** Every row of the rs golden capture (`iscrs capture`, ISC-WF-0); `undefined` without the sibling. */
export function goldenRows(): GoldenRow[] | undefined {
  if (!existsSync(GOLDEN_WF0)) return undefined
  return readFileSync(GOLDEN_WF0, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as GoldenRow)
}

/** The first `rowsPerMap` rows of each of `maps`, in file order — the recorded subset. */
export function goldenSubset(rows: number, maps: readonly SystemCode[] = PARITY_MAPS): GoldenRow[] {
  const perMap = new Map<string, number>()
  const out: GoldenRow[] = []
  for (const row of goldenRows() ?? []) {
    if (!maps.includes(row.map)) continue
    const n = perMap.get(row.map) ?? 0
    if (n >= rows) continue
    perMap.set(row.map, n + 1)
    out.push(row)
  }
  const missing = maps.filter((m) => !perMap.has(m))
  if (missing.length) throw new Error(`no golden rows for: ${missing.join(", ")}`)
  return out
}

/** Map names of a row set, in first-seen order. */
export function mapsOf(rows: readonly GoldenRow[]): SystemCode[] {
  return [...new Set(rows.map((r) => r.map))]
}

export interface Engines {
  readonly host: HostEngine
  readonly wasm: WasmEngine
}

/** One host engine and one wasm engine over the same sources. */
export function engines(sources: Sources): Engines {
  return {
    host: new HostEngine([iscBundledStrategy(sources)]),
    wasm: new WasmEngine({ strategies: [iscBundledStrategy(sources)] }),
  }
}

/** What an engine did with a row: the bytes, or the error class it raised. */
export type Outcome =
  { readonly ok: true; readonly out: string } | { readonly ok: false; readonly error: string }

export function outcome(run: () => string): Outcome {
  try {
    return { ok: true, out: run() }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.constructor.name : String(e) }
  }
}

export interface ParityDelta {
  readonly map: SystemCode
  readonly src: string
  readonly host: Outcome
  readonly wasm: Outcome
}

/**
 * Run every row through both engines; a delta is any row where they
 * disagree — different bytes, or one succeeding where the other raises.
 * Both raising is agreement (the ML funcall maps cannot run on either).
 */
export function compare(rows: readonly GoldenRow[], pair: Engines, stage = "main"): ParityDelta[] {
  const deltas: ParityDelta[] = []
  for (const row of rows) {
    const host = outcome(() => pair.host.transliterate(row.map, row.src, stage))
    const wasm = outcome(() => pair.wasm.transliterate(row.map, row.src, stage))
    if (host.ok !== wasm.ok || (host.ok && wasm.ok && host.out !== wasm.out)) {
      deltas.push({ map: row.map, src: row.src, host, wasm })
    }
  }
  return deltas
}

export function describeDelta(d: ParityDelta): string {
  const show = (o: Outcome): string => (o.ok ? JSON.stringify(o.out) : `throws ${o.error}`)
  return `${d.map}: ${JSON.stringify(d.src)}  host=${show(d.host)}  wasm=${show(d.wasm)}`
}
