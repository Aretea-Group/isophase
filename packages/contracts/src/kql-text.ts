/**
 * KQL text rules that more than one package reads (PRD-15 D1).
 *
 * Moved here from `@soc/sentinel-client` so the query-outcome classifier, which the investigator,
 * the console and the scripts all apply, can live in `@soc/contracts` without pointing a contract
 * at a connector package. `@soc/sentinel-client` re-exports both, unchanged.
 */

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

/**
 * The tables a query reads by name: its leading table, or the members of a leading `union`.
 *
 * For PRD-15's table match (A1, D14) — "the cited query reads a table the evidence item names" —
 * which must see `union T1, T2` as reading both. Anything else (`search`, a function) reads no
 * named table here, and a caller treats that as unchecked rather than as a mismatch.
 */
export function tablesRead(query: string): string[] {
  const leading = leadingTable(query);
  if (leading !== undefined) return [leading];
  const union = /(?:^|;)\s*union\b([^|;]*)/i.exec(structuralText(query))?.[1];
  if (union === undefined) return [];
  return union
    .split(",")
    .map((part) => part.trim().split(/\s+/).at(-1) ?? "")
    .filter((name) => KUSTO_IDENTIFIER.test(name) && !name.includes("="));
}
