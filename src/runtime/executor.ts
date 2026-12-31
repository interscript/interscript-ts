/**
 * Rule executors — one pure function per Rule kind.
 *
 * Adding a new Rule kind:
 *   1. Add a variant to `Rule` in `types.ts`
 *   2. Register an executor here via the `executors` map
 *
 * Existing executors never need to change (OCP).
 */

import type { Item, Rule, SubRule } from "../types.js"
import type { ExecutionContext } from "./context.js"
import {
  compileItem,
  compileToLiteral,
  expandFromLiterals,
  maxLengthOfItem,
} from "./compile-item.js"
import { MapLogicError } from "../errors.js"
import {
  compileParallelTree,
  parallelReplaceTree,
  parallelMegaregexp,
  type MegaregexpRule,
  type ParallelReplacement,
  downcase,
  upcase,
  titleCase,
  separate,
  unseparate,
  compose,
  decompose,
  reverse,
  strip,
  swapcase,
} from "../stdlib.js"

type RuleKind = Rule["kind"]
type RuleExecutorFor<K extends RuleKind> = (
  rule: Extract<Rule, { kind: K }>,
  ctx: ExecutionContext,
) => void

/** Built-in function registry. Mirrors Interscript.functions.* in Ruby. */
const BUILTIN_FUNCTIONS: Record<string, (input: string, opts?: Record<string, unknown>) => string> =
  {
    downcase,
    upcase,
    title_case: (i, o) => titleCase(i, o ?? {}),
    // WO19 G6: the three new fn literals execute as directives and
    // inline to-funcalls with the plain String semantics of ruby
    // Stdlib::Functions (String#reverse / String#strip / String#swapcase).
    reverse,
    strip,
    swapcase,
    separate: (i, o) => separate(i, o ?? {}),
    // Reverse-mode counterpart of `separate` (Stdlib.reverse_function).
    unseparate: (i, o) => unseparate(i, o ?? {}),
    compose,
    decompose,
  }

function resolveFunction(ctx: ExecutionContext, name: string) {
  const fromMap = ctx.functions.get(name)?.impl
  if (fromMap) return fromMap
  const builtin = BUILTIN_FUNCTIONS[name]
  if (builtin) return builtin
  return undefined
}

// -- ISC-WF-1 W3: language guards (spec §5) --

/**
 * Effective selected language for a rule: the caller's selection, but
 * only if the map OWNING the rule declares it. Selecting an undeclared
 * language (or selecting none) makes every guarded rule inert.
 */
function selectedLanguageFor(rule: SubRule, ctx: ExecutionContext): string | undefined {
  const sel = ctx.selectedLanguage
  if (!sel) return undefined
  const declared = ctx.map.languages
  if (!declared || !declared.includes(sel)) return undefined
  return sel
}

/**
 * Whether a sub rule applies on this run. Unguarded rules always apply;
 * a guarded rule applies only when its `when` list contains the
 * (declared, selected) language.
 */
function ruleApplies(rule: SubRule, ctx: ExecutionContext): boolean {
  if (!rule.when) return true
  const sel = selectedLanguageFor(rule, ctx)
  return sel !== undefined && rule.when.includes(sel)
}

/**
 * Structural key of a from-item — the runtime analog of the spec's
 * byte-exact from-string equality (§5.2 precedence). Identical rules
 * compile to identical keys; no normalization.
 */
function fromItemKey(item: Item): string {
  switch (item.kind) {
    case "string":
      return `s:${JSON.stringify(item.value)}`
    case "capture_group":
      return `g(${fromItemKey(item.data)})`
    case "capture_ref":
      return `c:${item.id}`
    case "alias":
      return `a:${item.name}${item.map ? `@${item.map}` : ""}`
    case "any":
      return `any(${item.of.map(fromItemKey).join(",")})`
    case "any_char_class":
      return item.range
        ? `r:${item.range[0]}..${item.range[1]}`
        : `cc:${(item.chars ?? []).join("")}`
    case "group":
      return `+(${item.items.map(fromItemKey).join(",")})`
    case "repeat":
      return `rep(${fromItemKey(item.item)},${item.min},${item.max ?? "*"})`
    case "stage_ref":
      return `stage:${item.name}`
  }
}

const executors: { [K in RuleKind]: RuleExecutorFor<K> } = {
  sub: (rule, ctx) => executeSubRule(rule, ctx),

  run: (rule, ctx) => {
    // If docName is set, resolve via the loader (dependency map).
    // Otherwise look up the stage in the current map.
    const targetMap = rule.docName ? ctx.loadDependency(rule.docName) : ctx.map
    const target = targetMap.stages.find((s) => s.name === rule.stage)
    if (!target) throw new MapLogicError(`Stage not found: ${rule.stage}`)
    // maps#294 (WO20 fuzz): a self- or mutual-recursive run recursed
    // until RangeError — a crash-class death embedders cannot handle.
    // The run chain (shared across run-target maps) holds the stages in
    // flight; a revisited RESOLVED target (document + stage, not the
    // alias spelling) is a named MapLogicError carrying the chain, in
    // the directive's own syntax. Mirrors rs's shipped 0.3.3 guard and
    // the W1 `use cycle:` named errors; py's conversion-time guard fires
    // earlier still. A NON-cyclic re-run (a diamond: two callers sharing
    // one downstream run) stays legal — the entry is popped after the
    // target completes.
    const entry = `map.${targetMap.systemCode}.stage.${rule.stage}`
    if (ctx.runChain.includes(entry)) {
      throw new MapLogicError(`run cycle: ${[...ctx.runChain, entry].join(" -> ")}`)
    }
    ctx.runChain.push(entry)
    const inner = ctx.withMap(targetMap)
    try {
      for (const r of target.rules) {
        executeRule(r, inner)
      }
    } finally {
      ctx.runChain.pop()
    }
    // Propagate the transformed string back to the outer context.
    ctx.current = inner.current
  },

  funcall: (rule, ctx) => {
    const fn = resolveFunction(ctx, rule.name)
    if (!fn) throw new MapLogicError(`Unknown function: ${rule.name}`)
    ctx.current = fn(ctx.current, rule.kwargs ?? {})
  },

  parallel: (rule, ctx) => {
    // Ruby's parallel executor tries tree mode first; if ANY rule has
    // before/after/not_before/not_after constraints OR contains a
    // re-only stdlib alias (boundary, line_start, word, etc.) inside
    // `from`, the whole block falls back to a single megaregexp gsub
    // (alternation of every rule's compiled pattern, first-match-wins
    // at each position).
    //
    // Splitting at the rule level (trie for unconstrained, sequential
    // for constrained) produces different output because the trie pass
    // mutates the string before constrained rules can compete. We must
    // take the WHOLE block down one path or the other.

    const subRulesAll: SubRule[] = []
    const trailingRules: Rule[] = []
    for (const inner of rule.rules) {
      if (inner.kind === "sub" && inner.from) {
        // W3: inert guards drop out of the pass before anything else.
        if (ruleApplies(inner, ctx)) subRulesAll.push(inner)
      } else {
        trailingRules.push(inner)
      }
    }

    // W3 precedence (§5.2): if an unguarded rule and a guard-applicable
    // rule share the same from, the guard-applicable rule wins — the
    // generic row drops out of the pass (no restating required).
    const guardedKeys = new Set(subRulesAll.filter((r) => r.when).map((r) => fromItemKey(r.from!)))
    const subRules = subRulesAll.filter((r) => r.when || !guardedKeys.has(fromItemKey(r.from!)))

    // A rule is tree-compatible if it has no before/after clauses AND
    // its `from` can be expanded to literal strings (no re-only aliases
    // like boundary, no captures). If any rule fails this check, the
    // whole block goes through megaregexp.
    const treeCompatible = (r: SubRule) =>
      !r.before &&
      !r.after &&
      !r.notBefore &&
      !r.notAfter &&
      expandFromLiterals(r.from!, ctx) !== null

    const anyConstrained = subRules.some((r) => !treeCompatible(r))

    if (!anyConstrained) {
      // Tree mode: every from must compile to literal(s).
      const triePairs: [string, ParallelReplacement][] = []
      for (const r of subRules) {
        // R10.1: a `to` fn literal is carried as a callable applied to
        // the matched text; the block stays on the trie path so §3
        // last-declared-wins for duplicate `from`s is preserved.
        let toRepl: ParallelReplacement | null
        if (r.to && r.to.kind === "funcall_inline") {
          const fn = resolveFunction(ctx, r.to.name)
          if (!fn) throw new MapLogicError(`Unknown inline function: ${r.to.name}`)
          toRepl = (matched: string) => fn(matched)
        } else {
          toRepl = r.to ? compileToLiteral(r.to, ctx) : ""
        }
        if (toRepl === null) continue
        const fromAlts = expandFromLiterals(r.from!, ctx)
        if (fromAlts === null) continue
        for (const fromLit of fromAlts) triePairs.push([fromLit, toRepl])
      }
      if (triePairs.length > 0) {
        ctx.current = parallelReplaceTree(ctx.current, compileParallelTree(triePairs))
      }
    } else {
      // Megaregexp mode: sort by max_length desc (declaration as
      // tiebreaker), then build one alternation regex.
      const sorted = subRules
        .map((r, idx) => ({
          rule: r,
          idx,
          len:
            maxLengthOfItem(r.from!, ctx) +
            (r.before ? maxLengthOfItem(r.before, ctx) : 0) +
            (r.after ? maxLengthOfItem(r.after, ctx) : 0) +
            (r.notBefore ? maxLengthOfItem(r.notBefore, ctx) : 0) +
            (r.notAfter ? maxLengthOfItem(r.notAfter, ctx) : 0) +
            (r.priority ?? 0),
        }))
        .sort((a, b) => b.len - a.len || a.idx - b.idx)

      const megaRules: MegaregexpRule[] = sorted.flatMap(({ rule: r }) => {
        const from = compileItem(r.from!, ctx)
        // Constraints compile in CLASS context (charset aliases resolve
        // per-character — mirrors RS materialize_class).
        const before = r.before ? compileItem(r.before, ctx, true).re : ""
        const after = r.after ? compileItem(r.after, ctx, true).re : ""
        const notBefore = r.notBefore ? compileItem(r.notBefore, ctx, true).re : ""
        const notAfter = r.notAfter ? compileItem(r.notAfter, ctx, true).re : ""

        const pattern = [
          before ? `(?<=${before})` : "",
          notBefore ? `(?<!${notBefore})` : "",
          from.re,
          after ? `(?=${after})` : "",
          notAfter ? `(?!${notAfter})` : "",
        ].join("")
        // A from-pattern backreference to a group the pattern does not
        // itself define (reversed rules re-reference capture groups
        // their reversal hoisted away — the WO20 reverse-golden
        // bgnpcgn-zho family) can never match: RS match_item fails the
        // ref on an unparticipated group. Under the megaregexp's
        // wrapper groups the ref would instead bind an earlier rule's
        // wrapper slot and fire spuriously. Drop the rule, mirroring
        // the RS never-matches semantics.
        if (backrefWithoutGroup(pattern)) return []

        const replacement = buildReplacement(r.to, ctx)
        const replaceFn =
          typeof replacement === "string"
            ? (match: string, _groups: (string | undefined)[]) =>
                resolveTemplate(replacement, match, _groups as string[])
            : replacement
        return [{ pattern, replace: replaceFn }]
      })

      ctx.current = parallelMegaregexp(ctx.current, megaRules)
    }

    // Non-sub rules (run/funcall/etc.) execute after the parallel pass,
    // in declaration order.
    for (const r of trailingRules) executeRule(r, ctx)
  },

  sequential: (rule, ctx) => {
    for (const inner of rule.rules) {
      executeRule(inner, ctx)
    }
  },
}

function executeSubRule(rule: SubRule, ctx: ExecutionContext): void {
  // W3: a guarded rule whose guard is inert behaves exactly as if the
  // rule were absent (§5.1) — applies to bare rules and sequence blocks.
  if (!ruleApplies(rule, ctx)) return
  if (!rule.from) throw new MapLogicError("Sub rule missing 'from'")

  const from = compileItem(rule.from, ctx)
  // `before` and `after` are lookarounds — they assert without consuming.
  // Ruby's interpreter uses Ruby gsub with capture groups, which DOES
  // consume the surrounding context and re-inserts it via backreferences.
  // We use lookarounds for correctness with multi-byte scripts.
  // Constraints compile in CLASS context (charset aliases resolve
  // per-character — mirrors RS materialize_class / convert_class_alias).
  const before = rule.before ? compileItem(rule.before, ctx, true).re : ""
  const after = rule.after ? compileItem(rule.after, ctx, true).re : ""
  const notBefore = rule.notBefore ? compileItem(rule.notBefore, ctx, true).re : ""
  const notAfter = rule.notAfter ? compileItem(rule.notAfter, ctx, true).re : ""

  const patternParts: string[] = []
  if (before) patternParts.push(`(?<=${before})`)
  if (notBefore) patternParts.push(`(?<!${notBefore})`)
  patternParts.push(from.re)
  if (after) patternParts.push(`(?=${after})`)
  if (notAfter) patternParts.push(`(?!${notAfter})`)

  let re: RegExp
  try {
    re = new RegExp(patternParts.join(""), "gmu")
  } catch (e) {
    throw new MapLogicError(`Invalid pattern compiled from rule: ${patternParts.join("")}`, {
      cause: e,
    })
  }

  const replacement = buildReplacement(rule.to, ctx)
  ctx.current = ctx.current.replace(
    re,
    typeof replacement === "string"
      ? (() => {
          // Use function to avoid $' $` $$ special-meaning bugs in
          // String.replace replacement strings.
          const tmpl = replacement
          return (match: string, ...args: unknown[]) =>
            // args = [p1..pN, offset, fullString] — the trailing two
            // slots are NOT capture groups. A reversed rule whose `to`
            // references a group the reversed pattern no longer has
            // ($1 over a zero-group pattern — the WO20 reverse-golden
            // div-Thaa family) must fall back to the whole match like
            // rs/py, never read the offset.
            resolveTemplate(tmpl, match, args.slice(0, -2) as string[])
        })()
      : replacement,
  )
}

/**
 * Does this rule pattern carry a `\N` backreference to a capture group
 * the pattern itself does not define? Machine-generated rule patterns
 * only: capture groups open with `(` not followed by `?` (lookarounds
 * and `(?:` are not capture groups). Such a rule can never match (RS
 * match_item fails a ref on an unparticipated group), so a megaregexp
 * pass drops it instead of binding an earlier wrapper slot (WO20
 * reverse-golden bgnpcgn-zho family).
 */
function backrefWithoutGroup(pattern: string): boolean {
  const groupCount = (pattern.match(/\((?!\?)/g) ?? []).length
  const refs = pattern.match(/\\(\d+)/g) ?? []
  return refs.some((r) => parseInt(r.slice(1), 10) > groupCount)
}

/**
 * Resolve a replacement template against a regex match.
 *
 * Handles `$1`, `$2` capture-group references. Does NOT interpret
 * `$'`, `` $` ``, `$$` — those are literal characters in our templates.
 */
function resolveTemplate(template: string, match: string, groups: string[]): string {
  return template.replace(/\$(\d+)/g, (_, n: string) => {
    const idx = parseInt(n, 10)
    // Ruby gsub semantics (rs decode_replacement parity): a capture
    // reference whose group did not participate — or does not exist in
    // the pattern at all (reversed rules re-reference groups their
    // reversed pattern lost) — inserts the EMPTY string, never the
    // whole match (the WO20 reverse-golden hin-Deva family).
    return groups[idx - 1] ?? ""
  })
}

/**
 * Build the replacement string for a sub rule.
 * Handles plain Items (use their literal form) and inline funcalls.
 *
 * With lookaround-based patterns (no surrounding capture groups), the
 * replacement is simply the compiled literal of the `to` item.
 */
function buildReplacement(
  to: Item | { kind: "funcall_inline"; name: string } | undefined,
  ctx: ExecutionContext,
): string | ((match: string, ...args: unknown[]) => string) {
  if (!to) return ""
  if (to.kind === "funcall_inline") {
    const fn = resolveFunction(ctx, to.name)
    if (!fn) throw new MapLogicError(`Unknown inline function: ${to.name}`)
    return (match: string) => fn(match)
  }
  const compiled = compileItem(to, ctx)
  return compiled.literal
}

/** Dispatch a Rule to its registered executor. O(1) lookup. */
export function executeRule<K extends RuleKind>(
  rule: Extract<Rule, { kind: K }>,
  ctx: ExecutionContext,
): void {
  const executor = executors[rule.kind] as RuleExecutorFor<K>
  executor(rule, ctx)
}

// Ensure Item import is treated as type-only for consistent-type-imports.
export type { Item }
