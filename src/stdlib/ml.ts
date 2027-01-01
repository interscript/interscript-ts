/**
 * Rababa function — wired into the stdlib function registry.
 *
 * Called from rule executors when a map invokes `rababa config: "200"`
 * or `rababa config: "<model-id>"`.
 *
 * Config keys resolve in two steps (interscript-models SPEC.md §6):
 *
 *   1. a registered legacy config (`"200"`, mirroring
 *      `interscript-maps.yaml`'s `rababa-configs` section) runs the
 *      Rababa gem's CBHG ONNX export — unchanged;
 *   2. otherwise a key shaped like an IMF model id (`-`-separated,
 *      `[A-Za-z0-9._-]`) resolves through the models.yaml registry
 *      (sha256-verified cache/download, never a bare URL) and runs the
 *      artifact's runtime: `kind: plane` zips through the plane K-pass
 *      model, IMF v1 zips through the IMF v1 greedy decode.
 *
 * Unshaped keys keep the legacy `No rababa config registered under ...`
 * error without touching the index.
 *
 * A bare `rababa` (no `config:`) raises `MapLogicError: rababa requires
 * config:` — R12.2 of IS-1 v2, parity with the Ruby and Rust runtimes;
 * it never falls back to a default config.
 */

import { unzipSync } from "fflate"
import { load as loadYaml } from "js-yaml"

import { MapLogicError } from "../errors.js"
import { createSession } from "../ml/session/index.js"
import { createRababaModel } from "../ml/models/rababa/diacritizer.js"
import type { RababaConfig } from "../ml/models/rababa/diacritizer.js"
import { resolve as resolveModel } from "../ml/imf/registry.js"
import { IMFModel } from "../ml/imf/model.js"
import { PlaneModel } from "../ml/models/plane/plane-model.js"

/**
 * Rababa config — mirrors the YAML structure of `rababa-configs:` in
 * `interscript-maps.yaml`. The `model` is a URL to the ONNX file; the
 * `config` is passed to the diacritizer.
 */
export interface RababaConfigEntry {
  readonly model: string
  readonly config: Readonly<Record<string, unknown>>
}

const DEFAULT_RABABA_CONFIGS: Readonly<Record<string, RababaConfigEntry>> = Object.freeze({
  "200": Object.freeze({
    model:
      "https://github.com/secryst/rababa-models/releases/download/0.1/diacritization_model_arabic.onnx",
    config: Object.freeze({
      session_name: "base",
      text_encoder: "ArabicEncoderWithStartSymbol",
      text_cleaner: "valid_arabic_cleaners",
      max_len: 200,
      batch_size: 32,
    }),
  }),
})

let rababaConfigs: Map<string, RababaConfigEntry> = new Map(Object.entries(DEFAULT_RABABA_CONFIGS))

/**
 * Register or replace a rababa config entry. Useful for tests and for
 * air-gapped environments that need to point at a local model file.
 *
 *   setRababaConfig("200", {
 *     model: "file:///path/to/model.onnx",
 *     config: { max_len: 200, batch_size: 32, ... },
 *   })
 */
export function setRababaConfig(key: string, entry: RababaConfigEntry): void {
  rababaConfigs.set(key, entry)
}

/**
 * Reset the rababa config registry to the defaults shipped with the
 * library. Tests use this to undo `setRababaConfig` between cases.
 */
export function resetRababaConfigs(): void {
  rababaConfigs = new Map(Object.entries(DEFAULT_RABABA_CONFIGS))
}

function unknownConfig(key: string): Error {
  return new Error(
    `No rababa config registered under '${key}'. ` +
      `Register one via setRababaConfig() before invoking rababa.`,
  )
}

function buildRababaConfig(raw: Readonly<Record<string, unknown>>): RababaConfig {
  return {
    maxLen: Number(raw.max_len ?? raw.maxLen ?? 200),
    batchSize: Number(raw.batch_size ?? raw.batchSize ?? 32),
    textEncoder: (raw.text_encoder ??
      "ArabicEncoderWithStartSymbol") as RababaConfig["textEncoder"],
    textCleaner: (raw.text_cleaner ?? "valid_arabic_cleaners") as RababaConfig["textCleaner"],
  }
}

/** Anything the funcall can call: `.diacritize(input)` -> diacritized text. */
interface RababaRunner {
  diacritize(input: string): Promise<string>
}

const rababaCache = new Map<string, Promise<RababaRunner>>()

/** IMF model ids carry dash-separated parts (`ara-vocalized-2.0`);
 * legacy config keys ("200") never do, and a bare URL fails the gate
 * ('/' and ':' are not model-id characters). */
function looksLikeModelId(key: string): boolean {
  return key.includes("-") && /^[A-Za-z0-9._-]+$/.test(key)
}

/** Artifact kind from the zip's metadata.yaml (`kind: plane` selects the
 * plane runtime; everything else goes down the IMF v1 loader, which
 * enforces its own format contract). Mirrors `artifact_kind` in
 * interscript-rs. */
function artifactKind(bytes: Uint8Array): "plane" | "imf-v1" {
  // filter before inflate: only metadata.yaml is read here, not the graphs
  const files = unzipSync(bytes, { filter: (f) => f.name === "metadata.yaml" })
  const meta = files["metadata.yaml"]
  if (!meta) throw new Error("model zip: metadata.yaml missing")
  const raw = loadYaml(new TextDecoder().decode(meta)) as Record<string, unknown> | null
  return raw?.["kind"] === "plane" ? "plane" : "imf-v1"
}

async function loadLegacyRababa(entry: RababaConfigEntry): Promise<RababaRunner> {
  const bytes = await fetchBytesLocal(entry.model)
  const session = await createSession(bytes)
  const config = buildRababaConfig(entry.config)
  const model = await createRababaModel({ session, artifacts: {}, config })
  return { diacritize: (input: string) => model.diacritize(input) }
}

async function loadImfRababa(modelId: string): Promise<RababaRunner> {
  const { bytes } = await resolveModel(modelId)
  if (artifactKind(bytes) === "plane") {
    const model = await PlaneModel.fromZip(bytes)
    return { diacritize: (input: string) => model.transform(input) }
  }
  const model = await IMFModel.fromZipBytes(bytes)
  return { diacritize: (input: string) => model.translate(input) }
}

async function getRababa(configKey: string): Promise<RababaRunner> {
  let cached = rababaCache.get(configKey)
  if (!cached) {
    const entry = rababaConfigs.get(configKey)
    if (entry) {
      cached = loadLegacyRababa(entry)
    } else if (looksLikeModelId(configKey)) {
      cached = loadImfRababa(configKey)
    } else {
      // unshaped key: the legacy named error, without touching the index
      throw unknownConfig(configKey)
    }
    rababaCache.set(configKey, cached)
    cached.catch(() => rababaCache.delete(configKey))
  }
  return cached
}

// Local fetch helper that handles file:// and https:// URLs.
async function fetchBytesLocal(url: string): Promise<Uint8Array> {
  if (url.startsWith("file:") || url.startsWith(".")) {
    const { readFile } = await import("node:fs/promises")
    const path = url.startsWith("file:") ? url.slice(5) : url
    return new Uint8Array(await readFile(path))
  }
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/**
 * Run rababa diacritization on the input.
 *
 * Maps call this as `rababa config: "200"` (the Interscript DSL) or
 * `rababa config: "<model-id>"` for an IMF model in the models.yaml
 * index. The function registry in `executor.ts` dispatches funcalls
 * with `name: "rababa"` to this function.
 *
 * A bare `rababa` (no `config:`) is a map-logic error (IS-1 v2 R12.2):
 * `MapLogicError: rababa requires config:`.
 *
 * Async — the function executor must use `transliterateAsync` when
 * a map's stage contains a rababa call (see #67).
 */
export async function rababa(input: string, opts: { config?: string } = {}): Promise<string> {
  const configKey = opts.config
  if (configKey === undefined || configKey === null) {
    throw new MapLogicError("rababa requires config:")
  }
  const runner = await getRababa(configKey)
  return runner.diacritize(input)
}

/**
 * Strip haraqat from text. Pure — no model required.
 * Used by `rababa_reverse` in maps.
 */
export function rababaReverse(input: string): string {
  return input.replace(/[ًٌٍَُِّْ]/g, "")
}
