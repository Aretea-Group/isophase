/**
 * What was checked, as words: Looked at's lines (PRD-15 D17, as §12 A7 regroups them by source).
 *
 * The console's Case tab draws these lines itself, packed to its width; the published comment's full
 * form (§12 A3) writes them from the same rules, unpacked. Both read query text, outcome classes
 * and counters only, never a result row (AGENTS.md §10).
 */
import { digestOf, formatWindow, stripComments, windowRank, type Window } from "./digest.ts";
import { tablesRead } from "./kql-text.ts";
import { isFailure, type QueryOutcomeClass } from "./query-outcomes.ts";

/** One check, as Looked at reads it: its query text, its outcome class, and a fallback name. */
export interface LookedAtStep {
  kql: string;
  outcome?: string;
  /** Named when the query reads no table Looked at can see, such as a non-KQL source. */
  source?: string;
}

/** What one data source was checked for: Looked at's per-source line (PRD-15 §12 A7). */
export interface LookedAtSource {
  /** The table the checks read; `T1 + T2` for a union; the step's own source otherwise. */
  source: string;
  checks: number;
  empty: number;
  failed: number;
  truncated: number;
  /** The time the checks that did not fail covered, merged; absent when every check failed. */
  span?: string;
}

function sourceOf(step: LookedAtStep): string {
  const tables = step.kql === "" ? [] : tablesRead(step.kql);
  if (tables.length > 0) return tables.join(" + ");
  // `search` reads whatever its `in (…)` names, or everything; either way it is one kind of check.
  if (/^\s*search\b/i.test(stripComments(step.kql))) return "search";
  const named = step.source?.trim() ?? "";
  return named === "" ? "other" : named;
}

/**
 * One span for a source's windows: `any time` if any check had no time filter, otherwise the
 * ranges merged into one — the earliest start to the latest end, open where any was open — and the
 * widest `last …` beside it. A failed check's window was not looked at, so it never gets here.
 */
function spanOf(windows: readonly Window[], alertDay: number | undefined): string | undefined {
  if (windows.length === 0) return undefined;
  if (windows.some((window) => window.kind === "any")) return "any time";
  const parts: string[] = [];
  const ranges = windows.flatMap((window) => (window.kind === "range" ? [window] : []));
  if (ranges.length > 0) {
    const froms = ranges.map((range) => range.from);
    const tos = ranges.map((range) => range.to);
    const from = froms.includes(undefined)
      ? undefined
      : Math.min(...froms.filter((at) => at !== undefined));
    const to = tos.includes(undefined)
      ? undefined
      : Math.max(...tos.filter((at) => at !== undefined));
    parts.push(formatWindow({ kind: "range", from, to }, alertDay));
  }
  const widestAgo = windows
    .filter((window) => window.kind === "ago")
    .toSorted((a, b) => windowRank(a)[1] - windowRank(b)[1])[0];
  if (widestAgo !== undefined) parts.push(formatWindow(widestAgo, alertDay));
  return parts.length === 0 ? "time filter" : parts.join(", ");
}

/**
 * Looked at, one entry per data source (PRD-15 §12 A7, replacing D17's line of bare windows).
 *
 * A list of windows with no source said nothing an analyst could use — "any time, 10:00–15:09" of
 * what? — and a total "2 failed" floated free of the source it failed on. Grouped by the table the
 * checks read, most checks first (ties keep first-seen order), each source carries its own count,
 * merged span, and empty, failed and truncated checks.
 */
export function lookedAtBySource(
  steps: readonly LookedAtStep[],
  alertDay?: number,
): LookedAtSource[] {
  const bySource = new Map<
    string,
    { coverage: LookedAtSource; windows: Window[]; unparsed: boolean; first: number }
  >();
  for (const [at, step] of steps.entries()) {
    const source = sourceOf(step);
    const entry = bySource.get(source) ?? {
      coverage: { source, checks: 0, empty: 0, failed: 0, truncated: 0 },
      windows: [],
      unparsed: false,
      first: at,
    };
    bySource.set(source, entry);
    entry.coverage.checks += 1;
    const outcome = step.outcome;
    if (outcome !== undefined && isFailure(outcome as QueryOutcomeClass)) {
      entry.coverage.failed += 1;
      continue;
    }
    if (outcome === "zero_rows") entry.coverage.empty += 1;
    if (outcome === "truncated") entry.coverage.truncated += 1;
    const digest = step.kql === "" ? undefined : digestOf(step.kql);
    if (digest?.parsed === true) entry.windows.push(digest.window);
    else entry.unparsed = true;
  }
  return [...bySource.values()]
    .toSorted((a, b) => b.coverage.checks - a.coverage.checks || a.first - b.first)
    .map(({ coverage, windows, unparsed }) => {
      const span = spanOf(windows, alertDay) ?? (unparsed ? "unparsed" : undefined);
      if (span !== undefined) coverage.span = span;
      return coverage;
    });
}

/** A source's line after its name, as plain text: `7 checks · from Dec 19 10:00 · 2 empty`. */
export function coverageText(coverage: LookedAtSource): string {
  const parts = [`${coverage.checks} ${coverage.checks === 1 ? "check" : "checks"}`];
  if (coverage.span !== undefined) parts.push(coverage.span);
  if (coverage.empty > 0) parts.push(`${coverage.empty} empty`);
  if (coverage.failed > 0) parts.push(`${coverage.failed} failed`);
  if (coverage.truncated > 0) parts.push(`${coverage.truncated} truncated`);
  return parts.join(" · ");
}

/**
 * The run's totals: `N checks · E empty · F failed · T truncated` (D17). Now the line an untraced
 * run closes on, since its per-source lines see only the cited queries.
 *
 * `F failed` always shows; `E` and `T` only when non-zero. Empty is `zero_rows`, failed is every
 * `isFailure` class. `undefined` when there is nothing to count.
 */
export function checkCounts(counts: Readonly<Record<string, number>>): string | undefined {
  const entries = Object.entries(counts);
  if (entries.length === 0) return undefined;
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const failed = entries
    .filter(([name]) => isFailure(name as QueryOutcomeClass))
    .reduce((sum, [, n]) => sum + n, 0);
  const empty = counts["zero_rows"] ?? 0;
  const truncated = counts["truncated"] ?? 0;
  const parts = [`${total} ${total === 1 ? "check" : "checks"}`];
  if (empty > 0) parts.push(`${empty} empty`);
  parts.push(`${failed} failed`);
  if (truncated > 0) parts.push(`${truncated} truncated`);
  return parts.join(" · ");
}
