import { DEFENDER_RETENTION_DAYS } from "@soc/sentinel-client";

/**
 * The model-visible wording of schema coverage (PRD-13 §4.1 D11, D21), fixed before coverage is
 * built.
 *
 * Phase 2 renders these behind `INVESTIGATOR_SCHEMA_COVERAGE`. They are defined — and hashed by
 * `computePromptHash` — from Phase 1 on, unconditionally, because D16 allows the prompt hash to
 * move exactly once: Phase 2's exit check is that the hash and a flag-off condition key are
 * unchanged from Phase 1's (AC10). Editing any line here moves the key, which is the point (D6).
 *
 * `<…>` marks a value filled per investigation; the hash covers the template, not the values.
 */
export const COVERAGE_PROMPT = Object.freeze({
  block: '<table_coverage source="<source>">\n<lines>\n</table_coverage>',
  inaccessible: "Not queryable in this tenant: <tables>",
  empty: "<count> further tables hold no rows; get_security_schema still describes them.",
  emptyAfter:
    "<count> further tables hold no rows newer than <duration>; get_security_schema still describes them.",
  schemaEmpty: "<table>: holds no rows.",
  schemaEmptyAfter: "<table>: holds no rows newer than <duration>.",
  schemaInaccessible: "<table>: not queryable in this tenant.",
  retentionNotice:
    "This alert is older than this source's <days>-day retention; its telemetry may already have expired.",
  defenderRetentionDays: DEFENDER_RETENTION_DAYS,
});

function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replaceAll(/<([a-z]+)>/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * The `<table_coverage>` lines for one source, each omitted when it has nothing to say (D11, D21).
 * An empty array means the block itself is omitted.
 */
export function coverageLines(facts: {
  inaccessible: readonly string[];
  empty: number;
  /** The threshold the empty count was measured against, when the age prune applied. */
  pruneAfter?: string;
  /** The source's retention in days, when the alert predates it (D21). */
  retentionNoticeDays?: number;
}): string[] {
  const lines: string[] = [];
  if (facts.inaccessible.length > 0) {
    lines.push(fill(COVERAGE_PROMPT.inaccessible, { tables: facts.inaccessible.join(", ") }));
  }
  if (facts.empty > 0) {
    lines.push(
      facts.pruneAfter === undefined
        ? fill(COVERAGE_PROMPT.empty, { count: facts.empty })
        : fill(COVERAGE_PROMPT.emptyAfter, { count: facts.empty, duration: facts.pruneAfter }),
    );
  }
  if (facts.retentionNoticeDays !== undefined) {
    lines.push(fill(COVERAGE_PROMPT.retentionNotice, { days: facts.retentionNoticeDays }));
  }
  return lines;
}

/** The whole block, or nothing. */
export function coverageBlock(source: string, lines: readonly string[]): string | undefined {
  if (lines.length === 0) return undefined;
  return fill(COVERAGE_PROMPT.block, { source, lines: lines.join("\n") });
}

/** `get_security_schema`'s line for a table that is not `available` (D11). */
export function schemaStateLine(
  table: string,
  state: "empty" | "inaccessible",
  pruneAfter?: string,
): string {
  if (state === "inaccessible") return fill(COVERAGE_PROMPT.schemaInaccessible, { table });
  return pruneAfter === undefined
    ? fill(COVERAGE_PROMPT.schemaEmpty, { table })
    : fill(COVERAGE_PROMPT.schemaEmptyAfter, { table, duration: pruneAfter });
}
