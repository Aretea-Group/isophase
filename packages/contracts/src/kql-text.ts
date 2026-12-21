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
 * which must see `union T1, T2` as reading both, and `union isfuzzy=true (T1 | where …), (T2 | …)`
 * as reading both too: a parenthesised leg reads whatever its own query reads. Anything else
 * (`search`, a function) reads no named table here, and a caller treats that as unchecked rather
 * than as a mismatch.
 */
export function tablesRead(query: string): string[] {
  const leading = leadingTable(query);
  if (leading !== undefined) return [leading];
  const structure = structuralText(query);
  const union = /(?:^|;)\s*union\b/i.exec(structure);
  if (union === null) return [];
  return unionLegs(structure, query, union.index + union[0].length).flatMap((leg) => {
    // Options (`isfuzzy=true`, `withsource=T`, `kind=outer`) precede the first leg.
    const text = leg.text.replace(/^(?:\s*[A-Za-z_]+\s*=\s*[A-Za-z0-9_]+)*\s*/, "");
    if (text.startsWith("(")) {
      const offset = leg.start + leg.text.length - text.length;
      return tablesRead(query.slice(offset + 1, offset + text.lastIndexOf(")")));
    }
    return KUSTO_IDENTIFIER.test(text.trim()) ? [text.trim()] : [];
  });
}

/**
 * The comma-separated legs of a `union` that starts at `from`, up to the first `|` or `;` outside
 * parentheses. `structure` is `query` with strings and comments blanked, at the same offsets.
 */
function unionLegs(
  structure: string,
  query: string,
  from: number,
): { text: string; start: number }[] {
  const legs: { text: string; start: number }[] = [];
  let depth = 0;
  let start = from;
  for (let index = from; index <= structure.length; index += 1) {
    const char = structure[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (depth === 0 && (char === undefined || char === "," || char === "|" || char === ";")) {
      legs.push({ text: query.slice(start, index), start });
      if (char !== ",") break;
      start = index + 1;
    }
  }
  return legs;
}
