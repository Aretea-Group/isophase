import { withoutCitationPrefix } from "./citations.ts";
import { KUSTO_IDENTIFIER, leadingTable } from "./kql-text.ts";

/**
 * What became of one `query_security_data` call (PRD-13 §4.1 D18).
 *
 * The classes come from the maintainer's 64-trace pilot, and the rules below are the ones the pilot
 * was counted with, so a class here and a count in PRD-13 §6 mean the same thing. They are
 * counters on the artifact, never content (ADR 008), and the agent never sees them.
 *
 * Lives in `@soc/contracts` (PRD-15 D1) because three readers apply it: the live run
 * (`InvestigationResult.queryOutcomes`, and the harness's `query_step` trace event),
 * `scripts/query-outcomes.ts` over traces, and the console's data layer over traces written before
 * `query_step` existed. One function serves all three, and it reads only what a trace records — the query text,
 * whether the tool errored, and the text the model received — so the two can never count the same
 * run differently (AC17).
 */
export const QUERY_OUTCOME_CLASSES = [
  "ok",
  "zero_rows",
  "truncated",
  "no_time_column",
  "unknown_column",
  "unknown_table",
  "wildcard_argument",
  "reserved_word",
  "syntax",
  "tool_argument",
  "refused",
  "timeout",
  "throttled",
  "other",
] as const;

export type QueryOutcomeClass = (typeof QUERY_OUTCOME_CLASSES)[number];

/** The classes that are not failures. `zero_rows` and `truncated` are tracked, not failed (D18). */
export const SUCCESS_CLASSES: ReadonlySet<QueryOutcomeClass> = new Set([
  "ok",
  "zero_rows",
  "truncated",
]);

export function isFailure(outcome: QueryOutcomeClass): boolean {
  return !SUCCESS_CLASSES.has(outcome);
}

/**
 * The marker D20's column repair appends. Classification reads the engine's message *before* it,
 * so a repaired error and the same error from a pre-PRD trace classify identically.
 */
export const COLUMN_REPAIR_MARKER = "\n\nColumns of ";

/** The engine's message alone, with any D20 suffix removed. */
export function engineMessage(text: string): string {
  const at = text.indexOf(COLUMN_REPAIR_MARKER);
  return at === -1 ? text : text.slice(0, at);
}

const RESOLVE =
  /Failed to resolve (?:scalar|column or scalar|table or column|table|column) expression named '([^']*)'/i;
const TIME_COLUMNS = new Set(["TimeGenerated", "Timestamp"]);

/**
 * Words the pilot saw the model use as names, which the engine then refused to parse.
 *
 * Only for the "could not be parsed at '<keyword>'" wording; "needs to be bracketed" is the engine
 * naming a reserved word itself and needs no list.
 */
const RESERVED_WORDS = new Set([
  "first",
  "last",
  "and",
  "or",
  "not",
  "in",
  "by",
  "on",
  "of",
  "with",
  "as",
  "to",
  "kind",
  "between",
  "has",
  "contains",
  "where",
  "project",
  "extend",
  "summarize",
  "take",
  "limit",
  "top",
  "order",
  "sort",
  "join",
  "union",
  "let",
  "set",
  "range",
  "step",
  "from",
  "title",
  "table",
  "database",
  "cluster",
  "typeof",
  "true",
  "false",
  "null",
]);

/** `tostring(*)`, `where * has …`, `project A, *` — `*` where an expression is expected. */
const WILDCARD_ARGUMENT = /\(\s*\*\s*\)|\bwhere\s+\*|,\s*\*\s*(?:$|[|,)\n])/im;

const PARSE_ERROR =
  /\bSYN\d{4}\b|\bSEM0\d{3}\b|syntax error|could not be parsed|Missing expression|Unexpected token|expected/i;

/** A message from this repository's own tool layer or Pi, not the engine. */
const TOOL_ARGUMENT = /Validation failed for tool|Unknown or inactive security source/;

/** ADR 015's egress refusal and every connector's control-command refusal. */
const REFUSED =
  /is not permitted: it makes the backend reach an outside endpoint|Control commands are not permitted/;

const THROTTLED = /\b429\b|TooManyRequests|rate[_ ]limit|throttl/i;
const TIMEOUT = /timed out|TimeoutError|The operation was aborted|\baborted\b/i;

export interface QueryCall {
  /** The query text as the model wrote it. Absent when the call never carried one. */
  query: string | undefined;
  /** Whether the tool result was an error. */
  isError: boolean;
  /** The text the model received: the error message, or the serialised result. */
  text: string;
}

/** Classify a failed call by the engine's message and the query that produced it. */
function classifyError(query: string, rawText: string): QueryOutcomeClass {
  const text = engineMessage(rawText);
  if (TOOL_ARGUMENT.test(text)) return "tool_argument";
  if (REFUSED.test(text)) return "refused";

  const resolved = RESOLVE.exec(text);
  if (resolved !== null) {
    const name = resolved[1] ?? "";
    if (TIME_COLUMNS.has(name)) return "no_time_column";
    if (!KUSTO_IDENTIFIER.test(name)) return "syntax";
    if (name === leadingTable(query)) return "unknown_table";
    return "unknown_column";
  }

  if (/\bSEM0206\b|Missing expression/i.test(text) && WILDCARD_ARGUMENT.test(query)) {
    return "wildcard_argument";
  }
  if (/needs to be bracketed/i.test(text)) return "reserved_word";
  const parsedAt = /could not be parsed at '([^']*)'/i.exec(text);
  if (parsedAt !== null && RESERVED_WORDS.has((parsedAt[1] ?? "").toLowerCase())) {
    return "reserved_word";
  }
  if (PARSE_ERROR.test(text)) return "syntax";
  if (THROTTLED.test(text)) return "throttled";
  if (TIMEOUT.test(text)) return "timeout";
  return "other";
}

/** The JSON prefix of a result the tool returned, before any truncation notice. */
function resultTable(
  text: string,
): { rows: unknown[][]; truncated: boolean; noticed: boolean } | undefined {
  // A citation prefix (PRD-15 D11) is stripped first, so a prefixed result classifies exactly as
  // the same result did before ids existed (AC9).
  const body = withoutCitationPrefix(text);
  const notice = body.indexOf("\n\nNOTE: this result was too large");
  const json = notice === -1 ? body : body.slice(0, notice);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const record = parsed as {
    tables?: { rows?: unknown }[];
    truncation?: { truncated?: unknown };
  };
  const rows = record.tables?.[0]?.rows;
  return {
    rows: Array.isArray(rows) ? (rows as unknown[][]) : [],
    truncated: record.truncation?.truncated === true,
    noticed: notice !== -1,
  };
}

/**
 * Whether the query's final aggregation has no `by` — the shape that returns one row even when
 * nothing matched. Comments and strings are not blanked: a stray `by` there only makes the check
 * more conservative, so a zero row is then counted `ok`, never a real result counted empty.
 */
function aggregatesWithoutBy(query: string): boolean {
  const stages = query.split("|").map((stage) => stage.trim());
  const last = stages.findLast((stage) => /^(?:summarize|count)\b/i.test(stage));
  if (last === undefined) return false;
  return !/\bby\b/i.test(last);
}

/**
 * A cell that says "nothing matched".
 *
 * `[]` and `{}` joined the list in PRD-15 Phase 1. A `summarize count(), make_set(x)` that matched
 * nothing returns `[0, [], null]`, and with only scalars counted that row was classed `ok`, so the
 * console showed an empty check as a hit: measured over the 3,536 stored query steps, 349 moved
 * from `ok` to `zero_rows`, 30% of every empty result. Both are success classes, so no failure
 * count moves (PRD-15 D4).
 */
function isEmptyCell(value: unknown): boolean {
  if (value === 0 || value === null || value === "" || value === "0") return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && Object.keys(value).length === 0;
}

/** Classify one `query_security_data` call (D18). */
export function classifyQueryOutcome(call: QueryCall): QueryOutcomeClass {
  const query = call.query ?? "";
  if (call.isError) return classifyError(query, call.text);

  const table = resultTable(call.text);
  if (table === undefined) return "other";
  if (table.truncated || table.noticed) return "truncated";
  if (table.rows.length === 0) return "zero_rows";
  const [only] = table.rows;
  if (
    table.rows.length === 1 &&
    Array.isArray(only) &&
    only.length > 0 &&
    only.every(isEmptyCell) &&
    aggregatesWithoutBy(query)
  ) {
    return "zero_rows";
  }
  return "ok";
}

/** The query argument, under today's name or the pre-`574f66c` one (D18). */
export function queryArgument(args: unknown): string | undefined {
  if (args === null || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  const value = record["query"] ?? record["kql"];
  return typeof value === "string" ? value : undefined;
}

/** The unresolved name in an engine message, when the message has one. */
export function unresolvedName(text: string): string | undefined {
  return RESOLVE.exec(engineMessage(text))?.[1];
}

/** A zeroed counter over every class, so "none" and "not recorded" stay different facts. */
export function emptyOutcomeCounts(): Record<QueryOutcomeClass, number> {
  return Object.fromEntries(QUERY_OUTCOME_CLASSES.map((name) => [name, 0])) as Record<
    QueryOutcomeClass,
    number
  >;
}
