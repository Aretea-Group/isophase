/**
 * The Investigation tab: every call the agent made, as a check (PRD-15 D4).
 *
 * One call per step, on two lines. Line 1 says which step, which source and what came back; line 2
 * says what it asked — the agent's `purpose`, or for older traces a digest of the query. Turns,
 * tokens and cost move to one footer line, so no step row carries a cost.
 */
import { assessmentOf, isFailure, queryArgument } from "@soc/contracts";

import type { ToolCall, TraceIndex } from "../data/trace-index.ts";
import type { ActivityRow } from "./activity.ts";
import { leadingTable } from "./activity.ts";
import { digestLine } from "./digest.ts";
import {
  chars,
  clockTime,
  cost,
  duration,
  plural,
  tokens,
  truncate,
  wrap,
  type Line,
  type Span,
} from "./format.ts";

/** Line 2's indent: the step number and citation id columns. */
const ASKED_INDENT = 10;
const SOURCE_WIDTH = 22;

/**
 * Lines a turn's reasoning may take before it is cut with `…`.
 *
 * It was one line (PRD-15 D2), and on a narrow pane that left a few words of each thought. Wrapped
 * in full it would bury the steps: across the live-test runs the median thought is 450 characters
 * and the longest 2,855. Three lines carry the gist; the Raw tab has every word.
 */
const REASONING_LINES = 3;

export interface InvestigationView {
  lines: Line[];
  /** One entry per selectable step, in order. */
  steps: ToolCall[];
  /** The line each step starts on, so a selection can be scrolled into view. */
  stepLine: number[];
}

export interface InvestigationInput {
  index: TraceIndex;
  width: number;
  selected: number;
  /** The alert's UTC day, for the digest's window (§4.3). */
  alertDay?: number;
  /** Citation ids the submitted summary resolved; ● appears only once the run has submitted. */
  cited: ReadonlySet<string>;
  submitted: boolean;
  /**
   * Whether a call's query is KQL. The digest reads KQL only; a FixtureQL or other query shows as
   * its raw text (D4). Calls with no recorded language are read as KQL, the corpus's language.
   */
  isKql?: (call: ToolCall) => boolean;
}

function args(call: ToolCall): Record<string, unknown> {
  return typeof call.args === "object" && call.args !== null
    ? (call.args as Record<string, unknown>)
    : {};
}

/** Where a call read from: the query's leading table, or the tool's own subject. */
function sourceOf(call: ToolCall, kql: boolean): string {
  switch (call.toolName) {
    case "query_security_data": {
      // `queryArgument` reads today's `query` and the pre-PRD-13 `kql` alike.
      const query = queryArgument(call.args);
      return query === undefined || !kql ? "query" : (leadingTable(query) ?? "query");
    }
    case "get_security_schema":
      return "get_security_schema";
    default:
      return call.toolName;
  }
}

/** Outcome class plus row count, or `running` while the call is in flight. */
function outcomeSpans(call: ToolCall): Span[] {
  if (call.endedAt === undefined) return [{ text: "running", tone: "running" }];
  if (call.toolName === "query_security_data") {
    const outcome = call.outcome ?? (call.isError === true ? "other" : "ok");
    if (isFailure(outcome)) {
      return [
        { text: "failed", tone: "failed" },
        { text: ` · ${outcome}`, tone: "dim" },
      ];
    }
    const rows = call.rows === undefined ? "" : ` · ${plural(call.rows, "row")}`;
    // An empty aggregate returns one row of zeros; what matched is nothing, so that is the count.
    if (outcome === "zero_rows")
      return [
        { text: "empty", tone: "inconclusive" },
        { text: " · 0 rows", tone: "dim" },
      ];
    if (outcome === "truncated")
      return [
        { text: "truncated", tone: "inconclusive" },
        { text: rows, tone: "dim" },
      ];
    return [
      { text: "ok", tone: "ok" },
      { text: rows, tone: "dim" },
    ];
  }
  if (call.isError === true) return [{ text: "failed", tone: "failed" }];
  const tables = args(call)["tables"];
  if (call.toolName === "get_security_schema" && Array.isArray(tables)) {
    return [
      { text: "ok", tone: "ok" },
      { text: ` · ${plural(tables.length, "table")}`, tone: "dim" },
    ];
  }
  return [
    { text: "ok", tone: "ok" },
    { text: ` · ${chars(call.resultChars)}`, tone: "dim" },
  ];
}

/** What the step asked (line 2). */
export function askedLine(call: ToolCall, width: number, alertDay?: number, kql = true): string {
  const a = args(call);
  if (typeof a["purpose"] === "string") return truncate(a["purpose"], width);
  switch (call.toolName) {
    case "query_security_data": {
      const query = queryArgument(call.args);
      if (query === undefined) return "";
      return kql ? digestLine(query, width, alertDay) : truncate(query, width);
    }
    case "get_security_schema": {
      const tables = a["tables"];
      return Array.isArray(tables) ? truncate(tables.join(", "), width) : "";
    }
    case "web_search":
      return typeof a["query"] === "string" ? truncate(`search: ${a["query"]}`, width) : "";
    case "web_fetch":
      return typeof a["url"] === "string" ? truncate(`fetch: ${a["url"]}`, width) : "";
    default:
      return truncate(JSON.stringify(a), width);
  }
}

/** The first validation complaint in a rejected submission, e.g. `whatHappened: must not have …`. */
function rejectionReason(text: string, width: number): string {
  const complaint = /^\s*-\s*(.+)$/m.exec(text)?.[1] ?? text.split("\n")[0] ?? "";
  return truncate(complaint.trim(), width);
}

/** The submit step's line: `submitted — <D9 label>`. No percentage (D6). */
function submittedLabel(call: ToolCall): string {
  const a = args(call);
  return typeof a["tpPercent"] === "number"
    ? assessmentOf(
        a["tpPercent"],
        typeof a["benignBasis"] === "string" ? a["benignBasis"] : undefined,
      ).label
    : "—";
}

export function toInvestigationView(input: InvestigationInput): InvestigationView {
  const { index, width, selected } = input;
  const lines: Line[] = [];
  const steps: ToolCall[] = [];
  const stepLine: number[] = [];
  const turns = new Map(index.turns.map((turn) => [turn.index, turn]));
  let lastTurn: number | undefined;

  for (const call of index.toolCalls) {
    if (call.turn !== lastTurn) {
      lastTurn = call.turn;
      const reasoning = turns.get(call.turn)?.thinkingPreview;
      const head = ` ┄ turn ${call.turn}`;
      if (reasoning === undefined) lines.push([{ text: head, tone: "dim" }]);
      else {
        // Continuation lines hang under the first word, so the turn number stays the left edge.
        const hang = head.length + 3;
        // `wrap` returns nothing at width ≤ 0, which would drop the turn header with it.
        const wrapped = wrap(
          reasoning.replaceAll("**", "").replaceAll(/\s+/g, " "),
          Math.max(1, width - hang),
        );
        const shown = wrapped.slice(0, REASONING_LINES);
        if (wrapped.length > REASONING_LINES) {
          shown[REASONING_LINES - 1] = truncate(`${shown[REASONING_LINES - 1]} …`, width - hang);
        }
        for (const [at, text] of shown.entries()) {
          lines.push(
            at === 0
              ? [
                  { text: head, tone: "dim" },
                  { text: ` · ${text}`, tone: "dim" },
                ]
              : [{ text: `${" ".repeat(hang)}${text}`, tone: "dim" }],
          );
        }
      }
    }
    const isSelected = steps.length === selected;
    const kql = input.isKql?.(call) ?? true;
    const bg = isSelected ? ("band" as const) : undefined;
    stepLine.push(lines.length);
    steps.push(call);
    const marker: Span = { text: isSelected ? "▶" : " ", tone: "accent", bg };
    const seq: Span = { text: String(call.seq).padStart(2), tone: "dim", bg };

    if (call.toolName === "submit_investigation") {
      // A submission the tool or Pi rejected is not the call: it says so, and why, rather than
      // repeating the label of an assessment that was never recorded.
      if (call.isError === true) {
        lines.push(
          pad(
            [
              marker,
              seq,
              { text: " ".repeat(7), bg },
              { text: "submission rejected", tone: "failed", bg },
            ],
            width,
            bg,
          ),
          pad(
            [
              { text: " ".repeat(ASKED_INDENT), bg },
              {
                text: rejectionReason(call.resultPreview ?? "", width - ASKED_INDENT),
                tone: "label",
                bg,
              },
            ],
            width,
            bg,
          ),
        );
        continue;
      }
      lines.push(
        pad(
          [
            marker,
            seq,
            { text: " ".repeat(7), bg },
            { text: "submitted — ", bg },
            { text: submittedLabel(call), tone: "heading", bold: true, bg },
          ],
          width,
          bg,
        ),
      );
      continue;
    }
    const id = call.citationId ?? "";
    const citedMark =
      input.submitted && call.citationId !== undefined && input.cited.has(call.citationId);
    const line1: Span[] = [
      marker,
      seq,
      { text: "  ", bg },
      { text: id.padEnd(4), tone: "accent", bg },
      { text: "  ", bg },
      {
        text: truncate(sourceOf(call, kql), SOURCE_WIDTH - 1).padEnd(SOURCE_WIDTH),
        tone: call.toolName === "query_security_data" ? undefined : "label",
        bg,
      },
      ...outcomeSpans(call).map((span) => Object.assign(span, { bg })),
    ];
    const used = line1.reduce((sum, span) => sum + span.text.length, 0);
    if (citedMark)
      line1.push(
        { text: " ".repeat(Math.max(1, width - used - 1)), bg },
        { text: "●", tone: "accent", bg },
      );
    lines.push(pad(line1, width, bg));
    const asked = askedLine(call, width - ASKED_INDENT, input.alertDay, kql);
    lines.push(
      pad(
        [
          { text: " ".repeat(ASKED_INDENT), bg },
          {
            text: asked,
            tone: typeof args(call)["purpose"] === "string" ? undefined : "label",
            bg,
          },
        ],
        width,
        bg,
      ),
    );
  }

  const failed = index.toolCalls.filter((call) =>
    call.toolName === "query_security_data" && call.outcome !== undefined
      ? isFailure(call.outcome)
      : call.isError === true,
  ).length;
  const elapsed =
    index.startedAt === undefined || index.endedAt === undefined
      ? undefined
      : Date.parse(index.endedAt) - Date.parse(index.startedAt);
  lines.push([
    {
      text: ` ${plural(index.turns.length, "turn")} · ${plural(index.toolCalls.length, "call")} · `,
      tone: "dim",
    },
    { text: `${failed} failed`, tone: failed > 0 ? "failed" : "dim" },
    {
      text: ` · ${tokens(index.totals.totalTokens)} tokens · ${cost(index.totals.cost)} · ${duration(elapsed)}${index.complete ? "" : ` · since ${clockTime(index.startedAt)}`}`,
      tone: "dim",
    },
  ]);
  if (index.unparsed > 0) {
    lines.push([
      {
        text: ` ! ${plural(index.unparsed, "line")} of this transcript were not understood`,
        tone: "inconclusive",
      },
    ]);
  }
  return { lines, steps, stepLine };
}

function pad(spans: Span[], width: number, bg: Span["bg"]): Line {
  if (bg === undefined) return spans;
  const used = spans.reduce((sum, span) => sum + span.text.length, 0);
  return [...spans, { text: " ".repeat(Math.max(0, width - used)), bg }];
}

/** The existing call detail takes an activity row; this is the one it needs for a step. */
export function stepActivityRow(call: ToolCall): ActivityRow {
  return {
    kind: "call",
    seq: call.seq,
    at: clockTime(call.at),
    toolName: call.toolName,
    summary: "",
    size: chars(call.resultChars),
    isError: call.isError === true,
    call,
  };
}
