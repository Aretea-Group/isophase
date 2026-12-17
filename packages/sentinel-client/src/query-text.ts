import type { QueryResponse, QueryTable, QueryTruncation } from "@soc/contracts";

/**
 * Query-text rules shared by every connector that builds its own query (PRD-8 §4.1 D15).
 *
 * The row cap is pushed into the query so the engine never produces the extra rows. It bounds
 * *fetch* cost — bytes over the wire, engine work, and on Defender a shared per-tenant CPU
 * allowance — which is a property of the product, so each connector brings its own number. The
 * character budget is a different thing entirely: it bounds what reaches the model, it is a
 * property of the model rather than of any source, and it stays where it is, in
 * `INVESTIGATOR_RESULT_MAX_CHARS` above the connector.
 *
 * The rule this file exists to enforce is that **the cap is one value**. `azure.ts` used to hold
 * `QUERY_MAX_ROWS = 500` beside a hard-coded `| take 501`, two places that had to agree by hand:
 * raise the constant alone and the connector reports a complete result for a response the engine
 * truncated, which is the exact failure `QueryResponse.truncation` exists to prevent. Deriving both
 * from one argument makes that unrepresentable rather than merely unlikely.
 */

/**
 * Kusto control commands, which every connector here refuses.
 *
 * Leading comments and blank lines are skipped so `// note\n.show tables` is still recognised —
 * the check is on the first thing the engine would execute, not on the first character.
 */
export function isControlCommand(query: string): boolean {
  const firstStatement = query
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("//"));

  return firstStatement?.startsWith(".") ?? false;
}

/**
 * The query as sent: capped at one row *beyond* the limit.
 *
 * The extra row is what makes truncation detectable. Asking for exactly `maxRows` and receiving
 * exactly `maxRows` is ambiguous — it could be a complete result or a truncated one — and a caller
 * that cannot tell the difference reports "these are all the results" when they are not.
 */
export function withRowCap(query: string, maxRows: number): string {
  return `${query}\n| take ${maxRows + 1}`;
}

/**
 * Trim the primary table to the cap and report what that cost.
 *
 * `maxRows` is the same argument `withRowCap` received; passing a different one here is the bug
 * this module exists to prevent, which is why both are parameters of the same call site rather than
 * two constants in the same file.
 */
export function applyRowCap(
  tables: readonly QueryTable[],
  maxRows: number,
): { tables: QueryTable[]; truncation: QueryTruncation } {
  const primary = tables[0];
  const truncated = (primary?.rows.length ?? 0) > maxRows;
  const capped = tables.map((table, index) => ({
    name: table.name,
    columns: table.columns,
    rows: index === 0 && truncated ? table.rows.slice(0, maxRows) : table.rows,
  }));

  return {
    tables: capped,
    truncation: { truncated, returnedRows: capped[0]?.rows.length ?? 0, maxRows },
  };
}

/** `applyRowCap` in the shape the contract wants, for connectors that need nothing else. */
export function cappedResponse(tables: readonly QueryTable[], maxRows: number): QueryResponse {
  return applyRowCap(tables, maxRows);
}

/** A bare Kusto identifier: what a table or column name can be without brackets. */
export const KUSTO_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Statements that bind or configure rather than produce a result, and so never lead with a table. */
const PRELUDE_STATEMENT = /^(?:let|set|declare|alias|restrict)\b/i;

/**
 * Blank out comments and string literals, keeping every other character in place.
 *
 * A `;` or `|` inside `"a;b"` or after `//` is not structure, and splitting on it would invent a
 * statement. Replacing with spaces rather than deleting keeps the remaining text readable for the
 * next step without anything here having to understand more KQL than quoting.
 */
function structuralText(query: string): string {
  let out = "";
  let index = 0;
  while (index < query.length) {
    const char = query[index] ?? "";
    const next = query[index + 1] ?? "";
    if (char === "/" && next === "/") {
      const end = query.indexOf("\n", index);
      const stop = end === -1 ? query.length : end;
      out += " ".repeat(stop - index);
      index = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      // A verbatim string (`@"…"`) has no escapes; an ordinary one does.
      const verbatim = query[index - 1] === "@";
      let end = index + 1;
      while (end < query.length && query[end] !== char) {
        end += !verbatim && query[end] === "\\" ? 2 : 1;
      }
      out += " ".repeat(Math.min(end + 1, query.length) - index);
      index = end + 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * The table a query starts from, when it names exactly one (PRD-13 §4.1 D20).
 *
 * Statement-aware rather than line-based: `let` and `set` statements are skipped, so
 * `let window = 1d; SigninLogs | where …` leads with `SigninLogs`, and comments and string literals
 * cannot hide or invent a statement boundary. `['Name']` brackets are unwrapped.
 *
 * `undefined` whenever the first result statement does not begin with a plain table reference —
 * `union`, `search`, `print`, `datatable`, a function call, an empty query. The caller then appends
 * nothing: a guessed table would put the wrong columns in front of the model, which is worse than
 * none.
 *
 * It may return a `let`-bound name rather than a table (`let x = T; x | …`). That is harmless: the
 * caller looks the name up in the source's schema and finds nothing.
 */
export function leadingTable(query: string): string | undefined {
  const structure = structuralText(query);
  let offset = 0;
  for (const statement of structure.split(";")) {
    const start = offset + (statement.length - statement.trimStart().length);
    offset += statement.length + 1;
    const text = statement.trim();
    if (text === "" || PRELUDE_STATEMENT.test(text)) continue;

    // Brackets survive `structuralText` but their quoted contents do not, so read the name from the
    // original text at the same offset — the blanking kept every position.
    if (text.startsWith("[")) {
      const original = /^\[\s*(?:'([^']*)'|"([^"]*)")\s*\]\s*(.?)/.exec(query.slice(start));
      const name = original?.[1] ?? original?.[2];
      const following = original?.[3] ?? "";
      if (name === undefined || name === "") return undefined;
      return following === "" || following === "|" ? name : undefined;
    }

    const token = /^([A-Za-z_][A-Za-z0-9_]*)\s*(.?)/.exec(text);
    if (token === null) return undefined;
    const [, name = "", following = ""] = token;
    // `union T1, T2`, `search "x"`, `print 1`, `range …`, `datatable(…)`, `T(…)` all start with an
    // identifier that is not a table reference.
    if (NON_TABLE_LEAD.has(name.toLowerCase())) return undefined;
    return following === "" || following === "|" ? name : undefined;
  }
  return undefined;
}

/** Statement-leading words that are operators or functions, never a table. */
const NON_TABLE_LEAD = new Set([
  "union",
  "search",
  "find",
  "print",
  "range",
  "datatable",
  "externaldata",
  "evaluate",
  "materialize",
  "view",
]);
