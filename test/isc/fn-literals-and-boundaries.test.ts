/**
 * IS-1 v2 §10 R10.1 and §7 R7.2/R7.3 — fn literals in `to`, and the
 * `word_boundary` / `non_boundary` primitives.
 *
 * WO80/A4 §15 items 4 and 5 closed (2027-01-01):
 *
 * - R10.1: a `to` fn literal (upcase/downcase/title_case/reverse/strip/
 *   swapcase) applies the function to the MATCHED text, sequentially
 *   and in parallel blocks (trie path and megaregexp fallback). A
 *   parallel block carrying a fn literal stays on the trie path so §3
 *   last-declared-wins for duplicate `from`s is preserved.
 * - R7.2/R7.3: `word_boundary` is the grammar-token synonym of
 *   `boundary` (`\b`); `non_boundary` is the grammar-token synonym of
 *   `non_word_boundary` (`\B`).
 *
 * These vectors pin the TypeScript HOST executor (`engine: "host"`).
 * The wasm engine bundles the interscript-rs core from the last release
 * (0.4.8), which predates the paired interscript-rs fix; the next wasm
 * roll brings the default engine in line. Vectors mirror
 * `interscript-ruby spec/isc/semantics_spec.rb` and the Python subtree
 * `tests/test_is1_semantics.py`.
 */

import { describe, it, expect } from "vitest"
import { parseIsc } from "../../src/isc/parser.ts"
import { iscBundledStrategy } from "../../src/isc/loader.ts"
import { configure, reset, transliterate } from "../../src/index.js"

function mapSrc(body: string): string {
  return `system "T:tst:xx-Latn:Latn:1" {
  metadata { authority_id tst; id 1; language iso-639-2:xx; source_script Latn; destination_script Latn }
  ${body}
}`
}

function runIsc(body: string, input: string): string {
  reset()
  const src = mapSrc(body)
  const code = parseIsc(src, "probe").systemCode
  configure({ engine: "host", strategies: [iscBundledStrategy({ [code]: src })] })
  return transliterate(code, input)
}

describe("IS-1 v2 R10.1 — fn literals in `to` apply to the matched text", () => {
  const cases: [string, string, string][] = [
    ['sub "a" upcase', "abca", "AbcA"],
    ['sub "A" downcase', "AbA", "aba"],
    ['sub "ab" reverse', "abab", "baba"],
    ['sub " a " strip', "x a y", "xay"],
    ['sub "aB" swapcase', "aBx", "Abx"],
    ['sub "ab" title_case', "ab cd", "Ab cd"],
  ]

  for (const [rule, input, expected] of cases) {
    it(`sequential: ${rule}`, () => {
      expect(runIsc(`stage main { ${rule} }`, input)).toBe(expected)
    })

    it(`parallel (trie path): ${rule}`, () => {
      expect(runIsc(`stage main { parallel { ${rule} } }`, input)).toBe(expected)
    })
  }

  it("parallel any-class `to upcase` applies to each match (tst-up-1)", () => {
    expect(runIsc('stage main { parallel { sub { from any("a".."c") to upcase } } }', "abc")).toBe(
      "ABC",
    )
  })

  it("constrained parallel (megaregexp path) applies the fn literal to the match", () => {
    expect(
      runIsc('stage main { parallel { sub { from any("a".."c") to upcase before "x" } } }', "xabc"),
    ).toBe("xAbc")
    expect(runIsc('stage main { parallel { sub { from "c" to upcase after "x" } } }', "abcx")).toBe(
      "abCx",
    )
    expect(
      runIsc('stage main { parallel { sub { from "ab" to reverse after "x" } } }', "abx"),
    ).toBe("bax")
    expect(
      runIsc('stage main { parallel { sub { from "ab" to title_case after "x" } } }', "abx"),
    ).toBe("Abx")
  })

  it("keeps tree-mode last-declared-wins for duplicate froms with a fn literal", () => {
    expect(runIsc('stage main { parallel { sub "a" upcase sub "a" "2" } }', "a")).toBe("2")
    expect(runIsc('stage main { parallel { sub "a" "1" sub "a" upcase } }', "a")).toBe("A")
  })
})

describe("IS-1 v2 R7.2/R7.3 — word_boundary and non_boundary resolve", () => {
  it("word_boundary is the grammar-token synonym of boundary", () => {
    expect(runIsc('stage main { sub word_boundary "X" }', "a b")).toBe("XaX XbX")
    expect(runIsc('stage main { sub boundary "X" }', "a b")).toBe("XaX XbX")
  })

  it("non_boundary is the grammar-token synonym of non_word_boundary", () => {
    expect(runIsc('stage main { sub non_boundary "X" }', "ab cd")).toBe("aXb cXd")
    expect(runIsc('stage main { sub non_word_boundary "X" }', "ab cd")).toBe("aXb cXd")
  })

  it("resolves inside parallel blocks", () => {
    expect(
      runIsc('stage main { parallel { sub { from "d" + word_boundary to "D" } } }', "d a"),
    ).toBe("D a")
    expect(
      runIsc('stage main { parallel { sub { from "d" + word_boundary to "D" } } }', "da"),
    ).toBe("da")
    expect(runIsc('stage main { parallel { sub { from "a" + non_boundary to "A" } } }', "ab")).toBe(
      "Ab",
    )
    expect(
      runIsc('stage main { parallel { sub { from "a" + non_boundary to "A" } } }', "a b"),
    ).toBe("a b")
  })
})
