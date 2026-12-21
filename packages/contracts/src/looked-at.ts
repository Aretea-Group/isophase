/**
 * What was checked, as words: Looked at's first two lines (PRD-15 D17).
 *
 * The console's Case tab draws these lines itself, packed to its width; the published comment's full
 * form (§12 A3) writes them from the same rules, unpacked. Both read query text, outcome classes
 * and counters only, never a result row (AGENTS.md §10).
 */
import { digestOf, formatWindow, windowRank } from "./digest.ts";
import { isFailure, type QueryOutcomeClass } from "./query-outcomes.ts";

/**
 * Line 1: the distinct windows of the steps that did not fail, widest first (D17).
 *
 * Deduplicated after formatting; ties keep first-seen order. A step the digest cannot read
 * contributes `unparsed` once, after every window. A failed step's window was not looked at, so it
 * is left out — line 2 counts it.
 */
export function lookedAtWindows(
  steps: readonly { kql: string; outcome?: string }[],
  alertDay?: number,
): string[] {
  const seen = new Map<string, [number, number, number]>();
  for (const [at, step] of steps.entries()) {
    if (step.outcome !== undefined && isFailure(step.outcome as QueryOutcomeClass)) continue;
    const digest = digestOf(step.kql);
    const name = digest.parsed ? formatWindow(digest.window, alertDay) : "unparsed";
    if (seen.has(name)) continue;
    const rank = digest.parsed ? windowRank(digest.window) : ([4, 0] as [number, number]);
    seen.set(name, [...rank, at]);
  }
  return [...seen.entries()]
    .toSorted(([, a], [, b]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    .map(([name]) => name);
}

/**
 * Line 2: `N checks · E empty · F failed · T truncated` (D17).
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
