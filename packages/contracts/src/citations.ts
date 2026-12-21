/**
 * The citation token a successful tool result leads with, `[q3]` or `[w1]` (PRD-15 D11).
 *
 * Here from Phase 1 so the console reads the one pattern the tool layer will write in Phase 2. The
 * agent does not see it yet: nothing in a prompt or a tool result uses it until Phase 2 moves the
 * condition hash.
 */
export const CITATION_TOKEN = /\[([qw])([1-9]\d*)\]/g;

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
