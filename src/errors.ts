/**
 * Typed error hierarchy for Interscript-TS.
 *
 * Hierarchy is intentionally shallow so callers can rescue a single base
 * class or a specific subclass without traversing a deep inheritance tree
 * (MECE: each error class has exactly one responsibility).
 */

export class InterscriptError extends Error {
  override readonly cause?: unknown

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = new.target.name
    this.cause = options?.cause
  }
}

export class MapNotFoundError extends InterscriptError {
  readonly systemCode: string
  constructor(systemCode: string, options?: { asyncLoadersConfigured?: boolean }) {
    const hint = options?.asyncLoadersConfigured
      ? " (async loaders configured — use loadMapAsync/transliterateAsync)"
      : ""
    super(`Map not found: ${systemCode}${hint}`)
    this.systemCode = systemCode
  }
}

export class SystemConversionError extends InterscriptError {}

export class MapLogicError extends InterscriptError {}

export class DependencyMissingError extends InterscriptError {
  readonly dependency: string
  constructor(dependency: string) {
    super(`Map dependency missing: ${dependency}`)
    this.dependency = dependency
  }
}

/**
 * An operation the configured engine does not implement — e.g. reverse
 * mode on the wasm engine (the `@interscript/engine-wasm` facade exposes
 * no reverse). Distinct from `MapLogicError`: nothing is wrong with the
 * map; the engine is the wrong tool for that call.
 */
export class UnsupportedOperationError extends InterscriptError {}
