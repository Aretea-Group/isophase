import { z } from "zod";

/**
 * Schema coverage: which of a source's tables can hold evidence for an investigation (PRD-13 §4.1
 * D7–D9, ADR 016 §4–§5).
 *
 * - `available` — anything not proven `empty` or `inaccessible` (D9: uncertainty errs toward
 *   showing).
 * - `empty` — a direct check found no rows (by default at all; with a threshold, none newer than it).
 * - `inaccessible` — a table this tenant cannot query.
 *
 * A table the record does not mention is `available`.
 */
export const TableCoverageState = z.enum(["available", "empty", "inaccessible"]);
export type TableCoverageState = z.infer<typeof TableCoverageState>;

/** Whether a fact came from the connector's cache or a fresh call (PRD-13 §7). */
export const CacheUse = z.enum(["hit", "miss"]);
export type CacheUse = z.infer<typeof CacheUse>;

export const SourceCoverage = z.object({
  tables: z.record(z.string(), TableCoverageState),
  /**
   * Per underlying call (D12), for the trace only; a connector reports the facts it caches. Never
   * written to the run artifact.
   */
  cache: z.object({ inventory: CacheUse.optional(), emptyCheck: CacheUse.optional() }).optional(),
});
export type SourceCoverage = z.infer<typeof SourceCoverage>;

/** `GET /coverage[?pruneAfter=<ISO 8601 duration>]` on Mock Sentinel answers with this. */
export const CoverageResponse = SourceCoverage;
export type CoverageResponse = SourceCoverage;

/**
 * An ISO 8601 duration of days, hours and minutes (`P90D`, `PT6H`, `P1DT12H`), in milliseconds.
 *
 * Deliberately narrow, as `DEFENDER_ALERT_WINDOW`'s parser is: months and years are not lengths
 * anybody should be setting here, and a wrong answer would silently change which tables are pruned.
 * `undefined` for anything else, so each caller words its own error.
 */
export function isoDurationMs(duration: string): number | undefined {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration);
  if (match === null) return undefined;
  const total =
    ((Number(match[1] ?? 0) * 24 + Number(match[2] ?? 0)) * 60 + Number(match[3] ?? 0)) * 60_000;
  return total > 0 ? total : undefined;
}
