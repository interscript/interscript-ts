/**
 * Specs for the Rababa ML module — haraqat constants, encoder, cleaner,
 * reconciler. Full inference is tested separately against the model file.
 */

import { describe, it, expect } from "vitest"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ALL_POSSIBLE_HARAQAT,
  BASIC_HARAQAT,
  HARAQAT,
  INPUT_VOCAB,
  INPUT_SYMBOL_TO_ID,
  ID_TO_HARAAQAT,
} from "../../src/ml/models/rababa/haraqat.js"
import { ArabicEncoder } from "../../src/ml/models/rababa/encoder.js"
import { cleanArabic, cleanBasic } from "../../src/ml/models/rababa/cleaner.js"
import { reconcileStrings } from "../../src/ml/models/rababa/reconciler.js"
import { rababa, rababaReverse } from "../../src/stdlib/ml.js"
import { HostEngine } from "../../src/engine/host.js"
import { iscBundledStrategy } from "../../src/isc/loader.js"
import { MapLogicError } from "../../src/errors.js"

describe("Rababa haraqat constants", () => {
  it("has 8 basic haraqat", () => {
    expect(HARAQAT.length).toBe(8)
  })

  it("has 15 output classes (including no-diacritic + shaddah combos)", () => {
    expect(Object.keys(ALL_POSSIBLE_HARAQAT).length).toBe(15)
  })

  it("ID_TO_HARAAQAT is pad + ALL_POSSIBLE_HARAQAT keys + unused slot", () => {
    const keys = Object.keys(ALL_POSSIBLE_HARAQAT)
    expect(ID_TO_HARAAQAT).toEqual(["P", ...keys, ""])
    expect(ID_TO_HARAAQAT.length).toBe(17)
  })

  it("INPUT_VOCAB starts with pad symbol 'P'", () => {
    expect(INPUT_VOCAB[0]).toBe("P")
    expect(INPUT_VOCAB.length).toBeGreaterThan(40)
  })

  it("every input vocab char has a unique ID", () => {
    const ids = Object.values(INPUT_SYMBOL_TO_ID)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("BASIC_HARAQAT is a subset of ALL_POSSIBLE_HARAQAT keys", () => {
    for (const k of Object.keys(BASIC_HARAQAT)) {
      expect(ALL_POSSIBLE_HARAQAT).toHaveProperty(k)
    }
  })
})

describe("Rababa cleaner", () => {
  it("collapses multiple spaces", () => {
    expect(cleanBasic("a   b  c")).toBe("a b c")
  })

  it("strips leading/trailing whitespace", () => {
    expect(cleanBasic("  hello  ")).toBe("hello")
  })

  it("Arabic cleaner keeps only valid Arabic + haraqat", () => {
    const out = cleanArabic("قطر hello 123")
    expect(out).not.toContain("h")
    expect(out).not.toContain("1")
    expect(out).toContain("ق")
    expect(out).toContain("ط")
    expect(out).toContain("ر")
  })

  it("Arabic cleaner preserves space between valid chars", () => {
    const out = cleanArabic("قطر قطر")
    expect(out).toContain(" ")
  })
})

describe("Rababa encoder", () => {
  it("converts each Arabic char to a unique ID", () => {
    const encoder = new ArabicEncoder()
    const seq = encoder.inputToSequence("بض")
    expect(seq.length).toBe(2)
    expect(seq[0]).not.toBe(seq[1])
  })

  it("skips characters not in the vocab", () => {
    const encoder = new ArabicEncoder()
    const seq = encoder.inputToSequence("بxض")
    expect(seq.length).toBe(2) // x is not in the vocab
  })

  it("pad symbol has ID 0", () => {
    expect(INPUT_SYMBOL_TO_ID["P"]).toBe(0)
  })

  it("reverses input when reverseInput is true", () => {
    const encoder = new ArabicEncoder({ reverseInput: true })
    const seq = encoder.inputToSequence("بض")
    const seqNormal = new ArabicEncoder().inputToSequence("بض")
    expect(seq).toEqual([...seqNormal].reverse())
  })
})

describe("Rababa reconciler", () => {
  it("preserves non-Arabic chars at their positions", () => {
    const original = "# قطر 34"
    const diacritized = "قِطْرَ"
    const out = reconcileStrings(original, diacritized)
    expect(out).toContain("#")
    expect(out).toContain("34")
    expect(out).toContain("قِطْرَ")
  })

  it("handles identical strings (no-op)", () => {
    const original = "abc"
    const diacritized = "abc"
    expect(reconcileStrings(original, diacritized)).toBe("abc")
  })

  it("handles empty diacritized", () => {
    expect(reconcileStrings("abc", "")).toBe("abc")
  })

  it("handles empty original", () => {
    expect(reconcileStrings("", "abc")).toBe("abc")
  })
})

describe("rababaReverse", () => {
  it("strips all haraqat", () => {
    expect(rababaReverse("قِطْرَ")).toBe("قطر")
  })

  it("strips shaddah + haraqat combos", () => {
    expect(rababaReverse("مَّرَّ")).toBe("مر")
  })

  it("leaves non-haraqat text unchanged", () => {
    expect(rababaReverse("hello")).toBe("hello")
    expect(rababaReverse("قطر")).toBe("قطر")
  })
})

describe("rababa config: IMF model id (models.yaml registry)", () => {
  const planeZip = new Uint8Array(readFileSync("test/fixtures/tiny-plane.zip"))
  const imfZip = new Uint8Array(readFileSync("test/fixtures/tiny-imf-decode.zip"))
  // "كتب" -> "كُتُبُ" (the plane fixture cycles classes deterministically)
  const INPUT = "\u0643\u062A\u0628"
  const OUTPUT = "\u0643\u064F\u062A\u064F\u0628\u064F"

  function localIndex(entries: ReadonlyArray<readonly [string, Uint8Array]>): {
    dir: string
    index: string
    cache: string
  } {
    const dir = mkdtempSync(join(tmpdir(), "rababa-model-id-"))
    const models: string[] = []
    for (const [id, bytes] of entries) {
      const filename = `${id}.zip`
      const file = join(dir, filename)
      writeFileSync(file, bytes)
      const sha = createHash("sha256").update(bytes).digest("hex")
      models.push(
        `  ${id}:\n    filename: ${filename}\n    url: file://${file}\n    sha256: ${sha}\n`,
      )
    }
    const index = join(dir, "models.yaml")
    writeFileSync(index, `version: 1\nmodels:\n${models.join("")}`)
    return { dir, index, cache: join(dir, "cache") }
  }

  async function withIndex<T>(
    entries: ReadonlyArray<readonly [string, Uint8Array]>,
    run: () => Promise<T>,
  ): Promise<T> {
    const { dir, index, cache } = localIndex(entries)
    const savedIndex = process.env["INTERSCRIPT_ML_INDEX"]
    const savedCache = process.env["INTERSCRIPT_ML_CACHE"]
    process.env["INTERSCRIPT_ML_INDEX"] = index
    process.env["INTERSCRIPT_ML_CACHE"] = cache
    try {
      return await run()
    } finally {
      if (savedIndex === undefined) delete process.env["INTERSCRIPT_ML_INDEX"]
      else process.env["INTERSCRIPT_ML_INDEX"] = savedIndex
      if (savedCache === undefined) delete process.env["INTERSCRIPT_ML_CACHE"]
      else process.env["INTERSCRIPT_ML_CACHE"] = savedCache
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it("runs a plane artifact named by a model id through the plane runtime", async () => {
    await withIndex([["tiny-plane-1.0", planeZip]], async () => {
      expect(await rababa(INPUT, { config: "tiny-plane-1.0" })).toBe(OUTPUT)
      // second call reuses the cached runner
      expect(await rababa(INPUT, { config: "tiny-plane-1.0" })).toBe(OUTPUT)
    })
  })

  it("runs an IMF v1 artifact named by a model id through the IMF runtime", async () => {
    await withIndex([["tiny-imf-decode-1.0", imfZip]], async () => {
      // the fixture's greedy loop emits the byte 'A' then EOS
      expect(await rababa(INPUT, { config: "tiny-imf-decode-1.0" })).toBe("A")
    })
  })

  it("rejects unknown shaped ids through the registry", async () => {
    await withIndex([["tiny-plane-1.0", planeZip]], async () => {
      await expect(rababa(INPUT, { config: "ara-vocalized-nope" })).rejects.toThrow(
        /unknown model id/,
      )
    })
  })

  it("keeps the legacy error for unshaped keys and never fetches a URL key", async () => {
    await withIndex([], async () => {
      await expect(rababa(INPUT, { config: "999" })).rejects.toThrow(
        /No rababa config registered under '999'/,
      )
      await expect(rababa(INPUT, { config: "https://example.invalid/model.onnx" })).rejects.toThrow(
        /No rababa config registered under/,
      )
    })
  })

  it("runs a map's rababa funcall with a model-id config through the host engine", async () => {
    const sources = {
      "rev:rababa-imf":
        'system "rev:rababa-imf" {\nstage main {\n  rababa config: "tiny-plane-1.0"\n}\n}',
    }
    await withIndex([["tiny-plane-1.0", planeZip]], async () => {
      const host = new HostEngine([iscBundledStrategy(sources)])
      expect(await host.transliterateAsync("rev:rababa-imf", INPUT, "main")).toBe(OUTPUT)
    })
  })
})

describe("rababa config: bare rababa (IS-1 v2 R12.2)", () => {
  const INPUT = "\u0643\u062A\u0628"

  it("rejects a bare rababa call with MapLogicError, never a default config", async () => {
    await expect(rababa(INPUT)).rejects.toThrow(MapLogicError)
    await expect(rababa(INPUT)).rejects.toThrow(/rababa requires config:/)
    await expect(rababa(INPUT, {})).rejects.toThrow(MapLogicError)
  })

  it("a map with a bare rababa rejects on transliterateAsync with MapLogicError", async () => {
    const sources = {
      "rev:rababa-bare": 'system "rev:rababa-bare" {\nstage main {\n  rababa\n}\n}',
    }
    const host = new HostEngine([iscBundledStrategy(sources)])
    await expect(host.transliterateAsync("rev:rababa-bare", INPUT, "main")).rejects.toThrow(
      MapLogicError,
    )
    await expect(host.transliterateAsync("rev:rababa-bare", INPUT, "main")).rejects.toThrow(
      /rababa requires config:/,
    )
  })
})
