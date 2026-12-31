/**
 * DecodeCursor KV-cache contract (issue #199): seed() consumes [PAD]
 * and must keep that step's presents, so a fed/teacher-forced decode
 * after seed() scores from the full prefix — not from empty pasts.
 *
 * Fixture test/fixtures/tiny-imf-kv.zip is a ~2 KB IMF v1 zip with a
 * decoder-kv.onnx whose logits are the running prefix sum of
 * (token + 1): the argmax after position i is round(sum_{j<=i} (t_j+1)).
 * PAD (id 0) contributes 1, so a seed that drops its presents shifts
 * every later score by one.
 */

import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { IMFModel, PAD_ID } from "../src/ml/imf/index.js"

const kvZip = new Uint8Array(readFileSync("test/fixtures/tiny-imf-kv.zip"))

describe("DecodeCursor over a KV decoder (issue #199)", () => {
  it("seed() stores the PAD presents: feed after seed matches full-prefix scoring", async () => {
    const model = await IMFModel.fromZipBytes(kvZip)
    try {
      const hidden = await model.encode("x", { raw: true })
      expect(hidden).not.toBeNull()

      // teacher-forced after seed(): [PAD] then two fed tokens
      const teacher = model.cursor(hidden!)
      expect(await teacher.seed()).toBe(1) // after [PAD]: 0 + 1
      const fed = await teacher.feed([5, 7])
      // after [PAD, 5] = 1 + 6; after [PAD, 5, 7] = 1 + 6 + 8
      expect(fed).toEqual([7, 15])

      // full-prefix scoring: one run over [PAD, 5, 7] from empty pasts
      const full = model.cursor(hidden!)
      const fullScores = await full.feed([PAD_ID, 5, 7])
      expect(fed).toEqual(fullScores.slice(1))
    } finally {
      await model.dispose()
    }
  }, 60_000)

  it("rewinding to the seed length keeps the PAD present", async () => {
    const model = await IMFModel.fromZipBytes(kvZip)
    try {
      const hidden = await model.encode("x", { raw: true })
      const cursor = model.cursor(hidden!)
      await cursor.seed()
      await cursor.feed([5, 7])
      cursor.rewindToLen(1)
      // re-score from [PAD]: feeding 11 gives 1 + 12 = 13
      expect(await cursor.feed([11])).toEqual([13])
      const full = model.cursor(hidden!)
      expect(await full.feed([PAD_ID, 11])).toEqual([1, 13])
    } finally {
      await model.dispose()
    }
  }, 60_000)
})
