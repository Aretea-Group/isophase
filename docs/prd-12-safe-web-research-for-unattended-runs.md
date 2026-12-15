# PRD-12 — Safe web research for unattended runs

**Status:** Complete — 2026-12-12; the build review's last recheck was fixed and closed without a fourth round at the user's word, with a parser-based KQL check carried to `docs/roadmap.md` §4
**Produces:** ADR 015 — Web research and query egress under unattended publication
**Amends:** ADR 005 §3 (address filtering becomes part of the mitigation); roadmap §4 is delivered in part
**Full text:** `git show 8d67519:"docs/prd-12-safe-web-research-for-unattended-runs.md"` — docs: close PRD-12; ADR 015 residuals corrected; parser-based KQL check on the roadmap, 2026-12-12

The agent reads web pages an attacker can write and holds read access to the tenant's whole
advanced-hunting data. `web_fetch` opened any https URL the model composed and followed any
redirect, so an instruction hidden in a page, an alert field or a query result could get tenant
data encoded into a URL and fetched. Page text went raw into its envelope, so a page could forge an
`<analyst_context>` block. And since PRD-10 a run publishes to a live Defender incident before anyone
reviews it, which removed the premise ADR 005 §3 accepted the residual on.

Shipped 2026-12-12 and released in 1.0.1. `web_fetch` opens only URLs this investigation's
`web_search` returned (`apps/investigator/src/tools/web-envelope.ts`). Every redirect hop must be
https and resolve only to public addresses (`apps/investigator/src/clients/destination.ts`,
`fetch.ts`). Envelope text is entity-escaped, and the alert JSON escapes `<` and `>`
(`context.ts`). URLs in the published comment are defanged (`publish.ts`). All three connectors
refuse KQL that reaches an outside endpoint: `usesExternalAccess` in
`packages/contracts/src/query-egress.ts`, called from the Azure and Defender clients and Mock
Sentinel's `/query`. An unset `BRAVE_API_KEY` turns web research off. The prompt hash moved
`5c385038af3e` → `1c005cb9a081`. All decisions, D1–D11, and the accepted residuals are in ADR 015.

**Still open, and where it went.** A1, the bet that search results are enough once direct URL
fetches are gone, is unchecked: run the 14 lab scenarios with `INVESTIGATOR_TRACE=true` and count
allowlist refusals before the baseline is bought. If more than one investigation in five hits one,
also allow links found in an allowlisted page. That is on roadmap §4, as is replacing the
text-matching KQL check with Microsoft's KQL parser. AC5, the defanged comment, is proven on the
exact body sent, not on a live incident.

**Platform facts kept here (verified 2026-12-12).** Bun 1.3.13's `node:net` `BlockList` matches
IPv4-mapped IPv6 against IPv4 ranges. `dns/promises` `lookup` resolves `169.254.169.254.nip.io` to
the metadata address. httpbin's `redirect-to` refuses private targets, but postman-echo's redirects
to them, which makes a private redirect hop provable live. Whether `externaldata` works through
Graph `runHuntingQuery` is unverified (`docs/research-defender-api.md` question 44); refusing is
right either way.

**Final tally:** 10 ticked, 0 dropped, 0 carried, 0 open.

**Superseded non-goals.** §3 records what *this phase* did not do; it does not bind later phases.
Nothing in it has been picked up since:

- §3 a quarantined second model, CaMeL-style planning or injection classifiers — roadmap §4.
- §3 pinning the resolved address (DNS rebinding), and search-query leakage — residuals in ADR 015.
- §3 turning web research off when publishing, and fetching URLs from the alert — rejected at framing
  (ADR 015 §1, §6).
- §3 other query-path, submission-schema and run-artifact changes — roadmap §3 and §5.
