/**
 * What a query asked, read off its text (PRD-15 D4, D17, §4.3).
 *
 * The digest stands in for the agent's `purpose` on traces written before it existed:
 * `[<window>] <filters> → <shaping>`. The window formatter is shared with the Case tab's Looked at
 * row, so both tabs name a window the same way.
 *
 * Deliberately not a KQL parser. It understands the shapes the agent writes — scalar `let`s, one
 * leading table, `where` stages — and falls back to the raw text for anything else. It reads query
 * text only, never a result (AGENTS.md §10).
 *
 * In `@soc/contracts` since PRD-15 Phase 3, so the published comment's Looked at line names a window
 * exactly as the console does.
 */

/** `text` on one line, cut to `width` with "…" — the console's own truncation, kept here so the
 * digest needs nothing from the console. */
function truncate(text: string, width: number): string {
  if (width <= 0) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, Math.max(0, width - 1))}…`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

/** Characters outside string literals and comments, with each literal kept as one opaque run. */
function scan(text: string, visit: (index: number, char: string, depth: number) => void): void {
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1;
      index = end + 1;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") depth += 1;
    if (char === ")" || char === "]" || char === "}") depth -= 1;
    visit(index, char, depth);
    index += 1;
  }
}

/** `text` with every `//` comment outside a string removed. */
export function stripComments(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1;
      out += text.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      const newline = text.indexOf("\n", index);
      index = newline === -1 ? text.length : newline;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** Split on a separator character at depth 0, outside strings. */
function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let from = 0;
  scan(text, (index, char, depth) => {
    if (char === separator && depth === 0) {
      parts.push(text.slice(from, index));
      from = index + 1;
    }
  });
  parts.push(text.slice(from));
  return parts;
}

/** Split on a keyword (`and`, `or`) at depth 0, outside strings, as a whole word. */
function splitWord(text: string, word: string): string[] {
  const parts: string[] = [];
  let from = 0;
  const pattern = new RegExp(`^\\s${word}\\s`, "i");
  scan(text, (index, _char, depth) => {
    if (depth !== 0 || index < from) return;
    if (pattern.test(text.slice(index, index + word.length + 2))) {
      parts.push(text.slice(from, index));
      from = index + word.length + 2;
    }
  });
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** Every quoted string literal in the raw text, in order. */
export function stringLiterals(text: string): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "/" && text[index + 1] === "/") {
      const newline = text.indexOf("\n", index);
      index = newline === -1 ? text.length : newline;
      continue;
    }
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1;
      out.push(text.slice(index + 1, end).replaceAll(/\\(.)/g, "$1"));
      index = end + 1;
      continue;
    }
    index += 1;
  }
  return out;
}

// ---- time ----------------------------------------------------------------------------------

const TIMESPAN = /^(\d+(?:\.\d+)?)\s*(d|h|m|min|s|ms)$/i;

function timespanMs(text: string): number | undefined {
  const match = TIMESPAN.exec(text.trim());
  if (match === null) return undefined;
  const value = Number(match[1]);
  switch (match[2]?.toLowerCase()) {
    case "d":
      return value * DAY_MS;
    case "h":
      return value * 3_600_000;
    case "m":
    case "min":
      return value * 60_000;
    case "s":
      return value * 1000;
    default:
      return value;
  }
}

function parseDatetime(text: string): number | undefined {
  const raw = text.trim().replace(" ", "T");
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

/** A scalar a `let` bound: a datetime, an `ago(…)`, or a literal. */
type Binding =
  | { kind: "datetime"; ms: number }
  | { kind: "ago"; text: string }
  | { kind: "literal"; text: string };

/** `datetime(x)`, a bound datetime name, either `± <timespan>`. */
function datetimeExpr(text: string, lets: Map<string, Binding>): number | undefined {
  const match = /^\s*(datetime\(\s*([^)]*?)\s*\)|[A-Za-z_]\w*)\s*(?:([+-])\s*(.+?))?\s*$/.exec(
    text,
  );
  if (match === null) return undefined;
  const [, base = "", inner, sign, offset] = match;
  let ms: number | undefined;
  if (inner !== undefined) ms = parseDatetime(inner);
  else {
    const bound = lets.get(base);
    ms = bound?.kind === "datetime" ? bound.ms : undefined;
  }
  if (ms === undefined) return undefined;
  if (sign === undefined || offset === undefined) return ms;
  const delta = timespanMs(offset);
  if (delta === undefined) return undefined;
  return sign === "+" ? ms + delta : ms - delta;
}

function agoExpr(text: string, lets: Map<string, Binding>): string | undefined {
  const trimmed = text.trim();
  const direct = /^ago\(\s*([^)]+?)\s*\)$/i.exec(trimmed);
  if (direct !== null) return direct[1];
  const bound = lets.get(trimmed);
  return bound?.kind === "ago" ? bound.text : undefined;
}

/** A window as the agent queried it. Bounds are epoch milliseconds. */
export type Window =
  | { kind: "range"; from?: number; to?: number }
  | { kind: "ago"; span: string }
  | { kind: "other" }
  | { kind: "any" };

function month(ms: number): string {
  return MONTHS[new Date(ms).getUTCMonth()] ?? "";
}

function dayOf(ms: number): string {
  const date = new Date(ms);
  return `${month(ms)} ${date.getUTCDate()}`;
}

function clock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** `Jul 16–18`, or `Jul 30–Aug 2` across a month. */
function dayRange(first: number, last: number): string {
  if (startOfDay(first) === startOfDay(last)) return dayOf(first);
  return month(first) === month(last)
    ? `${dayOf(first)}–${new Date(last).getUTCDate()}`
    : `${dayOf(first)}–${dayOf(last)}`;
}

/**
 * The shared window formatter (PRD-15 §4.3), its nine rules applied in order.
 *
 * `alertDay` is the alert's UTC day in epoch ms (`startTimeUtc`, else `timeGenerated`). Without
 * one, rule 3 never applies and every window carries its date.
 */
export function formatWindow(window: Window, alertDay?: number): string {
  if (window.kind === "any") return "any time";
  if (window.kind === "other") return "time filter";
  if (window.kind === "ago") return `last ${window.span.replaceAll(" ", "")}`;

  let { from, to } = window;
  // Rule 1: an end of 23:59:59 counts as the next midnight.
  if (to !== undefined && (to + 1000) % DAY_MS === 0) to += 1000;
  if (to !== undefined && (to + 1) % DAY_MS === 0) to += 1;
  if (from === undefined && to === undefined) return "any time";
  // Rule 7: one bound only.
  if (from === undefined) return `until ${dayOf(to ?? 0)} ${clock(to ?? 0)}`;
  if (to === undefined) return `from ${dayOf(from)} ${clock(from)}`;

  const span = to - from;
  // Rule 2: whole days.
  if (from % DAY_MS === 0 && to % DAY_MS === 0 && span >= DAY_MS) {
    return dayRange(from, to - DAY_MS);
  }
  if (span < DAY_MS) {
    const end = to % DAY_MS === 0 && startOfDay(to) > startOfDay(from) ? "24:00" : clock(to);
    // Rule 3 on the alert's day, rule 4 on any other.
    return alertDay !== undefined && startOfDay(from) === startOfDay(alertDay)
      ? `${clock(from)}–${end}`
      : `${dayOf(from)} ${clock(from)}–${end}`;
  }
  // Rule 5: 24 hours or more, not whole days — the days it touches.
  return dayRange(from, to - 1);
}

/** The alert's UTC day, from the artifact's alert block. */
export function alertDayOf(
  start: string | undefined,
  generated: string | undefined,
): number | undefined {
  const at = start ?? generated;
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? undefined : startOfDay(ms);
}

// ---- the digest ----------------------------------------------------------------------------

export interface Digest {
  /** False when the query could not be read; `line` is then the raw text. */
  parsed: boolean;
  window: Window;
  filters: string;
  shaping?: string;
}

const TIME_COLUMNS = new Set(["timegenerated", "timestamp"]);
const COMPARISON = /^\s*(\w+)\s*(>=|<=|>|<)\s*(.+?)\s*$/s;
const BETWEEN = /^\s*(\w+)\s+between\s*\(\s*(.+?)\s*\.\.\s*(.+?)\s*\)\s*$/is;
const SKIPPED_STAGES = new Set(["where", "order", "sort", "take", "limit", "top", "extend"]);

function literal(text: string): string {
  return text.length <= 14 ? text : `${text.slice(0, 13)}…`;
}

/** What one non-time predicate filters on: its literals, a list count, or `<column> filter`. */
function filterOf(predicate: string, lets: Map<string, Binding>): string {
  const inList = /^\s*(\w+)\s*!?in~?\s*\((.*)\)\s*$/is.exec(predicate);
  if (inList !== null) {
    const items = splitTop(inList[2] ?? "", ",").filter((item) => item.trim() !== "");
    return `${inList[1]} in ${items.length} values`;
  }
  const values: string[] = [];
  for (const value of stringLiterals(predicate)) values.push(`"${literal(value)}"`);
  const bare = stripStrings(predicate);
  for (const match of bare.matchAll(/(?<![\w.])(-?\d+(?:\.\d+)?|true|false)(?![\w.])/gi)) {
    values.push(literal(match[1] ?? ""));
  }
  for (const word of bare.matchAll(/[A-Za-z_]\w*/g)) {
    const bound = lets.get(word[0]);
    if (bound?.kind === "literal") values.push(literalText(bound.text));
  }
  if (values.length > 0) return values.join(" ");
  const column = /^\s*\(?\s*([A-Za-z_]\w*)/.exec(predicate)?.[1];
  return `${column ?? "a"} filter`;
}

function literalText(text: string): string {
  const quoted = /^(['"])(.*)\1$/s.exec(text);
  return quoted === null ? literal(text) : `"${literal(quoted[2] ?? "")}"`;
}

function stripStrings(text: string): string {
  return text.replaceAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, " ");
}

/** A `bin(col, 1h)` written `col/1h`, so a grouping reads at a glance. */
function shapingOf(stage: string): string | undefined {
  const operator = /^\s*([A-Za-z-]+)/.exec(stage)?.[1]?.toLowerCase();
  if (operator === undefined || SKIPPED_STAGES.has(operator)) return undefined;
  if (operator === "summarize") {
    const by = /\bby\b(.*)$/is.exec(stage)?.[1];
    if (by === undefined) return "summarize";
    const keys = splitTop(by, ",").map((key) => {
      const bin = /bin\(\s*(\w+)\s*,\s*([^)]+?)\s*\)/i.exec(key);
      return bin === null ? key.trim() : `${bin[1]}/${bin[2]}`;
    });
    return `summarize by ${keys.join(", ")}`;
  }
  if (operator === "project") {
    return `project ${splitTop(stage.replace(/^\s*project\s*/i, ""), ",").length} cols`;
  }
  return operator;
}

/** Read a query into its window, filters and shaping, or report that it cannot be read. */
export function digestOf(query: string): Digest {
  const unread: Digest = { parsed: false, window: { kind: "any" }, filters: "" };
  const statements = splitTop(stripComments(query), ";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  const last = statements.pop();
  if (last === undefined) return unread;

  const lets = new Map<string, Binding>();
  for (const statement of statements) {
    const match = /^let\s+([A-Za-z_]\w*)\s*=\s*(.+)$/is.exec(statement);
    if (match === null) return unread;
    const [, name = "", value = ""] = match;
    const ms = datetimeExpr(value, lets);
    if (ms !== undefined) lets.set(name, { kind: "datetime", ms });
    else if (agoExpr(value, lets) !== undefined) {
      lets.set(name, { kind: "ago", text: agoExpr(value, lets) ?? "" });
    } else if (/^\s*("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|-?\d+(\.\d+)?)\s*$/.test(value)) {
      lets.set(name, { kind: "literal", text: value.trim() });
    } else return unread;
  }

  const stages = splitTop(last, "|").map((stage) => stage.trim());
  if (!/^[A-Za-z_]\w*$/.test(stages[0] ?? "")) return unread;

  let window: Window = { kind: "any" };
  let windowColumn: string | undefined;
  const whereFilters: string[] = [];
  let shaping: string | undefined;

  for (const stage of stages.slice(1)) {
    const where = /^where\s+(.*)$/is.exec(stage);
    if (where === null) {
      shaping = shapingOf(stage) ?? shaping;
      continue;
    }
    const kept: string[] = [];
    for (const predicate of splitWord(where[1] ?? "", "and")) {
      const between = BETWEEN.exec(predicate);
      const compared = between === null ? COMPARISON.exec(predicate) : null;
      const column = (between ?? compared)?.[1];
      if (column !== undefined) {
        const isWindowColumn = windowColumn === undefined || windowColumn === column;
        if (between !== null) {
          const from = datetimeExpr(between[2] ?? "", lets);
          const to = datetimeExpr(between[3] ?? "", lets);
          if (from !== undefined && to !== undefined) {
            if (isWindowColumn) {
              windowColumn = column;
              window = { kind: "range", from, to };
              continue;
            }
            kept.push(`${column} filter`);
            continue;
          }
        } else if (compared !== null) {
          const operator = compared[2] ?? "";
          const rhs = compared[3] ?? "";
          const ago = agoExpr(rhs, lets);
          const ms = datetimeExpr(rhs, lets);
          if ((ago !== undefined || ms !== undefined) && !isWindowColumn) {
            kept.push(`${column} filter`);
            continue;
          }
          if (ago !== undefined && operator.startsWith(">")) {
            windowColumn = column;
            window = { kind: "ago", span: ago };
            continue;
          }
          if (ms !== undefined) {
            windowColumn = column;
            const range: Extract<Window, { kind: "range" }> =
              window.kind === "range" ? window : { kind: "range" };
            window = operator.startsWith(">") ? { ...range, from: ms } : { ...range, to: ms };
            continue;
          }
        }
        if (TIME_COLUMNS.has(column.toLowerCase()) && window.kind === "any") {
          window = { kind: "other" };
          continue;
        }
      }
      kept.push(
        splitWord(predicate, "or")
          .map((part) => filterOf(part, lets))
          .join(" or "),
      );
    }
    if (kept.length > 0) whereFilters.push(kept.join(" and "));
  }

  return {
    parsed: true,
    window,
    filters: whereFilters.length === 0 ? "all events" : whereFilters.join(" and "),
    ...(shaping === undefined ? {} : { shaping }),
  };
}

/**
 * The digest line: `[<window>] <filters> → <shaping>`, cut to `width` with "…" (D4).
 *
 * An unreadable query reads as its own raw text, truncated.
 */
export function digestLine(query: string, width: number, alertDay?: number): string {
  const digest = digestOf(query);
  if (!digest.parsed) return truncate(query, width);
  const shaping = digest.shaping === undefined ? "" : ` → ${digest.shaping}`;
  return truncate(`[${formatWindow(digest.window, alertDay)}] ${digest.filters}${shaping}`, width);
}

/** How wide a window is, for Looked at's widest-first order (D17). */
export function windowRank(window: Window): [number, number] {
  switch (window.kind) {
    case "any":
      return [0, 0];
    case "range":
      if (window.from === undefined || window.to === undefined) return [1, 0];
      return [2, -(window.to - window.from)];
    case "ago":
      return [2, -(timespanMs(window.span) ?? 0)];
    case "other":
      return [3, 0];
  }
}
