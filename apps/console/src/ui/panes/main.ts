import { isFailure } from "@soc/contracts";

import type { RunArtifact } from "../../data/runs.ts";
import type { Aggregate, RunTotals } from "../../data/stats.ts";
import type { ConsoleEnv } from "../../env.ts";
import type { ActivityRow } from "../../view/activity.ts";
import { DATA_SOURCES, toConfigRows } from "../../view/config.ts";
import {
  chars,
  clockTime,
  cost,
  duration,
  pad,
  prose,
  plural,
  tokens,
  truncate,
  wrap,
  type Line,
} from "../../view/format.ts";

/*
 * The verdict, progress, Activity and Stream bodies that lived here were replaced by the Case and
 * Investigation tabs (PRD-15 D2, §8), whose view models are `view/case.ts` and
 * `view/investigation.ts`. What remains is the call detail and the configuration screen.
 */

/**
 * One cell of the configuration table, with a column of its own kept clear.
 *
 * `pad` fills to exactly its width, so a value the length of its column touched the next one:
 * `total spend, all ru…$0.053` read as a single token rather than as a label and a figure.
 */
function cell(text: string, width: number): string {
  return pad(truncate(text, width - 1), width);
}

/**
 * One call's arguments as written — the exact source query, unwrapped from its JSON envelope.
 *
 * Shared by the detail pane and `y`, so what gets copied is character-for-character what is on
 * screen rather than a second rendering of it.
 */
export function callArgsText(row: ActivityRow): string {
  if (row.kind !== "call") return "";
  const args = row.call.args;
  return typeof args === "object" &&
    args !== null &&
    "query" in args &&
    typeof args.query === "string"
    ? args.query
    : (JSON.stringify(args, undefined, 2) ?? "");
}

/**
 * The call's outcome, in the words the Investigation row used (PRD-15 D4): `empty`, `truncated`,
 * `failed · <class>` or `ok`, so the detail never contradicts the row it opened from.
 */
function outcomeLine(row: Extract<ActivityRow, { kind: "call" }>): Line {
  const outcome = row.call.outcome;
  const [word, tone]: [string, "failed" | "ok" | "inconclusive"] =
    outcome === undefined
      ? row.isError
        ? ["ERROR", "failed"]
        : ["ok", "ok"]
      : outcome === "zero_rows"
        ? ["empty", "inconclusive"]
        : outcome === "truncated"
          ? ["truncated", "inconclusive"]
          : isFailure(outcome)
            ? [`failed · ${outcome}`, "failed"]
            : ["ok", "ok"];
  return [
    { text: ` ${word}`, tone },
    { text: ` · ${chars(row.call.resultChars)}`, tone: "dim" },
  ];
}

/** The full arguments of one call — the exact source query as the agent wrote it (PRD-3 §8.3). */
export function callDetail(row: ActivityRow, width: number): Line[] {
  if (row.kind !== "call") return [];
  const lines: Line[] = [
    [{ text: ` ${row.toolName}`, tone: "heading", bold: true }],
    [{ text: ` ${row.call.toolCallId.slice(0, 24)}…  ${clockTime(row.call.at)}`, tone: "dim" }],
    outcomeLine(row),
    "",
    [{ text: " ARGUMENTS", tone: "heading", bold: true }],
  ];
  const text = callArgsText(row);
  for (const line of String(text).split("\n")) {
    lines.push(...wrap(line, width - 2).map((l): Line => [{ text: ` ${l}`, tone: "accent" }]));
  }
  lines.push("", [
    {
      text: ` RESULT — first ${chars(row.call.resultPreview?.length)} of ${chars(row.call.resultChars)}`,
      tone: "heading",
      bold: true,
    },
  ]);
  for (const line of (row.call.resultPreview ?? "").split("\n").slice(0, 40)) {
    lines.push(` ${truncate(line, width - 2)}`);
  }
  return lines;
}

export function configBody(
  run: RunArtifact | undefined,
  env: ConsoleEnv,
  aggregate: Aggregate | undefined,
  totals: RunTotals | undefined,
  width: number,
): Line[] {
  /**
   * Three columns that share the pane, rather than two fixed ones and whatever is left.
   *
   * The label was pinned at 26 and THIS RUN at 30, so CURRENT ENV got `width - 58` — twelve
   * characters at a 120-column terminal. `openai / gpt-5.6-terra` arrived as `openai / gp…` and
   * the sentinel URL as `http://loca…`, while the label column carried slack and the pane had
   * empty space to the right of both. The two value columns hold the same kind of thing and are
   * read against each other, so they get the same width.
   */
  const labelWidth = Math.min(26, Math.max(22, Math.round(width * 0.24)));
  const valueWidth = Math.max(10, Math.floor((width - labelWidth - 2) / 2));

  const lines: Line[] = [
    "",
    [
      { text: `  ${pad("", labelWidth)}` },
      {
        text: cell(`THIS RUN  ${run?.runId.slice(0, 8) ?? "—"}`, valueWidth),
        tone: "heading",
        bold: true,
      },
      { text: "CURRENT ENV", tone: "heading", bold: true },
    ],
  ];
  for (const row of toConfigRows(run, env)) {
    // Values are truncated rather than left to soft-wrap: an over-long one wrapped to column 0 and
    // read as a broken row rather than as a long one.
    lines.push([
      { text: `  ${cell(row.label, labelWidth)}`, tone: "label" },
      { text: cell(row.thisRun, valueWidth) },
      { text: truncate(row.currentEnv, valueWidth), tone: "dim" },
    ]);
  }

  lines.push("", [{ text: "  DATA SOURCES", tone: "heading", bold: true }]);
  for (const source of DATA_SOURCES) {
    lines.push([
      { text: `  ${cell(source.label, labelWidth)}`, tone: "label" },
      { text: truncate(source.detail, Math.max(8, width - labelWidth - 4)) },
    ]);
  }

  if (totals !== undefined) {
    lines.push("", [{ text: "  THIS RUN", tone: "heading", bold: true }]);
    lines.push(
      `  ${cell("tokens", labelWidth)}${tokens(totals.tokens)}${totals.partial ? `  partial — ${totals.tracedAlerts} of ${totals.totalAlerts} alerts traced` : ""}`,
    );
    lines.push(`  ${cell("cost", labelWidth)}${cost(totals.cost)}`);
  }

  lines.push("", [
    { text: "  TOKENS & COST", tone: "heading", bold: true },
    {
      text:
        aggregate === undefined
          ? ""
          : `   over ${plural(aggregate.traced, "traced investigation")} of ${aggregate.total}`,
      tone: "label",
    },
  ]);
  if (aggregate?.tokens !== undefined) {
    lines.push(
      `  ${cell("billed tokens / inv", labelWidth)}avg ${pad(tokens(Math.round(aggregate.tokens.avg)), 10)}min ${pad(tokens(aggregate.tokens.min), 10)}max ${tokens(aggregate.tokens.max)}`,
    );
  }
  if (aggregate?.cost !== undefined) {
    lines.push(
      `  ${cell("cost / inv", labelWidth)}avg ${pad(cost(aggregate.cost.avg), 10)}min ${pad(cost(aggregate.cost.min), 10)}max ${cost(aggregate.cost.max)}`,
    );
  }
  if (aggregate?.turns !== undefined) {
    lines.push(
      `  ${cell("turns / inv", labelWidth)}avg ${pad(aggregate.turns.avg.toFixed(1), 10)}min ${pad(String(aggregate.turns.min), 10)}max ${aggregate.turns.max}`,
    );
  }
  if (aggregate?.calls !== undefined) {
    lines.push(
      `  ${cell("tool calls / inv", labelWidth)}avg ${pad(aggregate.calls.avg.toFixed(1), 10)}min ${pad(String(aggregate.calls.min), 10)}max ${aggregate.calls.max}`,
    );
  }
  if (aggregate !== undefined) {
    lines.push(`  ${cell("total spend, all runs", labelWidth)}${cost(aggregate.totalSpend)}`);
    const untraced = aggregate.total - aggregate.traced;
    if (untraced > 0) {
      lines.push(
        ...prose(
          `! ${plural(untraced, "investigation")} have no transcript, so their tokens are not ` +
            "counted here. INVESTIGATOR_TRACE was off when they ran.",
          width,
          "inconclusive",
        ),
      );
    }
    if (!aggregate.complete) lines.push("  … still indexing transcripts; figures are partial");
  }
  lines.push(
    "",
    `  ${duration(env.INVESTIGATOR_TIMEOUT_MS)} per-alert ceiling · ${env.INVESTIGATOR_MAX_TURNS} turn ceiling`,
  );
  return lines;
}
