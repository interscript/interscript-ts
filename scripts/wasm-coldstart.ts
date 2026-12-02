/**
 * wasm engine cold-start + footprint — the numbers that gate the api
 * worker flip (interscript/api#40). The TypeScript twin of interscript-rs
 * `tools/wasm-parity/coldstart.mjs`, measured through THIS adapter.
 *
 *   npx tsx scripts/wasm-coldstart.ts            # every phase, markdown out
 *   npx tsx scripts/wasm-coldstart.ts --json     # one JSON document
 *   npx tsx scripts/wasm-coldstart.ts --workerd  # + workerd via wrangler dev
 *
 * Phases that read MEMORY run in a FRESH child process each (the driver
 * re-execs itself with `--phase`): wasm linear memory never shrinks, so a
 * per-phase figure is only meaningful as the first thing an isolate does.
 * Latency phases share a process. The host engine is measured on the same
 * closure for the comparison the api issue needs (wasm vs host, 10 maps).
 *
 * Absolute numbers are host-dependent: quote them as same-session ratios
 * (the four-runtime benchmark protocol), never as cross-machine absolutes.
 */

import { execFileSync, spawn } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, "..")
const SIBLING = process.env.GOLDEN_ROOT ?? resolve(ROOT, "..")
const GOLDEN = join(SIBLING, "interscript-rs", "tests", "golden", "isc-wf0.jsonl")
const MAPS_DIRS = [join(SIBLING, "maps", "maps"), join(SIBLING, "maps", "libs")]

// The rs harness's 10 maps (tools/wasm-parity/parity.mjs) — the "10-map
// closure" every number about a curated set refers to.
const PARITY_MAPS = [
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
// One map per size class, smallest to largest (the memory curve is driven
// by the LARGEST source parsed in the instance).
const PROBES = [
  "var-Cyrl",
  "iso-rus-Cyrl-Latn-9-2026",
  "alalc-ara-Arab-Latn-1997",
  "var-kor-Hang-Hang-jamo",
  "acadsin-zho-Hani-Latn-2002",
]
const CURVE = [10, 50, 150, 0] // 0 = the whole corpus

const argv = process.argv.slice(2)
const flag = (name: string): boolean => argv.includes(name)
const mib = (bytes: number): number => +(bytes / 1048576).toFixed(1)

function corpusSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const dir of MAPS_DIRS) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".isc"))) {
      sources[f.replace(/\.isc$/, "")] = readFileSync(join(dir, f), "utf8")
    }
  }
  return sources
}

/** The 200-row subset of the golden capture (first 20 per parity map). */
function subsetRows(): { map: string; src: string }[] {
  if (!existsSync(GOLDEN)) return []
  const perMap = new Map<string, number>()
  const rows: { map: string; src: string }[] = []
  for (const line of readFileSync(GOLDEN, "utf8").split("\n")) {
    if (!line.trim()) continue
    const v = JSON.parse(line) as { map: string; src: string }
    if (!PARITY_MAPS.includes(v.map)) continue
    const n = perMap.get(v.map) ?? 0
    if (n >= 20) continue
    perMap.set(v.map, n + 1)
    rows.push({ map: v.map, src: v.src })
  }
  return rows
}

// ----------------------------------------------------------------------
// Child phases — one JSON object on stdout each
// ----------------------------------------------------------------------

async function phase(name: string): Promise<Record<string, unknown>> {
  const sources = corpusSources()
  const { WasmEngine } = await import("../src/engine/wasm.ts")
  const { HostEngine } = await import("../src/engine/host.ts")
  const { iscBundledStrategy } = await import("../src/isc/loader.ts")
  const { bootWasmModuleSync } = await import("../src/engine/module.ts")

  const gc = (): void => {
    globalThis.gc?.()
  }
  const rss0 = process.memoryUsage().rss
  const heap0 = process.memoryUsage().heapUsed

  // phase init: module import + compile + instantiate
  let t = performance.now()
  const mod = bootWasmModuleSync()
  const initMs = performance.now() - t
  const initMem = mod.memoryBytes?.() ?? 0

  if (name === "init") {
    return {
      phase: name,
      init_ms: +initMs.toFixed(1),
      wasm_mem_mib: mib(initMem),
      version: mod.version(),
    }
  }

  if (name === "grammar") {
    // the one-time .parg grammar compile, isolated: the smallest possible map
    const wasm = new WasmEngine({
      strategies: [
        iscBundledStrategy({
          tiny: 'system "T:tiny:1" { stage main { parallel { sub "a" "b" } } }',
        }),
      ],
    })
    t = performance.now()
    wasm.loadMap("tiny")
    return {
      phase: name,
      init_ms: +initMs.toFixed(1),
      grammar_plus_tiny_ms: +(performance.now() - t).toFixed(1),
      wasm_mem_mib: mib(wasm.memoryBytes() ?? 0),
    }
  }

  if (name === "closure" || name === "host-closure") {
    const engine =
      name === "closure"
        ? new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
        : new HostEngine([iscBundledStrategy(sources)])
    const perMap: Record<string, number> = {}
    t = performance.now()
    let first = 0
    for (const code of PARITY_MAPS) {
      const t1 = performance.now()
      engine.loadMap(code)
      const ms = performance.now() - t1
      if (first === 0) first = ms // init + grammar + first parse
      perMap[code] = +ms.toFixed(1)
    }
    const loadMs = performance.now() - t
    gc()
    const loaded = engine.loadedMaps().length
    const out: Record<string, unknown> = {
      phase: name,
      init_ms: +initMs.toFixed(1),
      closure_load_ms: +loadMs.toFixed(0),
      first_map_ms: +first.toFixed(1),
      per_map_ms: perMap,
      maps_loaded: loaded,
      closure_source_bytes: Object.entries(sources)
        .filter(([k]) => engine.loadedMaps().includes(k))
        .reduce((n, [, s]) => n + s.length, 0),
      rss_delta_mib: mib(process.memoryUsage().rss - rss0),
      heap_delta_mib: mib(process.memoryUsage().heapUsed - heap0),
    }
    if (name === "closure") out.wasm_mem_mib = mib(engine.memoryBytes() ?? 0)
    return out
  }

  if (name === "bundle") {
    // The worker boot shape: boot, then ONE pre-packed closure document.
    // The closure is computed WITHOUT loading it (mapDependencies is pure),
    // so this process's arena holds nothing but init + the bundle parse.
    const closure = new Map<string, string>()
    const queue = [...PARITY_MAPS]
    while (queue.length) {
      const code = queue.shift()!
      if (closure.has(code)) continue
      const source = sources[code]
      if (!source) continue
      closure.set(code, source)
      queue.push(...mod.mapDependencies(source))
    }
    const bundle = JSON.stringify({
      format: "interscript-isc-bundle",
      version: 1,
      maps: Object.fromEntries(closure),
    })
    const t1 = performance.now()
    const booted = new WasmEngine({ bundles: [bundle] })
    booted.loadMap(PARITY_MAPS[0]!) // boots (init is done) + loads the bundle
    const bootMs = performance.now() - t1
    gc()
    return {
      phase: name,
      init_ms: +initMs.toFixed(1),
      bundle_bytes: bundle.length,
      bundle_boot_ms: +bootMs.toFixed(0),
      maps_loaded: booted.loadedMaps().length,
      wasm_mem_mib: mib(booted.memoryBytes() ?? 0),
      rss_delta_mib: mib(process.memoryUsage().rss - rss0),
    }
  }

  if (name === "probe") {
    const map = argv[argv.indexOf("--map") + 1]!
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    t = performance.now()
    wasm.loadMap(map)
    return {
      phase: name,
      map,
      source_bytes: sources[map]?.length ?? 0,
      load_ms: +(performance.now() - t).toFixed(1),
      maps_loaded: wasm.loadedMaps().length,
      wasm_mem_mib: mib(wasm.memoryBytes() ?? 0),
      rss_delta_mib: mib(process.memoryUsage().rss - rss0),
    }
  }

  if (name === "curve") {
    // the first N corpus maps (sorted) + their closures, fresh isolate
    const limit = Number(argv[argv.indexOf("--maps") + 1])
    const names = Object.keys(sources)
      .sort()
      .slice(0, limit || undefined)
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    t = performance.now()
    for (const code of names) {
      try {
        wasm.loadMap(code)
      } catch {
        /* the one unbuildable corpus map (rababa) */
      }
    }
    const loadMs = performance.now() - t
    const loaded = wasm.loadedMaps().length
    gc()
    return {
      phase: name,
      requested: limit || "all",
      loaded,
      load_ms: +loadMs.toFixed(0),
      per_map_ms: +(loadMs / loaded).toFixed(1),
      wasm_mem_mib: mib(wasm.memoryBytes() ?? 0),
      rss_delta_mib: mib(process.memoryUsage().rss - rss0),
    }
  }

  if (name === "throughput") {
    const rows = subsetRows()
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    const host = new HostEngine([iscBundledStrategy(sources)])
    const warm = (run: (r: { map: string; src: string }) => string): Record<string, number> => {
      for (const r of rows) run(r) // warm
      const LOOPS = 5
      const t0 = performance.now()
      for (let i = 0; i < LOOPS; i++) for (const r of rows) run(r)
      const ms = performance.now() - t0
      const docs = rows.length * LOOPS
      // single-call latency distribution over the subset
      const samples: number[] = []
      for (let i = 0; i < 3; i++) {
        for (const r of rows) {
          const t1 = performance.now()
          run(r)
          samples.push(performance.now() - t1)
        }
      }
      samples.sort((a, b) => a - b)
      const p = (q: number): number =>
        +samples[Math.min(samples.length - 1, Math.floor(q * samples.length))]!.toFixed(3)
      return {
        docs,
        docs_per_sec: +((docs / ms) * 1000).toFixed(0),
        ms_per_doc: +(ms / docs).toFixed(3),
        p50_ms: p(0.5),
        p99_ms: p(0.99),
      }
    }
    // cold: the first transliterate after boot, one map, one short string
    const coldWasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    const coldHost = new HostEngine([iscBundledStrategy(sources)])
    const t0 = performance.now()
    coldWasm.transliterate("iso-rus-Cyrl-Latn-9-2026", "Кириллица", "main")
    const coldWasmMs = performance.now() - t0
    const t1 = performance.now()
    coldHost.transliterate("iso-rus-Cyrl-Latn-9-2026", "Кириллица", "main")
    const coldHostMs = performance.now() - t1
    return {
      phase: name,
      rows: rows.length,
      cold_first_call_ms: { wasm: +coldWasmMs.toFixed(1), host: +coldHostMs.toFixed(1) },
      wasm: warm((r) => wasm.transliterate(r.map, r.src, "main")),
      host: warm((r) => host.transliterate(r.map, r.src, "main")),
    }
  }

  throw new Error(`unknown phase: ${name}`)
}

// ----------------------------------------------------------------------
// Driver
// ----------------------------------------------------------------------

function child(name: string, extra: string[] = []): Record<string, unknown> {
  const out = execFileSync(
    "npx",
    ["tsx", join(ROOT, "scripts", "wasm-coldstart.ts"), "--phase", name, ...extra],
    {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, NODE_OPTIONS: "--expose-gc" },
      maxBuffer: 1 << 24,
    },
  )
  return JSON.parse(out.trim().split("\n").pop()!)
}

async function workerd(): Promise<Record<string, unknown> | undefined> {
  const candidates = [
    process.env.WRANGLER,
    join(SIBLING, "api", "node_modules", ".bin", "wrangler"),
  ].filter((p): p is string => Boolean(p) && existsSync(p!))
  const wrangler = candidates[0]
  if (!wrangler) return { skipped: "no wrangler (set WRANGLER=/path/to/wrangler)" }

  // A throwaway worker in a temp dir: the package files verbatim, the wasm
  // through a CompiledWasm rule — the way a real worker ships it.
  const tmp = mkdtempSync(join(tmpdir(), "isc-wasm-coldstart-"))
  mkdirSync(join(tmp, "pkg"))
  for (const f of ["engine.js", "engine_bg.wasm"])
    copyFileSync(join(ROOT, "packages", "engine-wasm", f), join(tmp, "pkg", f))
  writeFileSync(
    join(tmp, "wrangler.jsonc"),
    JSON.stringify(
      {
        name: "isc-coldstart",
        main: "worker.mjs",
        compatibility_date: "2026-01-01",
        rules: [{ type: "CompiledWasm", globs: ["**/*.wasm"] }],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(tmp, "worker.mjs"),
    `import { initSync, Engine } from "./pkg/engine.js";
import wasm from "./pkg/engine_bg.wasm";
export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/boot") {
      const t0 = Date.now();
      const exports = initSync({ module: wasm });
      const initMs = Date.now() - t0;
      const engine = new Engine();
      const json = await request.text(); // the bundle document itself
      const t1 = Date.now();
      const report = engine.loadBundle(json);
      const loadMs = Date.now() - t1;
      globalThis.engine = engine;
      return Response.json({ initMs, loadMs, mapsLoaded: report.loaded, failed: report.failed,
        wasmMemoryBytes: exports.memory.buffer.byteLength });
    }
    if (path === "/run") {
      const { rows, loops } = await request.json();
      const t0 = Date.now();
      for (let i = 0; i < loops; i++) for (const r of rows) globalThis.engine.transliterate(r.map, r.src);
      return Response.json({ docs: rows.length * loops, ms: Date.now() - t0 });
    }
    return new Response("not found", { status: 404 });
  },
};`,
  )

  // The driver boots the module to compute the closure once; the children
  // own every memory number, so the driver's instance is irrelevant.
  const { WasmEngine } = await import("../src/engine/wasm.ts")
  const { iscBundledStrategy } = await import("../src/isc/loader.ts")
  const sources = corpusSources()
  const probe = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
  for (const code of PARITY_MAPS) probe.loadMap(code)
  const names = probe.loadedMaps()
  probe.dispose()
  const bundle = JSON.stringify({
    format: "interscript-isc-bundle",
    version: 1,
    maps: Object.fromEntries(names.map((n) => [n, sources[n]!])),
  })

  const port = 8787 + Math.floor(Math.random() * 400)
  const proc = spawn(wrangler, ["dev", "--port", String(port), "--ip", "127.0.0.1"], {
    cwd: tmp,
    stdio: ["ignore", "pipe", "pipe"],
  })
  let log = ""
  proc.stdout.on("data", (d) => (log += d))
  proc.stderr.on("data", (d) => (log += d))
  try {
    const url = `http://127.0.0.1:${port}/`
    for (let i = 0; i < 120; i++) {
      await sleep(500)
      try {
        const res = await fetch(url, { method: "HEAD" })
        if (res.status < 500) break
      } catch {
        /* not up yet */
      }
    }
    const bootRes = await fetch(`${url}boot`, { method: "POST", body: bundle })
    if (!bootRes.ok)
      throw new Error(
        `workerd /boot responded ${bootRes.status}: ${(await bootRes.text()).slice(0, 200)}\n${log.slice(-2000)}`,
      )
    const booted = await bootRes.json()
    const rows = subsetRows()
    // a fresh boot per measurement is not possible inside one isolate; the
    // steady-state numbers below are warm by construction
    const run = await (
      await fetch(`${url}run`, { method: "POST", body: JSON.stringify({ rows, loops: 5 }) })
    ).json()
    return {
      runner: "workerd (wrangler dev)",
      init_ms: booted.initMs,
      closure_load_ms: booted.loadMs,
      maps_loaded: booted.mapsLoaded,
      wasm_mem_mib: mib(booted.wasmMemoryBytes),
      warm_docs_per_sec: +((run.docs / run.ms) * 1000).toFixed(0),
      warm_ms_per_doc: +(run.ms / run.docs).toFixed(3),
    }
  } finally {
    proc.kill("SIGTERM")
    await sleep(300)
    rmSync(tmp, { recursive: true, force: true })
    if (process.env.WRANGLER_DEBUG) process.stderr.write(log)
  }
}

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms))

async function main(): Promise<void> {
  const phaseName = argv.includes("--phase") ? argv[argv.indexOf("--phase") + 1]! : undefined
  if (phaseName) {
    process.stdout.write(`${JSON.stringify(await phase(phaseName))}\n`)
    return
  }
  if (!existsSync(GOLDEN) || !existsSync(MAPS_DIRS[0]!)) {
    process.stderr.write(
      "needs the sibling checkouts (../maps, ../interscript-rs) or GOLDEN_ROOT\n",
    )
    process.exit(2)
  }

  const report: Record<string, unknown> = {
    runtime: "node " + process.version,
    measured: new Date().toISOString(),
  }
  report.init = child("init")
  report.grammar = child("grammar")
  report.closure = child("closure")
  report.host_closure = child("host-closure")
  report.bundle = child("bundle")
  report.probes = PROBES.map((map) => child("probe", ["--map", map]))
  report.curve = CURVE.map((n) => child("curve", ["--maps", String(n)]))
  report.throughput = child("throughput")
  if (flag("--workerd")) report.workerd = await workerd()

  if (flag("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return
  }
  printMarkdown(report as Report)
}

interface Report {
  runtime: string
  measured: string
  init: { init_ms: number; wasm_mem_mib: number; version: string }
  grammar: { grammar_plus_tiny_ms: number; wasm_mem_mib: number }
  closure: Record<string, number>
  host_closure: Record<string, number>
  bundle: Record<string, number>
  probes: Record<string, number>[]
  curve: Record<string, number>[]
  throughput: {
    cold_first_call_ms: { wasm: number; host: number }
    wasm: Record<string, number>
    host: Record<string, number>
  }
  workerd?: Record<string, unknown>
}

function printMarkdown(r: Report): void {
  const row = (cells: (string | number)[]): string => `| ${cells.join(" | ")} |`
  const head = (cells: string[]): string => `${row(cells)}\n|${cells.map(() => " --- ").join("|")}|`
  const out: string[] = []
  out.push(`runtime ${r.runtime}, engine wasm ${r.init.version}, measured ${r.measured}`, "")
  out.push("### Cold start (fresh process per phase, Node)", "")
  out.push(
    head([
      "phase",
      "ms",
      "wasm linear memory (MiB)",
      "RSS delta (MiB)",
      "heap delta (MiB)",
      "maps loaded",
    ]),
  )
  out.push(
    row(["module import + compile + instantiate", r.init.init_ms, r.init.wasm_mem_mib, "", "", 0]),
  )
  out.push(
    row([
      "one-time .parg grammar compile (+ tiniest map)",
      r.grammar.grammar_plus_tiny_ms,
      r.grammar.wasm_mem_mib,
      "",
      "",
      1,
    ]),
  )
  out.push(
    row([
      "10-map closure, lazy per-map load (wasm engine)",
      r.closure.closure_load_ms,
      r.closure.wasm_mem_mib!,
      r.closure.rss_delta_mib,
      r.closure.heap_delta_mib,
      r.closure.maps_loaded,
    ]),
  )
  out.push(
    row([
      `10-map closure, ONE pre-packed bundle (loadBundle, ${(r.bundle.bundle_bytes / 1024).toFixed(0)} KiB JSON)`,
      r.bundle.bundle_boot_ms!,
      r.bundle.wasm_mem_mib!,
      r.bundle.rss_delta_mib!,
      "",
      r.bundle.maps_loaded,
    ]),
  )
  out.push(
    row([
      "10-map closure, host engine (TS parser + RegExp executor)",
      r.host_closure.closure_load_ms,
      "",
      r.host_closure.rss_delta_mib,
      r.host_closure.heap_delta_mib,
      r.host_closure.maps_loaded,
    ]),
  )
  out.push(
    "",
    `Per-map first-load latency inside the closure (ms): ${JSON.stringify(r.closure.per_map_ms)}`,
    "",
  )
  out.push("### Memory per single map (fresh process each)", "")
  out.push(
    head([
      "map",
      "source (B)",
      "load (ms)",
      "maps loaded",
      "wasm linear memory (MiB)",
      "RSS delta (MiB)",
    ]),
  )
  for (const p of r.probes)
    out.push(
      row([p.map!, p.source_bytes!, p.load_ms!, p.maps_loaded!, p.wasm_mem_mib!, p.rss_delta_mib!]),
    )
  out.push("", "### Memory curve over the corpus (fresh process each)", "")
  out.push(
    head([
      "maps requested",
      "maps loaded",
      "load (ms)",
      "ms / map",
      "wasm linear memory (MiB)",
      "RSS delta (MiB)",
    ]),
  )
  for (const c of r.curve)
    out.push(
      row([c.requested!, c.loaded!, c.load_ms!, c.per_map_ms!, c.wasm_mem_mib!, c.rss_delta_mib!]),
    )
  out.push("", "### Throughput (warm, 200-row subset x 5 loops)", "")
  out.push(head(["engine", "docs/s", "ms/doc", "p50 ms", "p99 ms", "cold first call (ms)"]))
  out.push(
    row([
      "wasm",
      r.throughput.wasm.docs_per_sec!,
      r.throughput.wasm.ms_per_doc!,
      r.throughput.wasm.p50_ms!,
      r.throughput.wasm.p99_ms!,
      r.throughput.cold_first_call_ms.wasm,
    ]),
  )
  out.push(
    row([
      "host",
      r.throughput.host.docs_per_sec!,
      r.throughput.host.ms_per_doc!,
      r.throughput.host.p50_ms!,
      r.throughput.host.p99_ms!,
      r.throughput.cold_first_call_ms.host,
    ]),
  )
  if (r.workerd) {
    out.push("", "### workerd (wrangler dev, CompiledWasm import)", "")
    const w = r.workerd
    if (w.skipped) out.push(`skipped: ${w.skipped}`)
    else {
      out.push(
        head([
          "init (ms)",
          "closure loadBundle (ms)",
          "maps loaded",
          "wasm linear memory (MiB)",
          "warm docs/s",
          "warm ms/doc",
        ]),
      )
      out.push(
        row([
          w.init_ms,
          w.closure_load_ms,
          w.maps_loaded,
          w.wasm_mem_mib,
          w.warm_docs_per_sec,
          w.warm_ms_per_doc,
        ]),
      )
    }
  }
  process.stdout.write(`${out.join("\n")}\n`)
}

await main()
