/**
 * The citation marker, one constant (PRD-15 D11).
 *
 * A successful query or web result leads with `[q3] ` or `[w1] `; the model cites those ids inline.
 * The instructions render their example from this constant, so the prompt hash covers it: change the
 * brackets and the condition key moves with them (AC11).
 */
export const CITATION_MARKER = { open: "[", close: "]" } as const;

/** The prefix a result leads with, e.g. `[q3] `. */
export function citationPrefix(id: string): string {
  return `${CITATION_MARKER.open}${id}${CITATION_MARKER.close} `;
}

/** The citation token a successful tool result leads with, `[q3]` or `[w1]` (PRD-15 D11). */
export const CITATION_TOKEN = /\[([qw])([1-9]\d*)\]/g;

/** A result's text without the citation prefix the tool layer gave it, so it parses as before. */
export function withoutCitationPrefix(text: string): string {
  return text.replace(/^\[[qw][1-9]\d*\] /, "");
}

/**
 * A bracket of one or more ids, `[q3]` or `[q5, q8]`.
 *
 * The model is shown the single form, but the contract pilot found it writing lists in one bracket
 * — `[q5, q8]` — and reading only the single form dropped those citations silently. Both resolve.
 */
export const CITATION_GROUP = /\[\s*([qw][1-9]\d*(?:\s*,\s*[qw][1-9]\d*)*)\s*\]/g;

/** The ids a text cites, in order, each once: `"…[q3] and [q3], [w1, q4]"` → `["q3", "w1", "q4"]`. */
export function citationIds(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(CITATION_GROUP)) {
    for (const id of (match[1] ?? "").split(",")) seen.add(id.trim());
  }
  return [...seen];
}

/** The text with its citations, single or grouped, and the space before each removed. */
export function stripCitations(text: string): string {
  return text.replaceAll(new RegExp(`\\s?${CITATION_GROUP.source}`, "g"), "");
}
