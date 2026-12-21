import {
  citationIds,
  citationPrefix,
  classifyQueryOutcome,
  leadingTable,
  type QueryOutcomeClass,
} from "@soc/contracts";

import type { InvestigationSummary } from "../contracts/summary.ts";

/** What the run keeps about one cited call: what was asked, never what came back (D11). */
export interface CitedCall {
  id: string;
  source?: string;
  purpose?: string;
  kql?: string;
  outcome?: QueryOutcomeClass;
  query?: string;
  url?: string;
}

/** At most this many query and web entries are kept, and a kept query is cut to this length. */
export const CITED_KEPT_PER_KIND = 8;
export const CITED_KQL_MAX_CHARS = 2_000;

/**
 * Citation ids for one investigation (PRD-15 D11).
 *
 * Only a successful `query_security_data`, `web_search` or `web_fetch` call gets an id, numbered per
 * investigation and per kind — `q1, q2, …` and `w1, w2, …` — in the order calls settle. Ids are
 * issued synchronously inside the tool, so two calls settling in one turn can never share one.
 *
 * A literal `[q3]` in untrusted text — a web page, a command line — resolves only to this run's own
 * calls: resolution reads this registry, never the text.
 */
export class CitationRegistry {
  readonly #next = { q: 0, w: 0 };
  readonly #byCall = new Map<string, string>();
  readonly #entries = new Map<string, CitedCall>();

  /** Issue the next id for a call that settled successfully, and the prefix its result leads with. */
  issue(kind: "q" | "w", toolCallId: string, entry: Omit<CitedCall, "id">): string {
    this.#next[kind] += 1;
    const id = `${kind}${this.#next[kind]}`;
    this.#byCall.set(toolCallId, id);
    this.#entries.set(id, { id, ...entry });
    return citationPrefix(id);
  }

  /** Record a query's id and what it asked, from the tool, with the class its result earned. */
  issueQuery(
    toolCallId: string,
    query: string,
    purpose: string,
    source: string,
    text: string,
  ): string {
    return this.issue("q", toolCallId, {
      source: leadingTable(query) ?? source,
      purpose,
      kql: query.slice(0, CITED_KQL_MAX_CHARS),
      outcome: classifyQueryOutcome({ query, isError: false, text }),
    });
  }

  /** The id a call was given, if it was given one. */
  idFor(toolCallId: string): string | undefined {
    return this.#byCall.get(toolCallId);
  }

  /**
   * How a submission's citations resolve, and the cited calls the result keeps.
   *
   * The model cites inline in the two reasons, the evidence and the research steps, and by id in
   * `wouldFlip[].cite`. Unknown ids are dropped and counted, never rejected: a citation is a link,
   * and a broken link is a fact to report, not a reason to cost the agent a turn.
   */
  resolve(summary: InvestigationSummary): {
    citations: { resolved: number; unresolved: number; unresolvedIds: string[] };
    citedQueries: CitedCall[];
  } {
    const cited = [
      summary.tpReason,
      summary.fpReason,
      ...summary.keyEvidence,
      ...summary.researchDone,
    ].flatMap(citationIds);
    for (const item of summary.wouldFlip ?? []) if (item.cite !== undefined) cited.push(item.cite);
    const unique = [...new Set(cited)];
    const resolved = unique.filter((id) => this.#entries.has(id));
    const unresolvedIds = unique.filter((id) => !this.#entries.has(id));
    const kept = (kind: "q" | "w") =>
      resolved
        .filter((id) => id.startsWith(kind))
        .slice(0, CITED_KEPT_PER_KIND)
        .flatMap((id) => {
          const entry = this.#entries.get(id);
          return entry === undefined ? [] : [entry];
        });
    return {
      citations: { resolved: resolved.length, unresolved: unresolvedIds.length, unresolvedIds },
      citedQueries: [...kept("q"), ...kept("w")],
    };
  }
}
