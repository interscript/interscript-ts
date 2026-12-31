/**
 * createSession backend selection (issue #198). On a Node host the
 * explicit option must win over detection: `backend: "node"` builds the
 * onnxruntime-node session, and `backend: "web"` must route to the
 * browser adapter (onnxruntime-web) — not be treated as truthy and
 * silently select onnxruntime-node.
 */

import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { createSession, detectBackend } from "../../src/ml/session/index.js"
import { verifyAndRead } from "../../src/ml/imf/loader.js"

const zip = new Uint8Array(readFileSync("test/fixtures/tiny-imf.zip"))

describe("createSession backend selection (issue #198)", () => {
  it("detects node on a Node host", () => {
    expect(detectBackend()).toBe("node")
  })

  it("honours an explicit backend: 'node'", async () => {
    const graphs = await verifyAndRead(zip)
    const session = await createSession(graphs.get("encoder.onnx")!, { backend: "node" })
    expect(session.inputNames).toContain("input_ids")
    await session.dispose()
  }, 60_000)

  it("honours an explicit backend: 'web' — never routes to onnxruntime-node", async () => {
    const graphs = await verifyAndRead(zip)
    // onnxruntime-web is not part of this package's Node dev toolchain,
    // so the web backend's own missing-peer error surfaces here. With the
    // #198 precedence bug, "web" was truthy and this resolved a Node
    // session instead.
    await expect(createSession(graphs.get("encoder.onnx")!, { backend: "web" })).rejects.toThrow(
      /onnxruntime-web is required/,
    )
  }, 60_000)
})
