/**
 * What the two web tools share (PRD-12 §4.1 D1, D4).
 *
 * **Escaping.** Every untrusted string placed inside a `<web_content>` or `<web_search_results>`
 * envelope has `&`, `<`, `>` and `"` escaped. Escaping everything, rather than blocking a list of
 * known closing tags, means no page can close its envelope or forge any other tag — including
 * `<analyst_context>`, which the system prompt gives the standing of operator fact.
 *
 * **The allowlist.** `web_fetch` opens only URLs that `web_search` returned in the same
 * investigation. The model can therefore never choose where a fetch connects, which is what closes
 * the exfiltration channel: a URL it composed to carry tenant data is simply not on the list.
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export function escapeEnvelopeText(text: string): string {
  return text.replaceAll(/[&<>"]/g, (character) => ESCAPES[character] ?? character);
}

/** The inverse, applied only to look up a URL the model copied out of an escaped envelope. */
function unescapeEnvelopeText(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
}

/** The comparison form: parsed, serialised, fragment dropped. `undefined` when it is not a URL. */
function allowlistKey(raw: string): string | undefined {
  try {
    const url = new URL(raw.trim());
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * The URLs one investigation's `web_search` calls returned.
 *
 * Created per investigation by `createInvestigationTools`, so concurrent investigations never see
 * each other's results.
 */
export class FetchAllowlist {
  readonly #urls = new Set<string>();

  add(raw: string): void {
    const key = allowlistKey(raw);
    if (key !== undefined) this.#urls.add(key);
  }

  /**
   * The search-returned URL the model's argument names, or `undefined` when it names none.
   *
   * The model sees result URLs escaped (`&amp;`), so the lookup also tries the decoded form.
   * Decoding can only ever produce a URL search returned, so it widens nothing. The caller fetches
   * the URL returned here, never the raw argument: `?a=1&amp;b=2` sent as written is a different
   * query string.
   */
  match(raw: string): string | undefined {
    for (const candidate of [raw, unescapeEnvelopeText(raw)]) {
      const key = allowlistKey(candidate);
      if (key !== undefined && this.#urls.has(key)) return key;
    }
    return undefined;
  }
}
