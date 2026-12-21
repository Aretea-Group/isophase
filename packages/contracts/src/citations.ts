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

/** The ids a text cites, in order, each once: `"…[q3] and [q3], [w1]"` → `["q3", "w1"]`. */
export function citationIds(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(CITATION_TOKEN)) seen.add(`${match[1]}${match[2]}`);
  return [...seen];
}

/** The text with its citation tokens and the space before each removed. */
export function stripCitations(text: string): string {
  return text.replaceAll(new RegExp(`\\s?${CITATION_TOKEN.source}`, "g"), "");
}
