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
