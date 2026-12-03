/**
 * The wasm engine ships INSIDE the `interscript` package (the owner's
 * decision on interscript-ts#167): the interscript-rs build output is
 * vendored at `packages/engine-wasm/` — no `package.json` of its own (a
 * nested manifest would shadow the subpath), no `file:` dependency, no
 * separate publish — and is reached through the package's own `exports`
 * subpath `interscript/engine-wasm`. The ONE import site
 * (`src/engine/module.ts`) resolves it by the package's name (Node's
 * self-reference), so nothing depends on the `node_modules` layout.
 *
 * This spec proves the layout AS SHIPPED, not only in-repo: it packs the
 * tarball (`npm pack`), installs it into a throwaway consumer and
 * resolves the subpath from there. Two npm invocations, so the pack and
 * the install happen once per file.
 */

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { TestContext } from "vitest"
import { REPO_ROOT, fixtureSources } from "./helpers.ts"

/** The payload files the tarball must carry, relative to `packages/engine-wasm`. */
const PAYLOAD = [
  "engine.js",
  "engine_bg.wasm",
  "engine.d.ts",
  "engine_bg.wasm.d.ts",
  "LICENSE",
  "README.md",
  "PROVENANCE.md",
]
const PAYLOAD_DIR = "packages/engine-wasm"
const SUBPATH = "interscript/engine-wasm"
const WF1 = fixtureSources(join(REPO_ROOT, "test", "fixtures", "wf1"))
const DEP = "wf1-dep:tha-Thai:Latn:2026"

interface PackedTarball {
  readonly filename: string
  readonly files: readonly string[]
}

interface Probe {
  /** `require.resolve("interscript/engine-wasm")` from inside the consumer. */
  readonly glue: string
  /** `require.resolve("interscript/engine-wasm/engine_bg.wasm")`. */
  readonly wasm: string
  readonly wasmNextToGlue: boolean
  readonly wasmSha256: string
  /** `version()` of the booted module (the crate version that built it). */
  readonly version: string
  /** The installed runtime through its public entry (`undefined` without dist/). */
  readonly runtime?: {
    readonly version: string
    readonly wasm: string
    readonly host: string
  }
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

function run(cmd: string, args: string[], cwd: string): string {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string }
    throw new Error(
      `${cmd} ${args.join(" ")} failed in ${cwd}\n${err.stdout ?? ""}${err.stderr ?? ""}`,
      { cause: e },
    )
  }
}

/** `npm pack --json` — the file list of the tarball about to be published. */
function pack(destination: string): PackedTarball {
  const out = run(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", destination],
    REPO_ROOT,
  )
  const json = out.slice(out.indexOf("["), out.lastIndexOf("]") + 1)
  const [entry] = JSON.parse(json) as { filename: string; files: { path: string }[] }[]
  return { filename: entry!.filename, files: entry!.files.map((f) => f.path) }
}

/**
 * The probe runs INSIDE the throwaway consumer, so `require.resolve` goes
 * through the installed package's `exports` map exactly as a consumer's
 * does — never through this repo's own tree.
 */
const PROBE = `
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
const require = createRequire(import.meta.url)
const glue = require.resolve(${JSON.stringify(SUBPATH)})
const wasm = require.resolve(${JSON.stringify(SUBPATH + "/engine_bg.wasm")})
const mod = require(${JSON.stringify(SUBPATH)})
mod.initSync({ module: readFileSync(wasm) })
const out = {
  glue,
  wasm,
  wasmNextToGlue: join(dirname(glue), "engine_bg.wasm") === wasm,
  wasmSha256: createHash("sha256").update(readFileSync(wasm)).digest("hex"),
  version: mod.version(),
}
if (process.argv[2]) {
  const sources = JSON.parse(readFileSync(process.argv[2], "utf8"))
  const rt = await import("interscript")
  rt.configure({ strategies: [rt.iscBundledStrategy(sources)], engine: "wasm" })
  const version = rt.engine().version()
  const wasmOut = rt.transliterate(${JSON.stringify(DEP)}, "ะทก", "main")
  rt.configure({ strategies: [rt.iscBundledStrategy(sources)], engine: "host" })
  const hostOut = rt.transliterate(${JSON.stringify(DEP)}, "ะทก", "main")
  out.runtime = { version, wasm: wasmOut, host: hostOut }
}
console.log(JSON.stringify(out))
`

describe("the wasm engine ships inside the interscript package", () => {
  let tmp: string
  let consumer: string
  let installed: string
  let packed: PackedTarball

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "isc-engine-wasm-pack-"))
    packed = pack(tmp)
    consumer = join(tmp, "consumer")
    mkdirSync(consumer)
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({ name: "engine-wasm-layout-consumer", private: true, type: "module" }),
    )
    run(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        "--loglevel=error",
        join(tmp, packed.filename),
      ],
      consumer,
    )
    installed = join(consumer, "node_modules", "interscript")
    writeFileSync(join(consumer, "probe.mjs"), PROBE)
    writeFileSync(join(tmp, "sources.json"), JSON.stringify(WF1))
  }, 240_000)

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it("the tarball carries the payload, and no nested package.json", () => {
    const files = packed.files as string[]
    for (const f of PAYLOAD) expect(files).toContain(`${PAYLOAD_DIR}/${f}`)
    // a manifest under packages/ would be a package of its own and shadow
    // the subpath; the root manifest is the only one shipped
    expect(files.filter((f) => f.endsWith("package.json"))).toEqual(["package.json"])
  })

  it("the shipped manifest exposes the subpath and declares no file: dependency", () => {
    const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as {
      name: string
      files: string[]
      exports: Record<string, unknown>
      dependencies?: Record<string, string>
    }
    // the exports map keys carry the `./` prefix the bare subpath drops
    const subpath = `./${SUBPATH.slice("interscript/".length)}`
    expect(manifest.name).toBe("interscript")
    expect(manifest.files).toContain(PAYLOAD_DIR)
    expect(manifest.exports[subpath]).toEqual({
      types: `./${PAYLOAD_DIR}/engine.d.ts`,
      default: `./${PAYLOAD_DIR}/engine.js`,
    })
    expect(manifest.exports[`${subpath}/engine_bg.wasm`]).toBe(`./${PAYLOAD_DIR}/engine_bg.wasm`)
    expect(
      Object.values(manifest.dependencies ?? {}).filter((v) => String(v).startsWith("file:")),
    ).toEqual([])
  })

  it("the installed package resolves its own subpath — the .wasm next to the glue", () => {
    const probe = JSON.parse(
      run(process.execPath, [join(consumer, "probe.mjs")], consumer),
    ) as Probe
    expect(realpathSync(probe.glue)).toBe(realpathSync(join(installed, PAYLOAD_DIR, "engine.js")))
    expect(realpathSync(probe.wasm)).toBe(
      realpathSync(join(installed, PAYLOAD_DIR, "engine_bg.wasm")),
    )
    expect(probe.wasmNextToGlue).toBe(true)
    // shipped byte-for-byte: the installed binary is the vendored one
    expect(probe.wasmSha256).toBe(sha256(join(REPO_ROOT, PAYLOAD_DIR, "engine_bg.wasm")))
    expect(probe.version).toMatch(/^\d+\.\d+\.\d+/)
  })

  it("the installed runtime boots the wasm engine through the subpath", (ctx: TestContext) => {
    if (!existsSync(join(installed, "dist", "index.js"))) {
      ctx.skip() // unbuilt checkout (the wasm-parity job runs the specs without a build)
      return
    }
    const probe = JSON.parse(
      run(process.execPath, [join(consumer, "probe.mjs"), join(tmp, "sources.json")], consumer),
    ) as Probe
    expect(probe.runtime?.version).toBe(probe.version)
    expect(probe.runtime?.wasm).toBe("othk")
    // host === wasm on the shipped package
    expect(probe.runtime?.host).toBe("othk")
  })

  it("in-repo, the subpath resolves to the vendored directory by self-reference", () => {
    const require = createRequire(import.meta.url)
    expect(realpathSync(require.resolve(SUBPATH))).toBe(
      realpathSync(join(REPO_ROOT, PAYLOAD_DIR, "engine.js")),
    )
    expect(realpathSync(require.resolve(`${SUBPATH}/engine_bg.wasm`))).toBe(
      realpathSync(join(REPO_ROOT, PAYLOAD_DIR, "engine_bg.wasm")),
    )
    expect(existsSync(join(REPO_ROOT, PAYLOAD_DIR, "package.json"))).toBe(false)
  })
})
