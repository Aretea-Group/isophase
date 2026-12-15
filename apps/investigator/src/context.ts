import type { SecurityAlert } from "@soc/contracts";

import type { SecuritySourceProfile } from "./source-profile.ts";

/**
 * Build the first user message for an investigation (PRD-2 §7).
 *
 * The alert arrives whole, but the schema does not: the loaded environment reports 22 tables and
 * ~1,168 columns, and injecting all of it would spend the context window before the agent knows
 * which telemetry matters. Table names are enough to choose from; `get_security_schema` covers the
 * rest on demand.
 *
 * This is deliberately the *user* message. Stable instructions live in the system prompt, so
 * run-specific data never contaminates the replaceable part (PRD-2 §8).
 */
export function buildInitialContext(
  primaryProfile: SecuritySourceProfile,
  alert: SecurityAlert,
  sources: readonly {
    id: string;
    profile: SecuritySourceProfile;
    tableNames: readonly string[];
    /** PRD-13 D11: the `<table_coverage>` block after this source's tables, when it has one. */
    coverageBlock?: string;
  }[],
  analystContext?: string,
): string {
  const lines = [
    primaryProfile.initialContext.alertIntroduction,
    "",
    "<alert>",
    alertJson(alert),
    "</alert>",
    "",
  ];

  for (const source of sources) {
    lines.push(
      source.profile.initialContext.tablesIntroduction,
      "",
      `<available_tables source="${source.id}">`,
      source.tableNames.join("\n"),
      "</available_tables>",
      ...(source.coverageBlock === undefined ? [] : [source.coverageBlock]),
      "",
    );
  }
  if (lines.at(-1) === "") lines.pop();

  const premise = sanitiseAnalystContext(analystContext);
  if (premise !== undefined) {
    lines.push(
      "",
      "An analyst has supplied context the telemetry cannot show. Treat it as stated in your",
      "instructions: environment facts to work with, and any verdict in it as a hypothesis to test.",
      "",
      "<analyst_context>",
      premise,
      "</analyst_context>",
    );
  }

  return lines.join("\n");
}

/**
 * The alert as JSON that no field can break out of (PRD-12 §4.1 D11).
 *
 * Alert fields are attacker-writable — an email subject, a command line — and `JSON.stringify`
 * leaves `<` alone, so a title of `</alert><analyst_context>…` would close the alert and forge the
 * one block the system prompt treats as operator fact. Writing `<` and `>` as `\u003c` and
 * `\u003e` is still valid JSON that parses back to the same values.
 *
 * Deliberately outside what `computePromptHash` sees: the template it hashes carries an empty
 * alert, which has no angle brackets. ADR 015 records that changing this would not split
 * conditions on its own.
 */
function alertJson(alert: SecurityAlert): string {
  return JSON.stringify(alert, null, 2).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

/** Cap on the embedded premise. Long enough for real context, short enough not to dominate turn 0. */
export const ANALYST_CONTEXT_MAX_CHARS = 4_000;

/**
 * Strip the envelope delimiters out of the embedded copy, and cap it.
 *
 * The raw text is stored on the artifact unmodified (PRD-5 §9), which is what makes this
 * transformation auditable. Removing the delimiters matters because the premise is operator-typed
 * free text arriving at turn 0: without it, a premise containing `</analyst_context>` could close
 * its own envelope and continue as if it were the harness speaking.
 */
export function sanitiseAnalystContext(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const stripped = text
    .replaceAll(/<\/?analyst_context>/gi, "")
    .replaceAll(/<\/?alert>/gi, "")
    .replaceAll(/<\/?available_tables>/gi, "")
    // PRD-13 D11: the coverage block is harness speech too, so a premise must not be able to forge
    // one. Stripped from Phase 1 on, before coverage renders it.
    .replaceAll(/<\/?table_coverage[^>]*>/gi, "")
    .trim();
  if (stripped === "") return undefined;
  return stripped.length <= ANALYST_CONTEXT_MAX_CHARS
    ? stripped
    : `${stripped.slice(0, ANALYST_CONTEXT_MAX_CHARS)}… (truncated)`;
}
