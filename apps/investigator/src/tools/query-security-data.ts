import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type { QueryResponse } from "@soc/contracts";

import type { CitationRegistry } from "./citations.ts";
import { columnRepair } from "./repairs.ts";
import {
  offersSource,
  requestedSource,
  resolveToolSource,
  sourceParameter,
  type SecurityToolSources,
} from "./source-routing.ts";

/**
 * The question a query answers, in the agent's words (PRD-15 D8).
 *
 * Required, so every Investigation step reads as a check rather than as raw query text. Capped at
 * 58 characters — the width of the step's second line — so it never wraps there (D5). A missing
 * one costs a correctable `tool_argument` error, the class the harm check gates on.
 */
export const PURPOSE_MAX_CHARS = 58;
const purpose = Type.String({
  minLength: 1,
  maxLength: PURPOSE_MAX_CHARS,
  description:
    "The question this query answers, in plain words, for the analyst reading your steps (at most 58 characters).",
});

export function querySecurityDataParameters(description: string, sourceIds: readonly string[]) {
  const query = Type.String({ minLength: 1, description });
  return offersSource(sourceIds)
    ? Type.Object(
        { query, purpose, source: sourceParameter(sourceIds) },
        { additionalProperties: false },
      )
    : Type.Object({ query, purpose }, { additionalProperties: false });
}

/** Default character budget for one query result. Roughly 10k tokens. */
export const DEFAULT_RESULT_MAX_CHARS = 40_000;

export interface FittedResult {
  text: string;
  keptRows: number;
  totalRows: number;
}

/**
 * Serialise a query result within a character budget.
 *
 * Two things are going on, and only one of them is a judgement call.
 *
 * Compact serialisation is free: pretty-printing a positional row array puts every scalar on its
 * own indented line and roughly doubles the payload for no added meaning.
 *
 * The row budget is a genuine guardrail, and ADR 002 requires one ("result-size limits"). Measured
 * against this environment, `OfficeActivity_CL | take 500` serialises to ~187k tokens pretty and
 * ~88k compact — a single query that exceeds the model's per-minute budget outright.
 *
 * Rows are dropped from the tail and the drop is reported. That keeps PRD-2 §11 intact: nothing
 * here decides which rows are interesting, summarises them, or extracts evidence — it reports how
 * much did not fit and hands the problem back to the model, which can aggregate or project
 * narrower. Silently truncating would be the harmful version, because the model would reason over
 * a partial result believing it was whole.
 */
export function fitResultToBudget(result: QueryResponse, maxChars: number): FittedResult {
  const compact = JSON.stringify(result);
  const table = result.tables[0];
  const totalRows = table?.rows.length ?? 0;

  if (compact.length <= maxChars || !table || totalRows === 0) {
    return { text: compact, keptRows: totalRows, totalRows };
  }

  // Binary search the largest row count that fits, so wide and narrow tables both land close to
  // the budget instead of one of them being punished by a fixed guess.
  let low = 0;
  let high = totalRows;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = { ...result, tables: [{ ...table, rows: table.rows.slice(0, mid) }] };
    if (JSON.stringify(candidate).length <= maxChars) low = mid;
    else high = mid - 1;
  }

  const kept = { ...result, tables: [{ ...table, rows: table.rows.slice(0, low) }] };
  const notice =
    `\n\nNOTE: this result was too large to return in full (${compact.length} characters, limit ${maxChars}). ` +
    `Showing the first ${low} of ${totalRows} rows. The rows are not a sample — they are simply the first ones. ` +
    `To see the whole picture, ask a narrower or aggregated query.`;

  return { text: JSON.stringify(kept) + notice, keptRows: low, totalRows };
}

/**
 * Arbitrary read-only source query against the security telemetry (PRD-2 §11, ADR 010 §3).
 *
 * The result is handed back uninterpreted: no summarisation, no evidence extraction, no semantic
 * normalisation. Understanding the rows is the model's job, and anything this layer chose to
 * emphasise would be an investigation playbook smuggled in through formatting.
 *
 * Failures are thrown rather than returned as content, which is how pi-agent-core wants tool errors
 * reported. The connector's actionable native diagnostic propagates unedited so the model can repair
 * its own query. One thing may follow it (PRD-13 D20, ADR 016 §6, `AGENTS.md` §10): when the engine
 * could not resolve a column, the leading table's real columns from the schema the source itself
 * reported, closest to the unresolved name first. The diagnostic is never rewritten, and the query
 * is never repaired here — the model does that, now with the facts in front of it.
 */
/** Stable name and label; selected profile supplies description and `{ query }` help text. */
export const QUERY_SECURITY_DATA = {
  name: "query_security_data",
  label: "Query security data",
} as const;

export function createQuerySecurityDataTool(
  sources: SecurityToolSources,
  description: string,
  parameterDescription: string,
  maxChars: number = DEFAULT_RESULT_MAX_CHARS,
  citations?: CitationRegistry,
): AgentTool<ReturnType<typeof querySecurityDataParameters>> {
  const parameters = querySecurityDataParameters(parameterDescription, [...sources.sources.keys()]);
  return {
    ...QUERY_SECURITY_DATA,
    description,
    parameters,
    execute: async (toolCallId, params) => {
      const { id, source } = resolveToolSource(
        sources,
        requestedSource(params),
        QUERY_SECURITY_DATA.name,
      );
      let result: QueryResponse;
      try {
        result = await source.client.query(params.query);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const repaired = columnRepair(message, params.query, source.tables);
        if (repaired === undefined) throw error;
        throw new Error(repaired, { cause: error });
      }
      const fitted = fitResultToBudget(result, maxChars);
      // The id leads the result (PRD-15 D11). Issued here, synchronously, as the call settles.
      const prefix =
        citations?.issueQuery(toolCallId, params.query, params.purpose, id, fitted.text) ?? "";

      return {
        content: [{ type: "text", text: `${prefix}${fitted.text}` }],
        details: {
          query: params.query,
          purpose: params.purpose,
          source: id,
          truncation: result.truncation,
          keptRows: fitted.keptRows,
          totalRows: fitted.totalRows,
        },
      };
    },
  };
}
