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

/** Whitespace and `//` line comments, which KQL allows between a function name and its `(`. */
const GAP = String.raw`(?:\s|//[^\n]*(?:\n|$))*`;

/** Named anywhere as a word: these exist only to read outside data. */
const EXTERNAL_WORDS = /\b(externaldata|external_table)\b/i;

/** Cross-cluster calls, which connect to whatever cluster URI the query names. */
const EXTERNAL_CALLS = new RegExp(String.raw`\b(adx|cluster)${GAP}\(`, "i");

/** `evaluate`, any `hint.x = y` pairs, then the plugin name. */
const EVALUATE = new RegExp(
  String.raw`\bevaluate\b${GAP}((?:hint\.\w+${GAP}=${GAP}[\w.]+${GAP})*)([A-Za-z_]\w*)`,
  "gi",
);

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

  for (const match of query.matchAll(EVALUATE)) {
    const plugin = match[2];
    if (plugin !== undefined && !LOCAL_EVALUATE_PLUGINS.has(plugin.toLowerCase())) {
      return `evaluate ${plugin}`;
    }
  }
  return undefined;
}

/** The refusal every connector returns, worded once. */
export function externalAccessRefusal(operator: string): string {
  return (
    `${operator} is not permitted: it makes the backend reach an outside endpoint. ` +
    "Queries must read only the telemetry already in this source."
  );
}
