/**
 * KQL that makes the backend reach an outside endpoint (PRD-12 §4.1 D10, ADR 015).
 *
 * `externaldata`, `adx()` and the outbound `evaluate` plugins make Microsoft's backend — or the
 * lab's emulator — issue a request to an address written in the query. That is the same channel
 * PRD-12 closes for `web_fetch`: an injected instruction gets tenant data encoded into a URL, and
 * something fetches it. Every connector refuses these the way it refuses control commands, so the
 * agent meets one refusal on every source.
 *
 * It lives here rather than in `@soc/sentinel-client` because Mock Sentinel sits upstream of that
 * package in the chain and cannot import it; both already depend on this one, so the rule exists
 * exactly once and the connectors cannot drift.
 *
 * The match runs over the whole query text, string literals included, and is case-insensitive.
 * KQL has no dynamic evaluation and no operator aliasing, so `let` and string concatenation cannot
 * assemble an operator name. Literals are not stripped first on purpose: mis-parsing KQL's verbatim
 * strings (`@"C:\"`) could hide a real operator, while a refusal for a command line that merely
 * contains the word is a cheap false positive the agent can see and work around.
 */

/**
 * Whitespace and `//` line comments, which KQL allows between a function name and its `(`.
 *
 * Kusto's lexer treats more characters as whitespace than JavaScript's `\s` does — the Mongolian
 * vowel separator, zero-width space and joiners, word joiner (`TextFacts.IsWhitespace` in
 * microsoft/Kusto-Query-Language) — so those are added, or `cluster\u200b(` would pass.
 */
const SPACE = String.raw`[\s\u0085\u180E\u200B-\u200D\u2060\uFEFF]`;
const GAP = String.raw`(?:${SPACE}|//[^\n]*(?:\n|$))*`;

/** Named anywhere as a word: these exist only to read outside data. */
const EXTERNAL_WORDS = /\b(externaldata|external_table)\b/i;

/** Cross-cluster calls, which connect to whatever cluster URI the query names. */
const EXTERNAL_CALLS = new RegExp(String.raw`\b(adx|cluster)${GAP}\(`, "i");

/**
 * Any bracket-quoted name called as a function: `['cluster'](`, `[@'cluster'](`, `["clu" "ster"](`.
 *
 * Kusto accepts any string literal, or several adjacent ones, inside the brackets, so matching the
 * spelling of `adx` or `cluster` there cannot be complete. Hunting queries have no ordinary reason
 * to call a function through a quoted name, so the shape itself is refused.
 */
const QUOTED_CALL = new RegExp(String.raw`\[[^\]]*\]${GAP}\(`);

/**
 * `evaluate` and any `hint.x = y` pairs; whatever follows is the plugin, read separately so that
 * anything other than a bare allowlisted name — a bracket-quoted name, an invisible character —
 * is refused rather than skipped.
 */
const EVALUATE = new RegExp(
  String.raw`\bevaluate\b${GAP}(?:hint\.\w+${GAP}=${GAP}[\w.]+${GAP})*`,
  "gi",
);
const PLUGIN_NAME = /^([A-Za-z_]\w*)/;

/**
 * Plugins that compute over the rows they are given and nothing else.
 *
 * `evaluate` fails closed: a plugin that takes an endpoint — `http_request`, `sql_request`,
 * `infer_storage_schema`, `ai_embeddings`, `python` with `external_artifacts` — cannot be kept out
 * by a list of bad names, because the list grows with every release. Anything not named here is
 * refused.
 */
export const LOCAL_EVALUATE_PLUGINS: ReadonlySet<string> = new Set([
  "active_users_count",
  "activity_counts_metrics",
  "activity_engagement",
  "activity_metrics",
  "autocluster",
  "bag_unpack",
  "basket",
  "diffpatterns",
  "diffpatterns_text",
  "funnel_sequence",
  "funnel_sequence_completion",
  "ipv4_lookup",
  "ipv6_lookup",
  "narrow",
  "new_activity_metrics",
  "pivot",
  "rolling_percentile",
  "rows_near",
  "schema_merge",
  "sequence_detect",
  "session_count",
  "sliding_window_counts",
]);

/**
 * The operator that would reach outside, or `undefined` when the query stays local.
 *
 * Returned as written in the query, so the refusal can name it and the agent can see what to
 * remove.
 */
export function usesExternalAccess(query: string): string | undefined {
  const word = EXTERNAL_WORDS.exec(query);
  if (word?.[1] !== undefined) return word[1];

  const call = EXTERNAL_CALLS.exec(query);
  if (call?.[1] !== undefined) return `${call[1]}()`;

  if (QUOTED_CALL.test(query)) return "a bracket-quoted function call";

  for (const match of query.matchAll(EVALUATE)) {
    const rest = query.slice(match.index + match[0].length);
    const plugin = PLUGIN_NAME.exec(rest)?.[1];
    // Fails closed: no readable bare name is as much a refusal as a name off the list.
    if (plugin === undefined) return "evaluate";
    if (!LOCAL_EVALUATE_PLUGINS.has(plugin.toLowerCase())) return `evaluate ${plugin}`;
  }
  return undefined;
}

/** The refusal every connector returns, worded once. */
export function externalAccessRefusal(operator: string): string {
  return (
    `${operator} is not permitted: it makes the backend reach an outside endpoint. ` +
    "Queries must read only the telemetry already in this source. The check reads the whole " +
    "query, string literals and comments included, so if the word only appears inside a string " +
    "or comment, rephrase that part."
  );
}
