/**
 * Mutable execution context — passed through interpreter invocations.
 *
 * Holds the in-flight string, the active compiled map, and the alias
 * resolution cache. Pure data; mutation happens only via well-defined
 * helpers so behaviour stays predictable.
 */

import type { CompiledMap, Item, SystemCode } from "../types.js"
import type { MapLoader } from "../loader.js"

export class ExecutionContext {
  /** Current working string the interpreter is transforming. */
  current: string

  /** Map currently being executed. */
  readonly map: CompiledMap

  /**
   * ISC-WF-1 W3 — the language the caller selected for this run, if any.
   * Guards apply only when the selected language is declared by the map
   * owning the rule; otherwise every `when`-guarded rule is inert.
   */
  readonly selectedLanguage: string | undefined

  /** Optional loader — used to resolve run-rule dependencies. */
  private readonly loader: MapLoader | undefined

  /** Lazily-resolved aliases. */
  private readonly aliasCache = new Map<string, Item>()

  /** Function cache so repeated function calls don't re-resolve. */
  readonly functions: CompiledMap["functions"]

  /**
   * maps#294 (WO20 fuzz) — the stages currently in flight, keyed
   * `map.<document>.stage.<stage>` (the RESOLVED target, not the alias
   * spelling). Seeded by the executeStage entry points; every nested run
   * extends it. A revisited entry is a named run-cycle error, never a
   * stack-overflow crash.
   */
  readonly runChain: string[]

  constructor(
    map: CompiledMap,
    initial: string,
    loader?: MapLoader,
    selectedLanguage?: string,
    runChain: string[] = [],
  ) {
    this.map = map
    this.current = initial
    this.functions = map.functions
    this.loader = loader
    this.selectedLanguage = selectedLanguage
    this.runChain = runChain
  }

  /**
   * IS-1 v2 R6.2: the targets whose aliases join the BARE alias scope.
   * Only unaliased dependency declarations are library imports; an
   * aliased dependency (`dependency "x" as dep`) is not an import. A
   * legacy map without `dependencyImports` treats every declared
   * dependency as an import (the pre-ruling behaviour).
   */
  private importsOf(map: CompiledMap): readonly SystemCode[] {
    return map.dependencyImports ?? map.dependencies
  }

  /**
   * `Document#imported_aliases[name]`: the map's own aliases first,
   * then each imported (unaliased) dependency's OWN aliases — one level,
   * own aliases winning over imported ones (ruby
   * `d.document.aliases.merge(aliases)`).
   */
  private resolveInScope(map: CompiledMap, name: string): Item | undefined {
    const own = map.aliases.get(name)
    if (own) return own
    if (!this.loader) return undefined
    for (const dep of this.importsOf(map)) {
      try {
        const depMap = this.loader.load(dep)
        const depAlias = depMap.aliases.get(name)
        if (depAlias) return depAlias
      } catch {
        // dependency not loadable; skip
      }
    }
    return undefined
  }

  /**
   * Resolve an alias reference per IS-1 v2 R6.2–R6.4:
   * - `<alias>.<name>`: qualified through the dependency declared
   *   `dependency "x" as <alias>`; resolves in the dependency document's
   *   imported scope (its own aliases, then its imports), never in the
   *   current map;
   * - bare name: the current map's own aliases, then the aliases of
   *   UNALIASED dependencies only (an aliased dependency is not an
   *   import; a bare reference to its aliases is a named error).
   */
  resolveAlias(name: string): Item | undefined {
    if (this.aliasCache.has(name)) return this.aliasCache.get(name)
    let resolved: Item | undefined
    if (name.includes(".")) {
      const dot = name.indexOf(".")
      const prefix = name.slice(0, dot)
      const rest = name.slice(dot + 1)
      const target = this.map.dependencyAliases?.[prefix]
      if (target !== undefined && this.loader) {
        const depMap = this.loader.load(target)
        resolved = this.resolveInScope(depMap, rest)
      }
    } else {
      resolved = this.resolveInScope(this.map, name)
    }
    if (resolved) this.aliasCache.set(name, resolved)
    return resolved
  }

  /**
   * Spawn a new context for a different map (used by `run` rule with docName).
   * Reuses the same loader and language selection; fresh alias cache.
   * The run chain is SHARED (by reference) so a cycle across run-target
   * maps is still one chain (maps#294).
   */
  withMap(map: CompiledMap): ExecutionContext {
    return new ExecutionContext(
      map,
      this.current,
      this.loader,
      this.selectedLanguage,
      this.runChain,
    )
  }

  /**
   * Load a dependency map via the configured loader. Throws if no loader.
   */
  loadDependency(systemCode: string): CompiledMap {
    if (!this.loader) {
      throw new Error(`Cannot resolve dependency ${systemCode}: no loader configured`)
    }
    return this.loader.load(systemCode)
  }
}
