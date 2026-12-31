/**
 * IS-1 v2 §6 R6.2–R6.5 — dependency alias scoping in the host runtime.
 *
 * The Ruby reference and the Rust portable engine scope dependency
 * aliases as:
 *   R6.2  an UNALIASED dependency (`dependency "x"`) is a library
 *         import: its own aliases join the bare alias scope (own
 *         aliases win over imported ones);
 *   R6.3  an ALIASED dependency (`dependency "x" as dep`) is NOT an
 *         import: its aliases are reachable only through the qualified
 *         form `<alias>.<name>`, and a bare reference is a named error
 *         (MapLogicError "Alias <name> not found");
 *   R6.4  `<alias>.<name>` resolves in the dependency document's
 *         imported scope (its own aliases, then its imports);
 *   R6.5  an alias inside `any(...)` resolves in class context: a local
 *         charset-valued alias stays a set, a string-valued alias
 *         matches as a sequence, and an imported string alias is a
 *         per-character set.
 *
 * Vectors mirror interscript-ruby spec/isc/semantics_spec.rb:
 * tst-alias-imp-1, tst-alias-qual-1, tst-alias-bare-1, tst-alias-any-1,
 * tst-alias-any-2. The host (TypeScript) executor is selected
 * explicitly: the default wasm engine already implements the ruling.
 */

import { beforeEach, describe, expect, it } from "vitest"
import { iscBundledStrategy } from "../../src/isc/loader.ts"
import { bundledStrategy } from "../../src/loaders.js"
import { configure, reset, transliterate } from "../../src/index.js"
import type { CompiledMapJson } from "../../src/index.js"
import { MapLogicError } from "../../src/errors.js"

const LIB = "ts-alias-lib"
const LIB_SRC = `system "${LIB}" {
aliases {
  idx = any("a".."e")
  mark = "!"
}
}`

function load(sources: Record<string, string>): void {
  configure({ strategies: [iscBundledStrategy(sources)], engine: "host" })
}

function map(code: string, body: string): string {
  load({ [LIB]: LIB_SRC, [code]: `system "${code}" {\n${body}\n}` })
  return code
}

describe("IS-1 v2 R6.2 — unaliased dependency is a library import", () => {
  beforeEach(() => reset())

  it("resolves a bare alias from an unaliased dependency", () => {
    const code = map(
      "ts-alias-imp-1",
      `dependency "${LIB}"
stage main { parallel { sub idx "V" } }`,
    )
    expect(transliterate(code, "az")).toBe("Vz")
    expect(transliterate(code, "zx")).toBe("zx")
  })

  it("own aliases win over imported ones", () => {
    const code = map(
      "ts-alias-shadow-1",
      `dependency "${LIB}"
aliases { idx = "z" }
stage main { parallel { sub idx "V" } }`,
    )
    // local idx = "z" shadows the imported any("a".."e")
    expect(transliterate(code, "az")).toBe("aV")
    expect(transliterate(code, "ab")).toBe("ab")
  })

  it("imported string alias in class position is a per-character set", () => {
    load({
      "ts-alias-charset-lib": `system "ts-alias-charset-lib" {
aliases { vowels = "aeiou" }
}`,
      "ts-alias-charset-imp": `system "ts-alias-charset-imp" {
dependency "ts-alias-charset-lib"
stage main {
  sub { from "x" to "X" before any(vowels) }
}
}`,
    })
    expect(transliterate("ts-alias-charset-imp", "ax")).toBe("aX")
    expect(transliterate("ts-alias-charset-imp", "qx")).toBe("qx")
  })
})

describe("IS-1 v2 R6.3/R6.4 — aliased dependency and the qualified form", () => {
  beforeEach(() => reset())

  it("resolves <alias>.<name> through the aliased dependency", () => {
    const code = map(
      "ts-alias-qual-1",
      `dependency "${LIB}" as dep
stage main { parallel { sub dep.idx "V" } }`,
    )
    expect(transliterate(code, "az")).toBe("Vz")
    expect(transliterate(code, "zx")).toBe("zx")
  })

  it("resolves <alias>.<name> in `to` position too", () => {
    const code = map(
      "ts-alias-qual-to-1",
      `dependency "${LIB}" as dep
stage main { parallel { sub "z" dep.mark } }`,
    )
    expect(transliterate(code, "az")).toBe("a!")
  })

  it("a bare reference to an aliased dependency's alias is a named error", () => {
    const code = map(
      "ts-alias-bare-1",
      `dependency "${LIB}" as dep
stage main { parallel { sub idx "V" } }`,
    )
    expect(() => transliterate(code, "az")).toThrow(MapLogicError)
    expect(() => transliterate(code, "az")).toThrow(/Alias idx not found/)
  })

  it("an undeclared dependency alias is a named error", () => {
    const code = map("ts-alias-ghost-1", `stage main { parallel { sub ghost.idx "V" } }`)
    expect(() => transliterate(code, "az")).toThrow(MapLogicError)
    expect(() => transliterate(code, "az")).toThrow(/Alias ghost\.idx not found/)
  })

  it("the qualified form reaches the dependency's own imported aliases", () => {
    load({
      "ts-alias-lib1": `system "ts-alias-lib1" {
aliases { digitish = any("0".."9") }
}`,
      "ts-alias-lib2": `system "ts-alias-lib2" {
dependency "ts-alias-lib1"
aliases { mark = "!" }
}`,
      "ts-alias-qual-chain": `system "ts-alias-qual-chain" {
dependency "ts-alias-lib2" as dep
stage main { parallel { sub dep.digitish "N" } }
}`,
    })
    expect(transliterate("ts-alias-qual-chain", "a7b")).toBe("aNb")
  })
})

describe("IS-1 v2 R6.5 — any(alias) class context", () => {
  beforeEach(() => reset())

  it("a local range-valued alias is a character set inside any()", () => {
    load({
      "ts-alias-any-1": `system "ts-alias-any-1" {
aliases { vow = any("a".."e") }
stage main { parallel { sub any(vow) "V" } }
}`,
    })
    expect(transliterate("ts-alias-any-1", "aei")).toBe("VVi")
  })

  it("a local string-valued alias matches as a sequence inside any()", () => {
    load({
      "ts-alias-any-2": `system "ts-alias-any-2" {
aliases { vow = "aeiou" }
stage main { parallel { sub any(vow) "V" } }
}`,
    })
    expect(transliterate("ts-alias-any-2", "xaeiouy")).toBe("xVy")
    expect(transliterate("ts-alias-any-2", "abcx")).toBe("abcx")
  })
})

describe("IS-1 v2 R6.4 — IR qualified alias forms", () => {
  beforeEach(() => reset())

  const LIB_JSON: CompiledMapJson = {
    schemaVersion: 1,
    systemCode: "ts-alias-ir-lib",
    dependencies: [],
    stages: [{ kind: "stage", name: "main", rules: [] }],
    aliases: { idx: { kind: "any_char_class", chars: ["a", "b", "c", "d", "e"] } },
    functions: {},
  }

  it("resolves both the name+map field (ruby JsonIR) and the dotted legacy name", () => {
    for (const fromAlias of [
      { kind: "alias", name: "idx", map: "dep" },
      { kind: "alias", name: "dep.idx" },
    ] as const) {
      const map: CompiledMapJson = {
        schemaVersion: 1,
        systemCode: "ts-alias-ir-qual",
        dependencies: ["ts-alias-ir-lib"],
        dependencyImports: [],
        dependencyAliases: { dep: "ts-alias-ir-lib" },
        stages: [
          {
            kind: "stage",
            name: "main",
            rules: [
              {
                kind: "parallel",
                rules: [{ kind: "sub", from: fromAlias, to: { kind: "string", value: "V" } }],
              },
            ],
          },
        ],
        aliases: {},
        functions: {},
      }
      configure({
        strategies: [bundledStrategy({ "ts-alias-ir-lib": LIB_JSON, "ts-alias-ir-qual": map })],
        engine: "host",
      })
      expect(transliterate("ts-alias-ir-qual", "az")).toBe("Vz")
      reset()
    }
  })

  it("legacy IR without scoping fields treats every dependency as an import", () => {
    const map: CompiledMapJson = {
      schemaVersion: 1,
      systemCode: "ts-alias-ir-legacy",
      dependencies: ["ts-alias-ir-lib"],
      stages: [
        {
          kind: "stage",
          name: "main",
          rules: [
            {
              kind: "parallel",
              rules: [
                {
                  kind: "sub",
                  from: { kind: "alias", name: "idx" },
                  to: { kind: "string", value: "V" },
                },
              ],
            },
          ],
        },
      ],
      aliases: {},
      functions: {},
    }
    configure({
      strategies: [bundledStrategy({ "ts-alias-ir-lib": LIB_JSON, "ts-alias-ir-legacy": map })],
      engine: "host",
    })
    expect(transliterate("ts-alias-ir-legacy", "az")).toBe("Vz")
  })
})
