/**
 * The wasm engine adapter — the `Engine` contract over
 * `interscript/engine-wasm` (interscript-ts#167).
 *
 * These specs need no sibling checkout: they run on the in-repo ISC
 * fixtures and on inline map sources, through the public facade
 * (`configure({ engine })`) and through engine instances directly. The
 * corpus-scale host-vs-wasm parity lives in parity-*.test.ts.
 */

import { describe, it, expect, afterEach } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "path"
import {
  configure,
  reset,
  engine,
  transliterate,
  transliterateAsync,
  loadMap,
  loadMapAsync,
  detect,
  reverse,
  transliterateEach,
  wasmEngine,
  WasmEngine,
  isCompiledMap,
  MapNotFoundError,
  DependencyMissingError,
  MapLogicError,
  UnsupportedOperationError,
} from "../../src/index.ts"
import { iscBundledStrategy, iscStrategy } from "../../src/isc/loader.ts"
import { IscLoadError } from "../../src/isc/types.ts"
import { parseIsc } from "../../src/isc/parser.ts"
import { HostEngine } from "../../src/engine/host.ts"
import { bootWasmModuleSync } from "../../src/engine/module.ts"
import { corpusSources, fixtureSources, outcome, type Sources } from "./helpers.ts"

const WF1 = join(__dirname, "..", "fixtures", "wf1")
const REVERSE = join(__dirname, "..", "fixtures", "reverse")
const wf1 = fixtureSources(WF1)
const rev = fixtureSources(REVERSE)
const LANGS = "wf1-langs:rus-Cyrl:Latn:2026"
const DEP = "wf1-dep:tha-Thai:Latn:2026"
const LIB = "wf1-lib:tha-Thai:Latn:2026"
const SAME = "wf1-same:rus-Cyrl:Latn:2026"
// `iscrs bundle --compiled` of the wf1 fixtures (interscript-rs 0.4.8):
// the same four maps as the source bundle below, as precompiled documents.
const COMPILED = join(__dirname, "..", "fixtures", "wf1-compiled.json")

afterEach(() => {
  reset()
})

describe("engine selection", () => {
  it("the default runtime is the wasm engine; `engine: 'host'` selects the host executor", () => {
    reset()
    expect(engine().kind).toBe("wasm")
    configure({ strategies: [iscBundledStrategy(wf1)] })
    expect(engine().kind).toBe("wasm")
    expect(isCompiledMap(loadMap(LANGS))).toBe(false)
    configure({ strategies: [iscBundledStrategy(wf1)], engine: "host" })
    expect(engine().kind).toBe("host")
    expect(isCompiledMap(loadMap(LANGS))).toBe(true)
  })

  it("`engine: 'wasm'` runs the same strategies list on the wasm engine", () => {
    configure({ strategies: [iscBundledStrategy(wf1)], engine: "wasm" })
    expect(engine().kind).toBe("wasm")
    expect(transliterate(LANGS, "қҫж")).toBe("ķşж")
    expect(isCompiledMap(loadMap(LANGS))).toBe(false)
    expect(detect("қҫж", "ķşж", { systems: [LANGS] })).toEqual([{ mapName: LANGS, distance: 0 }])
  })

  it("a configured wasmEngine() instance is the runtime's engine", () => {
    const wasm = wasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    configure({ engine: wasm })
    expect(engine()).toBe(wasm)
    expect(transliterate(DEP, "ะทก")).toBe("othk")
  })

  it("`defaultStage` applies to the wasm engine like the host engine", () => {
    const wasm = wasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    configure({ engine: wasm, defaultStage: "nope" })
    expect(() => transliterate(LANGS, "қҫж")).toThrow(MapLogicError)
  })
})

describe("wasm engine — loading", () => {
  it("loads lazily: nothing is parsed until a map is addressed", () => {
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    expect(wasm.isBooted()).toBe(false)
    expect(wasm.loadedMaps()).toEqual([])
    wasm.loadMap(DEP)
    expect(wasm.isBooted()).toBe(true)
  })

  it("walks the dependency closure: a dependent map brings its library", () => {
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    expect(wasm.loadedMaps()).toEqual([])
    const info = wasm.loadMap(DEP)
    expect(wasm.loadedMaps()).toEqual([DEP, LIB])
    expect(info.systemCode).toBe(DEP)
    expect(info.stages).toEqual(["main"])
    // the engine reports import names (the `as lib` alias), not targets
    expect(info.dependencies).toEqual(["lib"])
    expect(info.tests).toBe(1)
    expect(wasm.transliterate(DEP, "ะทก", "main")).toBe("othk")
  })

  it("reports the map descriptor (stages, rulesets, languages, tests)", async () => {
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    const langs = wasm.loadMap(LANGS)
    expect(langs.stages).toEqual(["main"])
    expect(langs.rulesets).toEqual([])
    expect(langs.dependencies).toEqual([])
    expect(langs.languages).toEqual(["kur", "chv"])
    expect(langs.tests).toBe(1)
    const same = await wasm.loadMapAsync("wf1-same:rus-Cyrl:Latn:2026")
    expect(same.rulesets).toEqual(["base", "composite"])
    expect(same.languages).toBeUndefined()
  })

  it("a missing map is MapNotFoundError on both engines", () => {
    const host = new HostEngine([iscBundledStrategy(wf1)])
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    expect(outcome(() => host.loadMap("nope:xxx:Xxxx:1"))).toEqual({
      ok: false,
      error: "MapNotFoundError",
    })
    expect(outcome(() => wasm.loadMap("nope:xxx:Xxxx:1"))).toEqual({
      ok: false,
      error: "MapNotFoundError",
    })
    expect(() => wasm.loadMap("nope:xxx:Xxxx:1")).toThrow(MapNotFoundError)
  })

  it("a missing dependency is DependencyMissingError naming it on both engines", () => {
    const withoutLib: Sources = { ...wf1 }
    delete withoutLib[LIB]!
    const host = new HostEngine([iscBundledStrategy(withoutLib)])
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(withoutLib)] })
    const h = outcome(() => host.transliterate(DEP, "ะทก", "main"))
    const w = outcome(() => wasm.transliterate(DEP, "ะทก", "main"))
    expect(h.ok).toBe(false)
    expect(w).toEqual({ ok: false, error: "DependencyMissingError" })
    expect(() => wasm.transliterate(DEP, "ะทก", "main")).toThrow(DependencyMissingError)
    expect(() => wasm.loadMap(DEP)).toThrow(/wf1-lib:tha-Thai:Latn:2026/)
  })

  it("a map that does not build is IscLoadError carrying the engine's message", () => {
    const broken: Sources = {
      ...wf1,
      ["rev:broken" as string]: 'system "rev:broken" {\nstage main { bogus }\n}',
    }
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(broken)] })
    let caught: unknown
    try {
      wasm.loadMap("rev:broken")
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(IscLoadError)
    expect((caught as Error).message).toContain("parse failed")
  })

  it("ML funcall maps load in wasm but refuse at run as UnsupportedOperationError", async () => {
    const ml: Sources = {
      ...wf1,
      ["rev:ml" as string]: 'system "rev:ml" {\nstage main {\nrababa config: "200"\n}\n}',
      ["rev:ml-bare" as string]: 'system "rev:ml-bare" {\nstage main {\nrababa\n}\n}',
    }
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(ml)] })
    const w = outcome(() => wasm.transliterate("rev:ml", "محمد", "main"))
    expect(w.ok).toBe(false)
    expect(() => wasm.transliterate("rev:ml", "محمد", "main")).toThrow(UnsupportedOperationError)
    expect(() => wasm.transliterate("rev:ml", "محمد", "main")).toThrow(
      /unsupported: funcall "rababa" needs ONNX Runtime/,
    )
    // R12.2 on the sync wasm surface: a bare rababa is a MapLogicError
    // (rs raises it before the ml-feature gate), never an unsupported error
    expect(() => wasm.transliterate("rev:ml-bare", "محمد", "main")).toThrow(MapLogicError)
    expect(() => wasm.transliterate("rev:ml-bare", "محمد", "main")).toThrow(
      /rababa requires config:/,
    )
    // the runtime-level async path does not treat that MapLogicError as an
    // ML-funcall-unsupported fallback: it propagates as-is
    configure({ strategies: [iscBundledStrategy(ml)], engine: "wasm" })
    await expect(transliterateAsync("rev:ml-bare", "محمد")).rejects.toThrow(MapLogicError)
    // the host loads it and refuses on the sync path (use transliterateAsync)
    const host = new HostEngine([iscBundledStrategy(ml)])
    expect(host.loadMap("rev:ml").systemCode).toBe("rev:ml")
    expect(outcome(() => host.transliterate("rev:ml", "محمد", "main")).ok).toBe(false)
  })

  it("pre-packed bundles load at boot, before any strategy is consulted", () => {
    const bundle = JSON.stringify({
      format: "interscript-isc-bundle",
      version: 1,
      maps: { [LANGS]: wf1[LANGS]!, [DEP]: wf1[DEP]!, [LIB]: wf1[LIB]! },
    })
    const wasm = new WasmEngine({ bundles: [bundle] })
    expect(wasm.loadedMaps()).toEqual([])
    expect(wasm.transliterate(DEP, "ะทก", "main")).toBe("othk")
    expect(wasm.loadedMaps()).toEqual([DEP, LANGS, LIB])
    // no strategies: anything outside the bundle is a miss
    expect(() => wasm.transliterate("wf1-same:rus-Cyrl:Latn:2026", "абвгде", "main")).toThrow(
      MapNotFoundError,
    )
  })

  it("a bundle map that fails to build surfaces as a typed error at boot", () => {
    const bundle = JSON.stringify({
      format: "interscript-isc-bundle",
      version: 1,
      maps: { ["rev:broken" as string]: "system x {" },
    })
    const wasm = new WasmEngine({ bundles: [bundle] })
    expect(() => wasm.transliterate("rev:broken", "x", "main")).toThrow(IscLoadError)
  })

  it("precompiled bundles load at boot, before any strategy is consulted", () => {
    const compiled = readFileSync(COMPILED, "utf8")
    const wasm = new WasmEngine({ compiledBundles: [compiled] })
    expect(wasm.loadedMaps()).toEqual([])
    expect(wasm.transliterate(DEP, "ะทก", "main")).toBe("othk")
    expect(wasm.loadedMaps()).toEqual([DEP, LANGS, LIB, SAME])
    // no strategies: anything outside the compiled bundle is a miss
    expect(() => wasm.transliterate("rev:capture", "abcd", "main")).toThrow(MapNotFoundError)
  })

  it("preloadCompiled loads a compiled bundle into the engine", () => {
    const wasm = new WasmEngine()
    wasm.preloadCompiled(readFileSync(COMPILED, "utf8"))
    expect(wasm.loadedMaps()).toEqual([DEP, LANGS, LIB, SAME])
    expect(wasm.transliterate(LANGS, "қҫж", "main")).toBe("ķşж")
    expect(wasm.transliterate(DEP, "ะทก", "main")).toBe("othk")
  })

  it("a malformed compiled bundle throws its typed error", () => {
    const wasm = new WasmEngine()
    expect(() => wasm.preloadCompiled("not json")).toThrow(MapLogicError)
    expect(() =>
      wasm.preloadCompiled(
        JSON.stringify({ format: "interscript-isc-compiled-bundle", version: 2, maps: {} }),
      ),
    ).toThrow(MapLogicError)
  })
})

describe("wasm engine — execution parity with the host engine", () => {
  const host = new HostEngine([iscBundledStrategy({ ...wf1, ...rev })])
  const wasm = new WasmEngine({ strategies: [iscBundledStrategy({ ...wf1, ...rev })] })

  it("every fixture's embedded tests run byte-identically on both engines", () => {
    const sources: Sources = { ...wf1, ...rev }
    let checked = 0
    for (const src of new Set(Object.values(sources))) {
      const code = parseIsc(src, "fixture.isc").systemCode
      for (const t of parseIsc(src, code).tests) {
        const h = host.transliterate(code, t.input, "main")
        const w = wasm.transliterate(code, t.input, "main")
        expect(w, `${code}: ${t.input}`).toBe(h)
        expect(h, `${code}: ${t.input}`).toBe(t.expected)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(0)
    // direct expectations (from test/isc/wf1-e2e.test.ts), both engines
    for (const [code, input, expected] of [
      [DEP, "ะทก", "othk"],
      [DEP, "ะ", "o"],
      ["wf1-same:rus-Cyrl:Latn:2026", "абвгде", "abvgde"],
      [LANGS, "қҫж", "ķşж"],
      ["rev:dep-main", "men", host.transliterate("rev:dep-main", "men", "main")],
      ["rev:capture", "abcd", "Xbc"],
      ["rev:capture", "Xbc", "Xbc"],
    ] as const) {
      expect(wasm.transliterate(code, input, "main")).toBe(expected)
      expect(host.transliterate(code, input, "main")).toBe(expected)
    }
  })

  it("language selection (ISC-WF-1 W3) matches on every branch", () => {
    for (const language of [undefined, "kur", "chv", "xyz"]) {
      expect(wasm.transliterate(LANGS, "қҫж", "main", language)).toBe(
        host.transliterate(LANGS, "қҫж", "main", language),
      )
    }
    expect(wasm.transliterate(LANGS, "қҫж", "main", "kur")).toBe("k̦şž")
    expect(wasm.transliterate(LANGS, "қҫж", "main", "chv")).toBe("ķșж")
  })

  it("a missing stage raises the same MapLogicError message", () => {
    const h = outcome(() => host.transliterate(LANGS, "қ", "nope"))
    const w = outcome(() => wasm.transliterate(LANGS, "қ", "nope"))
    expect(h.ok).toBe(false)
    expect(w.ok).toBe(false)
    expect(() => wasm.transliterate(LANGS, "қ", "nope")).toThrow(MapLogicError)
    expect(() => wasm.transliterate(LANGS, "қ", "nope")).toThrow(
      'stage "nope" not found in wf1-langs:rus-Cyrl:Latn:2026',
    )
  })

  it("runs across a dependency (run map.base.stage.main) like the host", () => {
    const h = host.transliterate("rev:dep-main", "men", "main")
    expect(wasm.transliterate("rev:dep-main", "men", "main")).toBe(h)
  })

  it("async API matches the sync result", async () => {
    expect(await wasm.transliterateAsync(DEP, "ะทก", "main")).toBe("othk")
    configure({ engine: wasm })
    expect(await transliterateAsync(LANGS, "қҫж")).toBe("ķşж")
    expect((await loadMapAsync(LANGS)).systemCode).toBe(LANGS)
  })

  it("detect ranks identically to the host engine", async () => {
    const systems = [LANGS, DEP, "wf1-same:rus-Cyrl:Latn:2026", "rev:dep-main", "nope:xxx:Xxxx:1"]
    const h = host.detect("қҫж", "k̦şž", { systems })
    const w = wasm.detect("қҫж", "k̦şž", { systems })
    expect(w.map((r) => r.mapName)).toEqual(h.map((r) => r.mapName))
    expect(w.map((r) => r.distance)).toEqual(h.map((r) => r.distance))
    // the missing candidate is skipped by both, exactly as the host detector does
    expect(w.map((r) => r.mapName)).not.toContain("nope:xxx:Xxxx:1")
    const wa = await wasm.detectAsync("қҫж", "k̦şž", { systems })
    expect(wa.map((r) => r.mapName)).toEqual(w.map((r) => r.mapName))
  })
})

describe("wasm engine — async source strategies", () => {
  it("sync calls miss with the async hint; async calls resolve", async () => {
    const strategy = iscStrategy({ baseUrl: "/maps", bundled: wf1 })
    const wasm = new WasmEngine({ strategies: [strategy] })
    let caught: unknown
    try {
      wasm.transliterate(LANGS, "қҫж", "main")
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(MapNotFoundError)
    expect((caught as Error).message).toContain("async loaders configured")
    // the host engine behaves the same way on its sync path
    const host = new HostEngine([strategy])
    expect(outcome(() => host.transliterate(LANGS, "қҫж", "main")).error).toBe("MapNotFoundError")
    configure({ strategies: [strategy], engine: "wasm" })
    expect(await transliterateAsync(LANGS, "қҫж")).toBe("ķşж")
    expect(engine().kind).toBe("wasm")
  })
})

describe("wasm engine — reverse, each and reverse-name resolution", () => {
  it("reverse mode: the wasm engine reverses like the host; the runtime uses it", () => {
    const sources: Sources = { ...wf1, ...rev }
    const host = new HostEngine([iscBundledStrategy(sources)])
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    expect(host.reverse("rev:dep-main", "pem", "main")).toBe("mem")
    expect(wasm.reverse("rev:dep-main", "pem", "main")).toBe("mem")
    // Every reverse fixture agrees byte-for-byte with the host executor.
    for (const [code, input] of [
      ["rev:parallel", "fats"],
      ["rev:sequence", "Q"],
      ["rev:case", "abc"],
      ["rev:boundary", "r y"],
      ["rev:capture", "Xbc"],
      ["rev:funcall", "a-b-c"],
      ["rev:dep-main", "men"],
      ["rev:dep-main", "pem"],
    ] as const) {
      expect(wasm.reverse(code, input, "main"), `${code}: ${input}`).toBe(
        host.reverse(code, input, "main"),
      )
    }
    configure({ strategies: [iscBundledStrategy(sources)] })
    expect(engine().kind).toBe("wasm")
    expect(reverse("rev:dep-main", "pem")).toBe("mem")
    configure({ strategies: [iscBundledStrategy(sources)], engine: wasm })
    expect(reverse("rev:dep-main", "pem")).toBe("mem")
    // the forward direction is unaffected
    expect(transliterate("rev:dep-main", "pem")).toBe(
      host.transliterate("rev:dep-main", "pem", "main"),
    )
  })

  it("reverse matches the host byte-for-byte on real corpus maps", () => {
    const corpus = corpusSources()
    if (!corpus) return
    const host = new HostEngine([iscBundledStrategy(corpus)])
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(corpus)] })
    // reverse.test.ts ground truth (ruby origin/main)
    expect(wasm.reverse("alalc-bul-Cyrl-Latn-1997", "Kirillicata", "main")).toBe("Кириллиcата")
    expect(host.reverse("alalc-bul-Cyrl-Latn-1997", "Kirillicata", "main")).toBe("Кириллиcата")
    // the rs reverse golden capture (isc-reverse.jsonl) rows
    for (const [code, input, expected] of [
      ["alalc-bul-Cyrl-Latn-1997", "zapad", "запад"],
      ["iso-rus-Cyrl-Latn-9-2026", "a", "а"],
      ["alalc-ara-Arab-Latn-1997", "dalw", "دأَلوأ"],
      ["un-mar-Deva-Latn-2016", "kă", "क̆"],
    ] as const) {
      expect(wasm.reverse(code, input, "main"), `${code}: ${input}`).toBe(expected)
      expect(host.reverse(code, input, "main"), `${code}: ${input}`).toBe(expected)
    }
  }, 120_000)

  it("transliterateEach enumerates to-side any() alternatives in Ruby order", () => {
    // The interscript-ruby spec shape (three sequential rules, four
    // alternatives each): 64 results, the first choice varying slowest.
    const sources: Sources = {
      "t-each-seq":
        'system "t-each-seq" {\nstage main {\n  sub "X" any(["a", "b", "c", "d"])\n  sub "Y" any(["d", "e", "f", "g"])\n  sub "Z" any(["g", "h", "i", "j"])\n}\n}\n',
      "t-each-twice": 'system "t-each-twice" {\nstage main {\n  sub "X" any(["a", "b"])\n}\n}\n',
      "t-each-par":
        'system "t-each-par" {\nstage main {\n  parallel {\n    sub "X" any(["a", "b"])\n    sub "Y" any(["c", "d"])\n  }\n}\n}\n',
      "t-each-none": 'system "t-each-none" {\nstage main {\n  sub "X" "a"\n  sub "Y" "b"\n}\n}\n',
    }
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    const all = wasm.transliterateEach("t-each-seq", "XYZ", "main")
    expect(all).toHaveLength(64)
    expect(all.slice(0, 5)).toEqual(["adg", "adh", "adi", "adj", "aeg"])
    expect(all[63]).toBe("dgj")
    expect(new Set(all).size).toBe(64)
    // the first alternative (index 0) is the plain transliteration
    expect(all[0]).toBe(wasm.transliterate("t-each-seq", "XYZ", "main"))
    // a rule matching twice in a pass keeps one choice
    expect(wasm.transliterateEach("t-each-twice", "XX", "main")).toEqual(["aa", "bb"])
    expect(wasm.transliterateEach("t-each-twice", "X-X", "main")).toEqual(["a-a", "b-b"])
    // a parallel group's alternatives join the product (matched or not)
    expect(wasm.transliterateEach("t-each-par", "XY", "main")).toEqual(["ac", "ad", "bc", "bd"])
    expect(wasm.transliterateEach("t-each-par", "X", "main")).toEqual(["a", "a", "b", "b"])
    expect(wasm.transliterateEach("t-each-none", "XY", "main")).toEqual(["ab"])
    // the public runtime API, default engine (wasm)
    configure({ strategies: [iscBundledStrategy(sources)] })
    expect(transliterateEach("t-each-seq", "XYZ")[0]).toBe("adg")
    // stage defaults to the runtime's defaultStage
    configure({ strategies: [iscBundledStrategy(sources)], defaultStage: "nope" })
    expect(() => transliterateEach("t-each-seq", "XYZ")).toThrow(MapLogicError)
  })

  it("transliterateEach enumerates a real corpus map's to-side any() alternatives", () => {
    const corpus = corpusSources()
    if (!corpus) return
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(corpus)] })
    // var-mon: `sub { from "ᠴ"; to any("çc") }` and `to any("ƶz")` sit in
    // one parallel block — both rules' alternatives join the product.
    expect(wasm.transliterate("var-mon-Mong-Latn-1930", "ᠴ", "main")).toBe("ç")
    expect(wasm.transliterateEach("var-mon-Mong-Latn-1930", "ᠴ", "main")).toEqual([
      "ç",
      "ç",
      "c",
      "c",
    ])
    // odni-ara: a sequential rule `from "\u0621"; to any(["’", ""])`
    expect(wasm.transliterate("odni-ara-Arab-Latn-2015", "\u0621", "main")).toBe("’")
    expect(wasm.transliterateEach("odni-ara-Arab-Latn-2015", "\u0621", "main")).toEqual(["’", ""])
  })

  it("transliterateEach serves the reverse-name load fallback (rs engine parity)", () => {
    const sources: Sources = {
      "rev-each-Cyrl-Latn-1":
        'system "rev-each-Cyrl-Latn-1" {\nstage main { sub "X" any(["a", "b"]) }\n}\n',
    }
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    expect(wasm.transliterateEach("rev-each-Cyrl-Latn-1", "X", "main")).toEqual(["a", "b"])
    // Reversed, the to-side any() is gone: the enumeration is one result.
    expect(wasm.transliterateEach("rev-each-Latn-Cyrl-1", "a", "main")).toEqual(["X"])
    expect(wasm.loadedMaps()).toEqual(["rev-each-Cyrl-Latn-1", "rev-each-Latn-Cyrl-1"])
  })

  it("transliterateEach is wasm-only: the host executor refuses", () => {
    const host = new HostEngine([iscBundledStrategy(wf1)])
    expect(() => host.transliterateEach(DEP, "ะทก", "main")).toThrow(UnsupportedOperationError)
    configure({ strategies: [iscBundledStrategy(wf1)], engine: "host" })
    expect(() => transliterateEach(DEP, "ะทก")).toThrow(UnsupportedOperationError)
  })

  it("the reverse-name load fallback resolves like the host", async () => {
    // ruby DSL.parse: x-Latn-Cyrl-y resolves to the reverse of x-Cyrl-Latn-y
    const sources: Sources = {
      "rev-x-Cyrl-Latn-1": 'system "rev-x-Cyrl-Latn-1" {\nstage main { sub "а" "a" }\n}\n',
    }
    const host = new HostEngine([iscBundledStrategy(sources)])
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    expect(host.loadMap("rev-x-Latn-Cyrl-1").systemCode).toBe("rev-x-Latn-Cyrl-1")
    expect(wasm.loadMap("rev-x-Latn-Cyrl-1").systemCode).toBe("rev-x-Latn-Cyrl-1")
    expect(wasm.loadedMaps()).toEqual(["rev-x-Cyrl-Latn-1", "rev-x-Latn-Cyrl-1"])
    // The forward closure loads; the core runs the requested code reversed
    // (its resolve() fallback) while the forward code stays forward.
    expect(wasm.transliterate("rev-x-Cyrl-Latn-1", "а", "main")).toBe("a")
    expect(wasm.transliterate("rev-x-Latn-Cyrl-1", "a", "main")).toBe("а")
    expect(wasm.transliterate("rev-x-Latn-Cyrl-1", "а", "main")).toBe("а")
    // The runtime-level API sees the same fallback without an explicit load.
    configure({ strategies: [iscBundledStrategy(sources)], engine: "wasm" })
    expect(transliterate("rev-x-Latn-Cyrl-1", "a")).toBe("а")
    // Reverse fixture maps resolve through the -reverse suffix spelling.
    const wasmRev = new WasmEngine({ strategies: [iscBundledStrategy({ ...wf1, ...rev })] })
    expect(wasmRev.transliterate("rev:parallel-reverse", "fats", "main")).toBe("phaths")
    // The async path applies the same fallback.
    const asyncEngine = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    expect((await asyncEngine.loadMapAsync("rev-x-Latn-Cyrl-1")).systemCode).toBe(
      "rev-x-Latn-Cyrl-1",
    )
    expect(await asyncEngine.transliterateAsync("rev-x-Latn-Cyrl-1", "a", "main")).toBe("а")
    // Missing under both spellings: MapNotFoundError naming the request.
    expect(() => wasm.loadMap("rev-y-Latn-Cyrl-9")).toThrow(MapNotFoundError)
  })

  it("a real map is not shadowed by an already-loaded reverse-name sibling", async () => {
    // Two real maps, a reverse-name pair (the masm-mon Cyrl→Latn / Latn→Cyrl
    // shape): loading the forward one first must not make the other resolve
    // to the forward document reversed.
    const sources: Sources = {
      "rev-pair-Cyrl-Latn-1": 'system "rev-pair-Cyrl-Latn-1" {\nstage main { sub "б" "b" }\n}\n',
      "rev-pair-Latn-Cyrl-1": 'system "rev-pair-Latn-Cyrl-1" {\nstage main { sub "b" "β" }\n}\n',
    }
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    expect(wasm.transliterate("rev-pair-Cyrl-Latn-1", "б", "main")).toBe("b")
    // Own document (b -> β), not the forward document reversed (b -> б).
    expect(wasm.transliterate("rev-pair-Latn-Cyrl-1", "b", "main")).toBe("β")
    expect(wasm.loadMap("rev-pair-Latn-Cyrl-1").systemCode).toBe("rev-pair-Latn-Cyrl-1")

    const wasm2 = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    expect(wasm2.transliterate("rev-pair-Latn-Cyrl-1", "b", "main")).toBe("β")
    expect(wasm2.transliterate("rev-pair-Cyrl-Latn-1", "б", "main")).toBe("b")

    // Async path: same precedence.
    const wasm3 = new WasmEngine({ strategies: [iscBundledStrategy(sources)] })
    await wasm3.loadMapAsync("rev-pair-Cyrl-Latn-1")
    expect(await wasm3.transliterateAsync("rev-pair-Latn-Cyrl-1", "b", "main")).toBe("β")
  })
})

describe("wasm engine — lifecycle", () => {
  it("engines are isolated: each holds its own map set over the one module", () => {
    const a = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    const b = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    a.loadMap(LANGS)
    expect(a.loadedMaps()).toEqual([LANGS])
    expect(b.loadedMaps()).toEqual([])
    expect(b.transliterate(DEP, "ะทก", "main")).toBe("othk")
    expect(a.loadedMaps()).toEqual([LANGS])
    expect(b.loadedMaps()).toEqual([DEP, LIB])
    // one wasm instance per process: both report the same arena
    expect(a.memoryBytes()).toBe(b.memoryBytes())
  })

  it("dispose releases the engine; a disposed engine refuses further use", () => {
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(wf1)] })
    wasm.loadMap(LANGS)
    expect(wasm.loadedMaps()).toEqual([LANGS])
    wasm.dispose()
    expect(wasm.loadedMaps()).toEqual([])
    expect(() => wasm.transliterate(LANGS, "қ", "main")).toThrow(/disposed/)
    // idempotent
    wasm.dispose()
  })

  it("linear memory never shrinks across loads", () => {
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy({ ...wf1, ...rev })] })
    wasm.loadMap(LANGS)
    const afterFirst = wasm.memoryBytes()!
    expect(afterFirst).toBeGreaterThan(0)
    for (const code of Object.keys(rev)) wasm.loadMap(code)
    expect(wasm.memoryBytes()!).toBeGreaterThanOrEqual(afterFirst)
    wasm.dispose()
    // the arena belongs to the module, not the engine — still reserved
    expect(wasm.memoryBytes()!).toBeGreaterThanOrEqual(afterFirst)
  })

  it("a consumer-initialised module can be handed in", () => {
    const mod = bootWasmModuleSync()
    const wasm = new WasmEngine({ module: mod, strategies: [iscBundledStrategy(wf1)] })
    expect(wasm.version()).toBe(mod.version())
    expect(wasm.version()).toMatch(/^\d+\.\d+\.\d+/)
    expect(wasm.transliterate(DEP, "ะทก", "main")).toBe("othk")
  })

  it("the corpus ML map loads; running it in wasm refuses (skipped without the sibling)", () => {
    const corpus = corpusSources()
    if (!corpus) return
    const wasm = new WasmEngine({ strategies: [iscBundledStrategy(corpus)] })
    // Since engine 0.4.5 the rababa funcall is a recognised funcall: the
    // map loads, and the wasm build (no ml feature) refuses at run.
    wasm.loadMap("var-ara-Arab-Arab-rababa")
    expect(wasm.loadedMaps()).toContain("var-ara-Arab-Arab-rababa")
    expect(() => wasm.transliterate("var-ara-Arab-Arab-rababa", "قطر", "main")).toThrow(
      UnsupportedOperationError,
    )
    // a known-good map from the corpus still loads
    expect(wasm.transliterate("iso-rus-Cyrl-Latn-9-2026", "Кириллица", "main")).toBe("Kirillica")
    expect(
      wasm.detect("Кириллица", "Kirillica", { systems: ["iso-rus-Cyrl-Latn-9-2026"] })[0]?.distance,
    ).toBe(0)
  })
})
