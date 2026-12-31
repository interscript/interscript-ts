/**
 * Input-normalization conformance against the frozen urd-vocalized-2.1
 * vectors (issue #200). The reference runtime feeds raw `src` and its
 * Urdu convention strips only U+064B..U+0652 — skeleton marks
 * U+0654 ARABIC HAMZA ABOVE (heh + hamza, نقطۂ) and U+0670 dagger alef
 * stay. Strip U+0654 and row 35 diverges (`…نْقْطْہُ…` vs the expected
 * `…نْقْطْۂُ…`).
 *
 * test/fixtures/urd-vocalized-2.1-vectors.json is an unaltered copy of
 * interscript-models conformance/urd-vocalized-2.1-vectors.json
 * (sha256 bc0052c5eb33adaec0278ceb7907ba689cf6284e3a45dfea4973272d592d4947).
 */

import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { normalizeArabicInput } from "../../src/ml/imf/guards.js"

interface Vector {
  src: string
  out: string
}

const vectorsFile = JSON.parse(
  readFileSync("test/fixtures/urd-vocalized-2.1-vectors.json", "utf-8"),
) as { model: string; vectors: Vector[] }

const HAMZA_ABOVE = "\u0654"
const DAGGER_ALEF = "\u0670"

describe("normalizeArabicInput vs urd-vocalized-2.1 conformance vectors (issue #200)", () => {
  it("loads the frozen vector set", () => {
    expect(vectorsFile.model).toBe("urd-vocalized-2.1")
    expect(vectorsFile.vectors.length).toBe(600)
  })

  it("leaves every vector's raw src skeleton untouched (reference feeds src)", () => {
    const changed = vectorsFile.vectors
      .map((v, i) => ({ i, src: v.src, got: normalizeArabicInput(v.src) }))
      .filter((r) => r.got !== r.src)
    expect(changed).toEqual([])
  })

  it("preserves U+0654 ARABIC HAMZA ABOVE — row 35 round-trips to its src", () => {
    const row = vectorsFile.vectors[35]!
    expect(row.src).toContain(HAMZA_ABOVE)
    expect(row.out).toContain(HAMZA_ABOVE)
    expect(normalizeArabicInput(row.src)).toBe(row.src)
    expect(normalizeArabicInput(row.out)).toBe(row.src)
  })

  it("preserves U+0670 dagger alef alongside U+0654", () => {
    for (const i of [35, 357, 382, 428]) {
      const row = vectorsFile.vectors[i]!
      expect(row.src).toMatch(new RegExp(`[${HAMZA_ABOVE}${DAGGER_ALEF}]`))
      expect(normalizeArabicInput(row.out)).toBe(row.src)
    }
  })

  it("strips exactly the harakat U+064B..U+0652 and keeps skeleton marks", () => {
    for (let cp = 0x064b; cp <= 0x0652; cp++) {
      expect(normalizeArabicInput(`ب${String.fromCodePoint(cp)}ت`)).toBe("بت")
    }
    for (const cp of [0x0653, 0x0654, 0x0655, 0x0670, 0x06d6]) {
      const mark = String.fromCodePoint(cp)
      expect(normalizeArabicInput(`ب${mark}ت`)).toBe(`ب${mark}ت`)
    }
  })
})
