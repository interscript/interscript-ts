/**
 * Map loading strategies — pluggable sources for compiled maps.
 *
 * Browser-safe: this module is safe to bundle into browsers. It only
 * exports `normaliseMap` (pure data) and `bundledStrategy` (works on
 * in-memory dictionaries). Filesystem strategies live in
 * `./loaders.node.ts` and pull in `node:fs` — that module is server-only.
 */

import type { CompiledMap, CompiledMapJson, LoadStrategy, SystemCode } from "./index.js"
import type { CompiledMapBuilder } from "./types.js"

/**
 * Convert raw JSON IR (as emitted by the Ruby compiler) into the runtime
 * CompiledMap shape. Reconstructs Map objects for aliases and functions.
 *
 * Single responsibility: shape normalisation. No I/O.
 */
export function normaliseMap(json: CompiledMapJson): CompiledMap {
  const out = {
    schemaVersion: json.schemaVersion,
    systemCode: json.systemCode,
    dependencies: json.dependencies,
    stages: json.stages,
    aliases: new Map(Object.entries(json.aliases)),
    functions: new Map(),
  } as CompiledMapBuilder
  if (json.metadata) out.metadata = json.metadata
  // ISC-WF-1 W3 — declared languages (absent on legacy maps).
  if (json.languages) out.languages = json.languages
  // IS-1 v2 R6.2/R6.3 — dependency scoping (absent on legacy maps and
  // on maps that declare no dependencies).
  if (json.dependencyImports) out.dependencyImports = json.dependencyImports
  if (json.dependencyAliases) out.dependencyAliases = json.dependencyAliases
  return out
}

/**
 * Load maps from a JSON dictionary bundled at build time. Useful for
 * browser bundles, tests, and any context where the maps are already
 * in memory.
 */
export function bundledStrategy(maps: Record<string, CompiledMapJson>): LoadStrategy {
  const normalised = new Map<string, CompiledMap>()
  for (const [code, json] of Object.entries(maps)) {
    normalised.set(code, normaliseMap(json))
  }
  return (systemCode: SystemCode): CompiledMap | undefined => normalised.get(systemCode)
}
