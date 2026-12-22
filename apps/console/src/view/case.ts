/**
 * The Case tab: what the agent concluded, why, what it found, what it did (PRD-15 D3, D17).
 *
 * A pure view model. It decides every row's words, widths and tones; `ui/` only draws them. The
 * layout is built for a 68-column usable width — a 12-column label gutter and a 56-column text
 * column — and every clamp, cap and fallback below is the one D3, D5 and D17 fix.
 *
 * It never shows a likelihood or `impact` (D6): the call is the D9 label, and the analyst reads the
 * reasoning behind it.
 */
import {
  assessmentOf,
  ENTITY_ROLE_ORDER,
  entityRole,
  citationIds,
  isFailure,
  checkCounts,
  coverageText,
  lookedAtBySource,
  type LookedAtSource,
  queryArgument,
  stripCitations,
  type Lean,
  type QueryOutcomeClass,
} from "@soc/contracts";

import type { CitedQuery, RunResult } from "../data/runs.ts";
import type { ToolCall, TraceIndex } from "../data/trace-index.ts";
import { summariseArgs } from "./activity.ts";
import { alertLines, type AlertFacts } from "./alert.ts";
import { alertDayOf, digestLine, digestOf, formatWindow, stringLiterals } from "./digest.ts";
import {
  incidentTime,
  lineText,
  plural,
  truncate,
  wrap,
  type Line,
  type Span,
  type Tone,
} from "./format.ts";

/** The label gutter (D3). */
export const GUTTER = 12;
/** The indent every Case line starts with; the selection bar sits in it. */
const INDENT = 2;
/** A Would flip observation's cap, and the status column beside it (D5). */
const EXPECT_WIDTH = 36;
const STATUS_WIDTH = 16;
/** Entity values are shortened in the middle past this (D3, D5). */
const ENTITY_WIDTH = 36;
/** Not-queried values are shortened to this, so at least one always fits (D17). */
const NOT_QUERIED_WIDTH = 32;
/** Entity kinds whose values are product names, never query literals (D17). */
const UNNAMEABLE_KINDS = new Set(["app", "cloud-application", "cloudapplication", "other"]);

/** One selectable row of the Case tab, or a fixed one. */
export interface CaseRow {
  key: string;
  lines: Line[];
  /** Whether ↑/↓ stops here (D2). */
  selectable: boolean;
  /** Whether ⏎ toggles it rather than opening a detail. */
  collapsible?: boolean;
  /** The step ids the row cites, resolved ones first — `g` jumps to the first (D2). */
  cites: string[];
  /** What ⏎ opens: the full text, then each cited query (D2). */
  detail?: Line[];
}

export interface CaseView {
  rows: CaseRow[];
  /** Which way the call leans, for the tab rule's colour (PRD-15 §12 A1). Absent while live. */
  lean?: Lean;
}

export interface CaseInput {
  result: RunResult;
  facts?: AlertFacts;
  index?: TraceIndex;
  /** The run is still being investigated. */
  live: boolean;
  /** Usable width: 68 at 120×32. */
  width: number;
  /** Collapsible sections the analyst has expanded. */
  expanded: ReadonlySet<string>;
  /** Whether a traced call's query is KQL; others count as unparsed windows (D4, D17). */
  isKql?: (call: ToolCall) => boolean;
}

// ---- text helpers -------------------------------------------------------------------------

/** Shorten in the middle, so both ends of a UPN or host stay readable. */
export function elide(value: string, width: number): string {
  if (value.length <= width) return value;
  const head = Math.floor(((width - 1) * 3) / 5);
  return `${value.slice(0, head)}…${value.slice(value.length - (width - 1 - head))}`;
}

function spansWidth(spans: Span[]): number {
  return spans.reduce((sum, span) => sum + span.text.length, 0);
}

/**
 * Word-wrap to at most `maxLines`, leaving `reserve` columns free on the last line.
 *
 * When the text fits but its last line leaves no room for the links, a balanced tail of words
 * moves down rather than the links sitting alone on a line (D3). A clamped text ends on a word
 * with "…".
 */
export function clampText(
  text: string,
  width: number,
  maxLines: number,
  reserve = 0,
): { lines: string[]; clamped: boolean } {
  const lines = wrap(text.replace(/\s+/g, " ").trim(), width).filter((line) => line !== "");
  if (lines.length === 0) return { lines: [""], clamped: false };
  const lastWidth = width - reserve;
  const last = lines.at(-1) ?? "";
  if (lines.length <= maxLines && last.length <= lastWidth) return { lines, clamped: false };
  if (lines.length < maxLines && last.length > lastWidth) {
    const words = last.split(" ");
    const tail: string[] = [];
    while (
      words.length > 1 &&
      [words.at(-1), ...tail].join(" ").length <= lastWidth &&
      tail.join(" ").length < Math.min(lastWidth, last.length) / 2
    ) {
      tail.unshift(words.pop() ?? "");
    }
    return { lines: [...lines.slice(0, -1), words.join(" "), tail.join(" ")], clamped: false };
  }
  const kept = lines.slice(0, maxLines);
  const final = kept.at(-1) ?? "";
  const rest = lines.slice(maxLines - 1).join(" ");
  let cut = rest.slice(0, Math.max(1, lastWidth - 1));
  if (rest.length > lastWidth - 1 && cut.includes(" ")) cut = cut.slice(0, cut.lastIndexOf(" "));
  kept[kept.length - 1] = `${(cut === "" ? final : cut).replace(/[\s,;:]+$/, "")}…`;
  return { lines: kept, clamped: true };
}

function label(text: string, selected: boolean): Span {
  return { text: text.padEnd(GUTTER), tone: selected ? "heading" : "label", bold: selected };
}

const blankGutter: Span = { text: " ".repeat(GUTTER) };

/** A row's lines, with the gutter and the right-aligned link column laid out. */
function laid(width: number, rowLines: Span[][], right?: Span[]): Line[] {
  return rowLines.map((spans, at) => {
    const line: Span[] = [{ text: " ".repeat(INDENT) }, ...spans];
    if (right !== undefined && at === rowLines.length - 1) {
      const gap = INDENT + width - spansWidth(line) - spansWidth(right);
      line.push({ text: " ".repeat(Math.max(1, gap)) }, ...right);
    }
    return line;
  });
}

// ---- citations ---------------------------------------------------------------------------

interface Step {
  id: string;
  call?: ToolCall;
  cited?: CitedQuery;
  outcome?: string;
  kql?: string;
  /** The step was resolved but neither the trace nor `citedQueries` kept it. */
  notKept: boolean;
}

/** Citation ids → what the run kept about each cited step. */
function stepResolver(result: RunResult, index: TraceIndex | undefined): (id: string) => Step {
  const byCitation = new Map<string, ToolCall>();
  for (const call of index?.toolCalls ?? []) {
    if (call.citationId !== undefined) byCitation.set(call.citationId, call);
  }
  const cited = new Map((result.citedQueries ?? []).map((entry) => [entry.id, entry]));
  return (id) => {
    const call = byCitation.get(id);
    const entry = cited.get(id);
    // Only a query call's argument is KQL: a `web_search`'s `query` is a search phrase.
    const query =
      call === undefined || call.toolName !== "query_security_data"
        ? undefined
        : queryArgument(call.args);
    return {
      id,
      ...(call === undefined ? {} : { call }),
      ...(entry === undefined ? {} : { cited: entry }),
      ...((call?.outcome ?? entry?.outcome) === undefined
        ? {}
        : { outcome: call?.outcome ?? entry?.outcome }),
      ...((typeof query === "string" ? query : entry?.kql) === undefined
        ? {}
        : { kql: typeof query === "string" ? query : entry?.kql }),
      notKept: call === undefined && entry === undefined,
    };
  };
}

function outcomeWord(outcome: string | undefined): "empty" | "truncated" | undefined {
  if (outcome === "zero_rows") return "empty";
  if (outcome === "truncated") return "truncated";
  return undefined;
}

/**
 * The link column (D3): plain ids, then ` · ` and each group of empty or truncated ids followed
 * once by its word — `q3 · q4 empty ▸`, or `q6 q11 q12 empty ▸` when every id is empty.
 */
function linkSpans(steps: Step[]): Span[] {
  const plain = steps.filter((step) => outcomeWord(step.outcome) === undefined);
  const spans: Span[] = [];
  for (const [at, step] of plain.entries()) {
    if (at > 0) spans.push({ text: " " });
    spans.push(
      step.notKept
        ? { text: `${step.id} not kept`, tone: "dim" }
        : { text: step.id, tone: "accent" },
    );
  }
  for (const word of ["empty", "truncated"] as const) {
    const group = steps.filter((step) => outcomeWord(step.outcome) === word);
    if (group.length === 0) continue;
    if (spans.length > 0) spans.push({ text: " · ", tone: "dim" });
    spans.push({ text: group.map((step) => step.id).join(" "), tone: "accent" });
    spans.push({ text: ` ${word}`, tone: "dim" });
  }
  spans.push({ text: " ▸", tone: "dim" });
  return spans;
}

// ---- the rows ----------------------------------------------------------------------------

/** The call's colour (D3): red, green, amber, and neutral for a call that rests on absence. */
export function leanTone(lean: Lean): Tone {
  switch (lean) {
    case "malicious":
      return "true-positive";
    case "benign":
      return "false-positive";
    case "undetermined":
      return "inconclusive";
    case "absence":
      return "heading";
  }
}

/**
 * The rule's severity, in body text.
 *
 * It was in severity colour, bold — so under a True positive two red words of different meaning
 * sat a few lines apart. In the Case tab red is the call or a failure.
 */
function severityWord(facts: AlertFacts | undefined): Span {
  const tag = facts?.severityTag.trim() ?? "";
  return { text: tag === "" ? "—" : tag, ...(tag === "" ? { tone: "dim" as const } : {}) };
}

/** Line 2 of the Alert row: severity, start time, tactic and technique; the tactic drops first. */
function alertLine2(result: RunResult, facts: AlertFacts | undefined, width: number): Span[] {
  const start = result.alert?.startTimeUtc ?? result.alert?.timeGenerated;
  const when = start === undefined ? (facts?.window ?? "—") : incidentTime(start);
  const tactic = facts?.tactics[0] ?? result.alert?.tactics?.[0];
  const technique = facts?.techniques[0] ?? result.alert?.techniques?.[0];
  const head: Span[] = [{ text: "rule severity ", tone: "label" }, severityWord(facts)];
  for (const tail of [
    [tactic, technique].filter((part) => part !== undefined).join(" "),
    technique ?? "",
  ]) {
    const text = ` · ${when}${tail === "" ? "" : ` · ${tail}`}`;
    if (spansWidth(head) + text.length <= width) return [...head, { text }];
  }
  // `truncate` trims, so the separator's leading space goes back on outside it.
  const room = width - spansWidth(head) - 1;
  return room <= 0 ? head : [...head, { text: ` ${truncate(`· ${when}`, room)}` }];
}

interface Entity {
  value: string;
  kind: string;
  /** The agent's role for it; absent on an entity taken from the alert, which has none. */
  role?: string;
  /** An artifact from before PRD-15 §12 A6, read as a role through `entityRole`. */
  state?: string;
}

function entitiesOf(result: RunResult, facts: AlertFacts | undefined): Entity[] {
  const own = result.summary?.entities;
  if (own !== undefined && own.length > 0) return own;
  const alertEntities = (facts?.entities ?? []).filter((entity) => entity.label !== "—");
  if (alertEntities.length > 0) {
    return alertEntities.map((entity) => ({ value: entity.label, kind: entity.type }));
  }
  const compromised = facts?.compromisedEntity ?? result.alert?.compromisedEntity;
  return compromised === undefined ? [] : [{ value: compromised, kind: "asset" }];
}

/** Whether the agent gave the entity a role, or it came from the alert with only a kind. */
const hasRole = (entity: Entity): boolean =>
  entity.role !== undefined || entity.state !== undefined;

/**
 * An entity and the part it played, in label colour — never red (§12 A6).
 *
 * It read "COMPROMISED" in bold red, a verdict the triage had not established and the call above it
 * did not carry. The role is what the logs show, so it is set like a label, not like a finding.
 */
function entitySpans(entity: Entity): Span[] {
  const value = elide(entity.value, ENTITY_WIDTH);
  if (!hasRole(entity)) return [{ text: `${entity.kind} `, tone: "label" }, { text: value }];
  return [{ text: value }, { text: ` ${entityRole(entity)}`, tone: "label" }];
}

function roleRank(entity: Entity): number {
  return hasRole(entity) ? ENTITY_ROLE_ORDER[entityRole(entity)] : ENTITY_ROLE_ORDER.unknown;
}

/** Items packed into at most `maxLines` lines; an overflow ends "+k more" (D3). */
export function pack(
  items: Span[][],
  width: number,
  maxLines: number,
  separator: string,
): Span[][] {
  const build = (count: number): Span[][] => {
    const lines: Span[][] = [[]];
    for (const item of items.slice(0, count)) {
      const current = lines.at(-1) ?? [];
      const add =
        current.length === 0 ? item : [{ text: separator, tone: "dim" as const }, ...item];
      if (spansWidth(current) + spansWidth(add) <= width) current.push(...add);
      else lines.push([...item]);
    }
    return lines;
  };
  const full = build(items.length);
  if (full.length <= maxLines) return full;
  for (let count = items.length - 1; count >= 0; count -= 1) {
    const lines = build(count);
    if (lines.length > maxLines) continue;
    const more = `+${items.length - count} more`;
    const last = lines.at(-1) ?? [];
    if (spansWidth(last) + more.length + (last.length > 0 ? 1 : 0) <= width) {
      last.push({ text: last.length > 0 ? ` ${more}` : more, tone: "dim" });
      return lines;
    }
    if (lines.length < maxLines) return [...lines, [{ text: more, tone: "dim" }]];
  }
  return [[{ text: `+${items.length} more`, tone: "dim" }]];
}

interface LookedAt {
  rows: Span[][];
  detail: Line[];
}

function queryOf(call: ToolCall): string | undefined {
  return queryArgument(call.args);
}

/** A query names an entity when one of its literals, ≥4 characters, contains or is in it (D17). */
function names(literals: string[], value: string): boolean {
  const needle = value.toLowerCase();
  return literals.some((raw) => {
    const literal = raw.toLowerCase();
    return literal.length >= 4 && (literal.includes(needle) || needle.includes(literal));
  });
}

/** Looked at's lines on the Case tab, the "not queried" line included (D3, §12 A7). */
const LOOKED_AT_ROWS = 3;
/** A source's name column, past which a table name is cut. */
const SOURCE_NAME_WIDTH = 22;

/**
 * One source on one line: name, checks, span, then empty, failed and truncated (§12 A7). The span
 * is cut first when the line is too wide, because the counts are what the line is for.
 */
function sourceSpans(coverage: LookedAtSource, nameWidth: number, width: number): Span[] {
  const checks = `  ${plural(coverage.checks, "check")}`;
  // Most telling first: the line drops from the end of this list when it is too wide.
  const parts: { text: string; tone: Tone }[] = [
    ...(coverage.failed > 0
      ? [{ text: `${coverage.failed} failed`, tone: "failed" as const }]
      : []),
    ...(coverage.empty > 0 ? [{ text: `${coverage.empty} empty`, tone: "dim" as const }] : []),
    ...(coverage.truncated > 0
      ? [{ text: `${coverage.truncated} truncated`, tone: "dim" as const }]
      : []),
  ];
  const tailWidth = (kept: typeof parts): number =>
    kept.reduce((sum, part) => sum + 3 + part.text.length, 0);
  // The source's name is what the line is about, so `truncated`, then `empty`, go before it is
  // cut; `failed` stays. The name gives way only when that is still too wide.
  let kept = parts;
  while (kept.length > 1 && nameWidth + checks.length + tailWidth(kept) > width) {
    kept = kept.slice(0, -1);
  }
  const name = Math.max(
    Math.min(nameWidth, 8),
    Math.min(nameWidth, width - checks.length - tailWidth(kept)),
  );
  const head: Span[] = [{ text: truncate(coverage.source, name).padEnd(name) }, { text: checks }];
  // Shown in reading order — empty, failed, truncated — whatever was dropped.
  const tail: Span[] = kept
    .toSorted((a, b) => ORDER.indexOf(wordOf(a.text)) - ORDER.indexOf(wordOf(b.text)))
    .flatMap((part) => [
      { text: " · ", tone: "dim" as const },
      { text: part.text, tone: part.tone },
    ]);
  const room = width - spansWidth(head) - spansWidth(tail) - 3;
  // Whole or not at all: "Nov 1…" says less than nothing, and the detail keeps every span.
  const span: Span[] =
    coverage.span === undefined || coverage.span.length > room
      ? []
      : [{ text: " · ", tone: "dim" }, { text: coverage.span }];
  return [...head, ...span, ...tail];
}

/** The order a source line reads its counts in. */
const ORDER = ["empty", "failed", "truncated"];
const wordOf = (text: string): string => text.split(" ")[1] ?? "";

/** Looked at (D17, §12 A7): each source checked, the run's totals, and any entity no query names. */
function lookedAt(input: CaseInput, entities: Entity[], text: number): LookedAt | undefined {
  const { result, index } = input;
  const alertDay = alertDayOf(result.alert?.startTimeUtc, result.alert?.timeGenerated);
  const queries = (index?.toolCalls ?? []).filter(
    (call) => call.toolName === "query_security_data",
  );
  const rows: Span[][] = [];
  const detail: Line[] = [];

  // Line 1: windows of the steps that did not fail, widest first.
  const sources: {
    kql: string;
    failed: boolean;
    step: string;
    source: string;
    outcome: string;
    running: boolean;
  }[] =
    index === undefined
      ? (result.citedQueries ?? [])
          .filter((entry) => entry.kql !== undefined)
          .map((entry) => ({
            kql: entry.kql ?? "",
            failed: false,
            step: entry.id,
            source: entry.source ?? "",
            outcome: entry.outcome ?? "",
            running: false,
          }))
      : queries.map((call) => ({
          kql: input.isKql?.(call) === false ? "" : (queryOf(call) ?? ""),
          failed: call.outcome !== undefined && isFailure(call.outcome),
          step: String(call.seq),
          // Looked at names a source by the tables its query reads; this is only the fallback
          // for a query it cannot read, and the detail's step table.
          source:
            (call.args as { source?: unknown } | undefined)?.source === undefined
              ? summariseArgs(call, 24, "kql")
              : String((call.args as { source?: unknown }).source),
          // Ended without a class is `other`, as the totals count it; still running has none.
          outcome: call.outcome ?? (call.endedAt === undefined ? "" : "other"),
          running: call.endedAt === undefined,
        }));
  // The run's totals — the trace's own classes first, the artifact's counters otherwise.
  let counts: Record<string, number> | undefined;
  if (index !== undefined && queries.length > 0) {
    counts = {};
    for (const call of queries) {
      const outcome = call.outcome ?? (call.endedAt === undefined ? undefined : "other");
      if (outcome !== undefined) counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
  } else if (result.queryOutcomes !== undefined) {
    counts = result.queryOutcomes;
  }

  // Entities no query names — only with a trace, which holds every query.
  let missing: Entity[] = [];
  if (index !== undefined && queries.length > 0) {
    const literals = queries.flatMap((call) => stringLiterals(queryOf(call) ?? ""));
    missing = entities.filter(
      (entity) =>
        !UNNAMEABLE_KINDS.has(entity.kind.toLowerCase()) && !names(literals, entity.value),
    );
  }

  // One line per source. An untraced run holds only its cited queries, so its source lines are
  // the cited ones and a closing line gives the whole run's totals; the budget is shared.
  // A call still running is not a check yet; an untraced entry with no class is not a failure.
  const coverage = lookedAtBySource(
    sources.flatMap((step) =>
      step.running
        ? []
        : [
            {
              kql: step.kql,
              source: step.source,
              ...(step.outcome === "" ? {} : { outcome: step.outcome }),
            },
          ],
    ),
    alertDay,
  );
  const totals = index === undefined && counts !== undefined ? checkCounts(counts) : undefined;
  const budget = Math.max(
    1,
    LOOKED_AT_ROWS - (missing.length > 0 ? 1 : 0) - (totals === undefined ? 0 : 1),
  );
  const shown = coverage.length > budget ? coverage.slice(0, budget - 1) : coverage;
  const nameWidth = Math.min(
    SOURCE_NAME_WIDTH,
    Math.max(0, ...shown.map((entry) => entry.source.length)),
  );
  for (const entry of shown) rows.push(sourceSpans(entry, nameWidth, text));
  if (coverage.length > shown.length) {
    const rest = coverage.slice(shown.length).map((entry) => entry.source);
    rows.push([
      {
        text: truncate(`+${rest.length} more: ${rest.join(", ")}`, text),
        tone: "dim",
      },
    ]);
  }
  if (totals !== undefined) {
    // The note says the lines above are the cited queries only — whole, or not at all.
    // "in all" only beside source lines it adds up; alone, the totals are the whole row.
    const line = shown.length > 0 ? `${totals} in all` : totals;
    const noted = `${line} — sources from the cited queries`;
    rows.push([
      {
        text: shown.length > 0 && noted.length <= text ? noted : truncate(line, text),
        tone: "dim",
      },
    ]);
  }
  if (missing.length > 0) {
    const prefix: Span[] = [{ text: "not queried: ", tone: "inconclusive" }];
    const packed = pack(
      missing.map((entity) => [{ text: elide(entity.value, NOT_QUERIED_WIDTH) }]),
      text - spansWidth(prefix),
      1,
      ", ",
    );
    rows.push([...prefix, ...(packed[0] ?? [])]);
  }
  if (rows.length === 0) return undefined;

  // The detail: the full counts, every step with its window and source, every unqueried entity.
  detail.push([
    { text: "LOOKED AT", tone: "label" },
    { text: index === undefined ? "  · cited queries only" : "", tone: "dim" },
  ]);
  for (const entry of coverage) {
    detail.push([
      { text: `  ${entry.source}`, tone: "heading" },
      { text: `  ${coverageText(entry)}`, tone: "dim" },
    ]);
  }
  if (coverage.length > 0) detail.push("");
  if (counts !== undefined && Object.keys(counts).length > 0) {
    // Every class, not only the rows' empty, failed and truncated: the detail is where `syntax_error`
    // and `timeout` are told apart.
    const all = Object.entries(counts)
      .filter(([, n]) => n > 0)
      .toSorted(([, a], [, b]) => b - a)
      .map(([name, n]) => `${n} ${outcomeWord(name) ?? name.replaceAll("_", " ")}`);
    // Broken between classes, never inside one: "1 no time column" stays on one line.
    let line = "";
    for (const item of all) {
      if (line !== "" && line.length + 3 + item.length > text + 10) {
        detail.push([{ text: line }]);
        line = item;
      } else line = line === "" ? item : `${line} · ${item}`;
    }
    if (line !== "") detail.push([{ text: line }]);
  }
  detail.push("", [{ text: " step  source                   outcome    window", tone: "label" }]);
  for (const source of sources) {
    const digest = digestOf(source.kql);
    const name = digest.parsed ? formatWindow(digest.window, alertDay) : "unparsed";
    detail.push([
      { text: ` ${source.step.padStart(4)}  `, tone: "dim" },
      { text: truncate(source.source, 24).padEnd(25) },
      {
        text: (
          outcomeWord(source.outcome) ?? (source.failed ? "failed" : source.outcome || "—")
        ).padEnd(11),
        tone: source.failed
          ? "failed"
          : outcomeWord(source.outcome) === undefined
            ? "ok"
            : "inconclusive",
      },
      { text: name, tone: source.failed ? "dim" : undefined },
    ]);
  }
  if (missing.length > 0) {
    detail.push("", [{ text: "NOT QUERIED", tone: "inconclusive" }]);
    for (const entity of missing) {
      detail.push([{ text: `  ${entity.value}` }, { text: ` ${entity.kind}`, tone: "dim" }]);
    }
  }
  detail.push("");
  for (const piece of wrap(
    "A failed check's window was not looked at, so a source's span leaves it out.",
    text + 10,
  )) {
    detail.push([{ text: piece, tone: "dim" }]);
  }
  return { rows, detail };
}

/** A cited step, in a detail view: its outcome, window, what it asked and its KQL. */
function stepDetail(step: Step, alertDay: number | undefined, width: number): Line[] {
  if (step.notKept) {
    return [
      [
        { text: step.id, tone: "dim" },
        { text: "  not kept — beyond the cited queries the run kept", tone: "dim" },
      ],
    ];
  }
  if (step.id.startsWith("w")) return webStepDetail(step, width);
  const digest = step.kql === undefined ? undefined : digestOf(step.kql);
  const source =
    step.cited?.source ??
    (step.call === undefined ? undefined : summariseArgs(step.call, 24, "kql"));
  const word = outcomeWord(step.outcome);
  const head: Span[] = [
    { text: step.id, tone: "accent" },
    { text: `  ${source ?? "—"}   ` },
    {
      text: word ?? step.outcome ?? "—",
      tone:
        word === undefined
          ? step.outcome !== undefined && isFailure(step.outcome as QueryOutcomeClass)
            ? "failed"
            : "ok"
          : "inconclusive",
    },
  ];
  if (step.call?.rows !== undefined) {
    head.push({ text: ` · ${plural(word === "empty" ? 0 : step.call.rows, "row")}`, tone: "dim" });
  }
  if (digest?.parsed === true) head.push({ text: ` · ${formatWindow(digest.window, alertDay)}` });
  const purpose =
    step.cited?.purpose ?? (step.call?.args as { purpose?: unknown } | undefined)?.purpose;
  const lines: Line[] = [head];
  if (typeof purpose === "string") {
    // Wrapped under its own label: a 58-character purpose after "    asked: " is 69 columns.
    for (const [at, piece] of wrap(purpose, width - 11).entries()) {
      lines.push([
        { text: at === 0 ? "    asked: " : " ".repeat(11), tone: "label" },
        { text: piece },
      ]);
    }
  } else if (step.kql !== undefined) {
    lines.push([
      { text: "    asked: ", tone: "label" },
      { text: digestLine(step.kql, width - 11, alertDay), tone: "dim" },
    ]);
  }
  if (step.kql !== undefined) {
    lines.push("");
    for (const raw of step.kql.split("\n")) {
      for (const piece of wrap(raw, width - 4))
        lines.push([{ text: `    ${piece}`, tone: "accent" }]);
    }
  }
  return lines;
}

/** A cited web step: which tool, and the search phrase or URL it was given. Never the page. */
function webStepDetail(step: Step, width: number): Line[] {
  const args = (step.call?.args ?? {}) as { query?: unknown; url?: unknown };
  const tool = step.call?.toolName ?? (step.cited?.url === undefined ? "web_search" : "web_fetch");
  const asked =
    step.cited?.url ??
    step.cited?.query ??
    (typeof args.url === "string"
      ? args.url
      : typeof args.query === "string"
        ? args.query
        : undefined);
  const lines: Line[] = [
    [
      { text: step.id, tone: "accent" },
      { text: `  ${tool === "web_fetch" ? "web page" : "web search"}` },
      { text: "   context, not evidence", tone: "dim" },
    ],
  ];
  if (asked !== undefined) {
    const prefix = tool === "web_fetch" ? "      url: " : "    asked: ";
    for (const [at, piece] of wrap(asked, width - 11).entries()) {
      lines.push([{ text: at === 0 ? prefix : " ".repeat(11), tone: "label" }, { text: piece }]);
    }
  }
  return lines;
}

function textDetail(
  heading: string,
  text: string,
  steps: Step[],
  alertDay: number | undefined,
  width: number,
): Line[] {
  const lines: Line[] = [[{ text: heading, tone: "label" }], ""];
  for (const piece of wrap(text, width)) lines.push([{ text: piece }]);
  if (steps.length > 0) {
    lines.push("", [{ text: "CITES", tone: "label" }]);
    for (const step of steps) lines.push(...stepDetail(step, alertDay, width), "");
  }
  return lines;
}

/** Build the Case tab for one result. */
export function toCaseView(input: CaseInput): CaseView {
  const { result, facts, index, width } = input;
  const text = width - GUTTER;
  const summary = result.summary;
  const citationsOn = result.citations !== undefined;
  const unresolved = new Set(result.citations?.unresolvedIds ?? []);
  const resolve = stepResolver(result, index);
  const alertDay = alertDayOf(result.alert?.startTimeUtc, result.alert?.timeGenerated);
  const rows: CaseRow[] = [];
  const blank = (key: string): void => {
    rows.push({ key, lines: [""], selectable: false, cites: [] });
  };

  /** Steps a text cites, resolved ones only, in order. */
  const stepsOf = (raw: string | undefined): Step[] =>
    citationIds(raw ?? "")
      .filter((id) => !unresolved.has(id))
      .map(resolve);

  // 1 Alert, 2 Asset.
  const title = facts?.title ?? result.alertTitle ?? result.alertId;
  rows.push({
    key: "alert",
    selectable: true,
    cites: [],
    lines: laid(width, [
      [label("ALERT", false), { text: clampText(title, text, 1).lines[0] ?? "" }],
      [blankGutter, ...alertLine2(result, facts, text)],
    ]),
    detail:
      facts === undefined
        ? [[{ text: title }]]
        : [
            [{ text: "ALERT", tone: "label" }],
            "",
            [{ text: title, bold: true }],
            ...alertLines(facts, width),
          ],
  });
  const asset = facts?.compromisedEntity ?? result.alert?.compromisedEntity;
  rows.push({
    key: "asset",
    selectable: false,
    cites: [],
    lines: laid(width, [[label("ASSET", false), { text: truncate(asset ?? "—", text) }]]),
  });

  // 3 Entities.
  const entities = entitiesOf(result, facts);
  if (entities.length > 0) {
    const ordered = entities.toSorted((a, b) => roleRank(a) - roleRank(b));
    const packed = pack(ordered.map(entitySpans), text, 3, " · ");
    rows.push({
      key: "entities",
      selectable: true,
      cites: [],
      lines: laid(
        width,
        packed.map((line, at) => {
          line.unshift(at === 0 ? label("ENTITIES", false) : blankGutter);
          return line;
        }),
      ),
      detail: [
        [{ text: "ENTITIES", tone: "label" }],
        "",
        ...ordered.map((entity): Line => [
          { text: `  ${entity.value}` },
          {
            text: `  ${entity.kind}${hasRole(entity) ? ` · ${entityRole(entity)}` : ""}`,
            tone: "dim",
          },
        ]),
      ],
    });
  }

  // 4 Looked at.
  const looked = lookedAt(input, entities, text);
  if (looked !== undefined) {
    rows.push({
      key: "looked",
      selectable: true,
      cites: [],
      lines: laid(
        width,
        looked.rows.map((line, at) => [
          at === 0 ? label("LOOKED AT", false) : blankGutter,
          ...line,
        ]),
      ),
      detail: looked.detail,
    });
  }
  blank("gap-call");

  // 6 AGENT SAYS.
  if (input.live || summary === undefined || summary.tpPercent === undefined) {
    const calls = index?.toolCalls ?? [];
    const latest = calls.at(-1);
    const asked = latest === undefined ? undefined : askedOf(latest, alertDay, text);
    const words = input.live
      ? `INVESTIGATING · ${plural(calls.length, "step")}${asked === undefined ? "" : ` · latest: ${asked}`}`
      : result.status === "failed"
        ? `FAILED — ${result.error?.name ?? "no submission"}`
        : "no assessment recorded";
    rows.push({
      key: "call",
      selectable: false,
      cites: [],
      lines: laid(width, [
        [
          label("AGENT SAYS", false),
          { text: truncate(words, text), tone: input.live ? "running" : "failed", bold: true },
        ],
      ]),
    });
    if (result.status === "failed" && result.error !== undefined && !input.live) {
      rows.push({
        key: "error",
        selectable: false,
        cites: [],
        lines: laid(
          width,
          wrap(result.error.message, text).map((line) => [
            blankGutter,
            { text: line, tone: "dim" },
          ]),
        ),
      });
    }
    blank("gap-reasons");
    collapsibles(rows, input, alertDay, width, input.live);
    if (input.live) {
      rows.push({
        key: "follow",
        selectable: false,
        cites: [],
        lines: [
          "",
          [
            { text: "  Each check appears on the Investigation tab as it runs.  ", tone: "dim" },
            { text: "]", tone: "accent" },
          ],
        ],
      });
    }
    return { rows };
  }

  const assessment = assessmentOf(summary.tpPercent, summary.benignBasis);
  rows.push({
    key: "call",
    selectable: false,
    cites: [],
    lines: laid(width, [
      [
        label("AGENT SAYS", false),
        { text: assessment.label, tone: leanTone(assessment.lean), bold: true },
      ],
    ]),
  });
  blank("gap-reasons");

  // 8, 9 Why and Against — or Malicious and Benign at 41–59.
  const reasons: [string, string, string | undefined, number][] =
    assessment.lean === "undetermined"
      ? [
          ["mal", "MALICIOUS", summary.tpReason, 3],
          ["ben", "BENIGN", summary.fpReason, 3],
        ]
      : assessment.lean === "malicious"
        ? [
            ["why", "WHY", summary.tpReason, 4],
            ["against", "AGAINST", summary.fpReason, 2],
          ]
        : [
            ["why", "WHY", summary.fpReason, 4],
            ["against", "AGAINST", summary.tpReason, 2],
          ];
  for (const [key, name, raw, maxLines] of reasons) {
    if (raw === undefined) continue;
    const steps = stepsOf(raw);
    const right =
      steps.length > 0
        ? linkSpans(steps)
        : citationsOn
          ? [{ text: "uncited", tone: "dim" as const }]
          : undefined;
    const reserve = right === undefined ? 0 : spansWidth(right) + 1;
    const { lines } = clampText(stripCitations(raw), text, maxLines, reserve);
    rows.push({
      key,
      selectable: true,
      cites: steps.map((step) => step.id),
      lines: laid(
        width,
        lines.map((line, at) => [at === 0 ? label(name, false) : blankGutter, { text: line }]),
        right,
      ),
      detail: textDetail(name, stripCitations(raw), steps, alertDay, width),
    });
  }

  // 10 Would flip.
  const flips = (summary.wouldFlip ?? []).slice(0, 3);
  if (flips.length > 0) {
    const flipLines: Line[] = [];
    const flipSteps: Step[] = [];
    for (const [at, item] of flips.entries()) {
      let status: Span[];
      if (item.status === "not-checked") status = [{ text: "not checked", tone: "dim" }];
      else if (item.cite === undefined || unresolved.has(item.cite)) {
        status = [{ text: "not seen " }, { text: "uncited", tone: "dim" }];
      } else {
        const step = resolve(item.cite);
        flipSteps.push(step);
        const word = outcomeWord(step.outcome);
        status = step.notKept
          ? [{ text: "not seen " }, { text: step.id, tone: "dim" }]
          : word === undefined
            ? [
                { text: "not seen " },
                { text: step.id, tone: "accent" },
                { text: " ▸", tone: "dim" },
              ]
            : [
                { text: `${word} `, tone: "dim" },
                { text: step.id, tone: "accent" },
                { text: " ▸", tone: "dim" },
              ];
      }
      // One row needs the full observation and status columns side by side. Narrower, the status
      // drops under the observation: padded to a fixed column it ran past the pane edge and the
      // terminal wrapped it to column 0 (live test, 100 columns).
      // `width` is the text width the indent sits outside of, as in every Case row (D5: 68).
      const sideBySide = width >= GUTTER + 2 + EXPECT_WIDTH + 2 + STATUS_WIDTH;
      const observation = truncate(item.expect, sideBySide ? EXPECT_WIDTH : width - GUTTER - 2);
      const left: Span[] = [
        at === 0 ? label("WOULD FLIP", false) : blankGutter,
        { text: "· ", tone: "dim" },
        { text: observation },
      ];
      if (sideBySide) {
        const pad = Math.max(
          2,
          GUTTER + 2 + EXPECT_WIDTH + 2 + STATUS_WIDTH - spansWidth(left) - spansWidth(status),
        );
        flipLines.push([
          { text: " ".repeat(INDENT) },
          ...left,
          { text: " ".repeat(pad) },
          ...status,
        ]);
      } else {
        flipLines.push(
          [{ text: " ".repeat(INDENT) }, ...left],
          [{ text: " ".repeat(INDENT) }, blankGutter, { text: "  " }, ...status],
        );
      }
    }
    rows.push({
      key: "flip",
      selectable: true,
      cites: flipSteps.map((step) => step.id),
      lines: flipLines,
      detail: [
        [
          { text: "WOULD FLIP", tone: "label" },
          { text: "  what the agent would expect if its call were wrong", tone: "dim" },
        ],
        "",
        ...flips.map((item): Line => [
          { text: `  · ${item.expect}` },
          {
            text: `  ${item.status}${item.cite === undefined ? "" : ` ${item.cite}`}`,
            tone: "dim",
          },
        ]),
        ...(flipSteps.length === 0
          ? []
          : [
              "" as Line,
              [{ text: "CITES", tone: "label" }] as Line,
              ...flipSteps.flatMap((step) => stepDetail(step, alertDay, width).concat("")),
            ]),
      ],
    });
  }

  // 11 Still open.
  const open = summary.openQuestion;
  if (open !== undefined) {
    const { lines } = clampText(`${open.who}: ${open.ask}`, text, 2);
    rows.push({
      key: "open",
      selectable: true,
      cites: [],
      lines: laid(
        width,
        lines.map((line, at) =>
          at === 0 && line.startsWith(`${open.who}:`)
            ? [
                label("STILL OPEN", false),
                { text: `${open.who}:`, tone: "heading", bold: true },
                { text: line.slice(open.who.length + 1) },
              ]
            : [at === 0 ? label("STILL OPEN", false) : blankGutter, { text: line }],
        ),
      ),
      detail: [
        [{ text: "STILL OPEN", tone: "label" }],
        "",
        [{ text: `${open.who}: `, tone: "heading", bold: true }, { text: open.ask }],
      ],
    });
  }
  blank("gap-found");

  // 13 Found, then Did.
  itemRows(rows, "found", "FOUND", summary.keyEvidence ?? [], {
    citationsOn,
    stepsOf,
    alertDay,
    width,
    text,
    markUncited: true,
  });
  if ((summary.keyEvidence ?? []).length > 0) blank("gap-did");
  itemRows(rows, "did", "DID", summary.researchDone ?? [], {
    citationsOn,
    stepsOf,
    alertDay,
    width,
    text,
    markUncited: false,
  });
  if ((summary.researchDone ?? []).length > 0) blank("gap-collapsed");
  collapsibles(rows, input, alertDay, width, false);

  return { rows: divided(rows, width), lean: assessment.lean };
}

/** The reasoning sections, which ran together with nothing between them (live test). */
const REASONING = new Set(["mal", "ben", "why", "against", "flip", "open"]);

/**
 * A thin rule wherever the Case tab changes subject (PRD-15 §12 A8).
 *
 * The groups already had a blank line between them, which becomes the rule at no cost in rows. The
 * reasoning sections — Why, Against, Would flip, Still open — had nothing between them and read as
 * one block of text (live test); each gets a rule above it, one row apiece. In the `rule` colour,
 * which is a separator and stands in for no state (PRD-3 §9.8).
 */
function divided(rows: CaseRow[], width: number): CaseRow[] {
  const rule = (key: string): CaseRow => ({
    key,
    selectable: false,
    cites: [],
    lines: [[{ text: " ".repeat(INDENT) }, { text: "─".repeat(Math.max(0, width)), tone: "rule" }]],
  });
  const out: CaseRow[] = [];
  for (const [at, row] of rows.entries()) {
    const previous = rows[at - 1];
    if (previous !== undefined && REASONING.has(row.key) && REASONING.has(previous.key)) {
      out.push(rule(`rule-${row.key}`));
    }
    out.push(row.key.startsWith("gap-") ? rule(row.key) : row);
  }
  return out;
}

interface ItemContext {
  citationsOn: boolean;
  stepsOf: (raw: string | undefined) => Step[];
  alertDay: number | undefined;
  width: number;
  text: number;
  markUncited: boolean;
}

/** Found or Did items: two lines each, the absence line included (D3, D17). */
function itemRows(
  rows: CaseRow[],
  key: string,
  name: string,
  items: string[],
  context: ItemContext,
): void {
  const { width, text, alertDay } = context;
  for (const [at, raw] of items.entries()) {
    const steps = context.stepsOf(raw);
    const absent = steps.filter((step) => outcomeWord(step.outcome) !== undefined);
    const plain = steps.filter((step) => outcomeWord(step.outcome) === undefined);
    const right =
      plain.length > 0
        ? linkSpans(plain)
        : absent.length > 0
          ? undefined
          : context.citationsOn && context.markUncited
            ? [{ text: "uncited", tone: "dim" as const }]
            : undefined;
    const body = stripCitations(raw);
    const reserve = right === undefined ? 0 : spansWidth(right) + 1;
    const { lines } = clampText(body, text - 2, absent.length > 0 ? 1 : 2, reserve);
    const rowLines: Span[][] = lines.map((line, index) => [
      at === 0 && index === 0 ? label(name, false) : blankGutter,
      { text: index === 0 ? "· " : "  ", tone: "dim" },
      { text: line },
    ]);
    const laidLines = laid(width, rowLines, right);
    const first = absent[0];
    if (first !== undefined) {
      const digest = first.kql === undefined ? undefined : digestOf(first.kql);
      const window =
        digest?.parsed === true ? formatWindow(digest.window, alertDay) : "window unknown";
      const absence: Span[] = [
        blankGutter,
        { text: "  " },
        { text: first.id, tone: "accent" },
        { text: ` ${outcomeWord(first.outcome) ?? ""}`, tone: "dim" },
        {
          text: ` · ${window}${absent.length > 1 ? ` +${absent.length - 1} more` : ""}`,
          tone: "dim",
        },
      ];
      laidLines.push(...laid(width, [absence], [{ text: "▸", tone: "dim" }]));
    }
    rows.push({
      key: `${key}${at}`,
      selectable: true,
      cites: steps.map((step) => step.id),
      lines: laidLines,
      detail: textDetail(
        `${name} · item ${at + 1} of ${items.length}`,
        body,
        steps,
        alertDay,
        width,
      ),
    });
  }
}

/** "What happened" and "Why the alert fired", collapsed unless expanded or live (D3). */
function collapsibles(
  rows: CaseRow[],
  input: CaseInput,
  _alertDay: number | undefined,
  width: number,
  live: boolean,
): void {
  const sections: [string, string, string | undefined][] = [
    ["what", "WHAT HAPPENED", input.result.summary?.whatHappened],
    ["fired", "WHY THE ALERT FIRED", input.facts?.description],
  ];
  for (const [key, heading, body] of sections) {
    if (body === undefined || body.trim() === "") continue;
    const open = input.expanded.has(key) || (live && key === "fired");
    const lines: Line[] = [
      [
        { text: open ? "▾ " : "▸ ", tone: "dim" },
        { text: heading, tone: "heading", bold: true },
      ],
    ];
    if (open) for (const line of wrap(body, width - 2)) lines.push([{ text: `  ${line}` }]);
    rows.push({ key, selectable: !live, collapsible: true, cites: [], lines });
  }
}

/** What a call asked, for the live line: its `purpose`, else its digest, else the tool name. */
export function askedOf(call: ToolCall, alertDay: number | undefined, width: number): string {
  const args = call.args as { purpose?: unknown; query?: unknown } | undefined;
  if (typeof args?.purpose === "string") return truncate(args.purpose, width);
  if (call.toolName === "query_security_data" && typeof args?.query === "string") {
    return digestLine(args.query, width, alertDay);
  }
  return call.toolName;
}

/** The Case tab's lines, with the selected row banded (D2). */
export function caseLines(view: CaseView, selected: number, width: number): Line[] {
  const selectable = view.rows.filter((row) => row.selectable);
  const chosen = selectable[selected];
  return view.rows.flatMap((row) =>
    row !== chosen
      ? row.lines
      : row.lines.map((line): Line => {
          const spans = typeof line === "string" ? [{ text: line } as Span] : line;
          const banded = spans.map((span, index): Span => {
            const isLabel = index === 1 && span.tone === "label";
            return Object.assign(
              {},
              span,
              { bg: "band" as const },
              isLabel ? { tone: "heading" as const, bold: true } : {},
            );
          });
          const first = banded[0];
          if (first !== undefined && first.text.startsWith(" ")) {
            banded[0] = { ...first, text: `▌${first.text.slice(1)}`, tone: "accent" };
          }
          const used = lineText(banded).length;
          return [...banded, { text: " ".repeat(Math.max(0, INDENT + width - used)), bg: "band" }];
        }),
  );
}

/** How many lines the first screen takes: everything down to the first Found item (D3, D5). */
export function firstScreenRows(view: CaseView): number {
  let count = 0;
  for (const row of view.rows) {
    count += row.lines.length;
    if (row.key === "found0") return count;
  }
  return count;
}
