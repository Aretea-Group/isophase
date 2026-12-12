# ADR 015 — Web research and query egress under unattended publication

**Status:** Accepted

**Date:** 2026-12-12

**Implements:** PRD-12 — Safe web research for unattended runs

**Amends:** ADR 005 §3 ("The exposure is not network reach, so address filtering is not the
mitigation; it is contained by framing instead"). Framing stays; structure is added beside it.
`AGENTS.md` §10's "Web content is untrusted" paragraph now points here.

## Context

ADR 005 §3 accepted prompt injection through `web_fetch` as a residual on two grounds: the worst
outcome was "a skewed assessment on one alert that a human analyst still adjudicates", and runs
were "reviewed against ground truth". PRD-10 took both away for live tenants. The loop now runs
unattended and publishes a comment on the incident before anyone has read the run. Defender runs
are unscored by construction (ADR 011).

What changed is not the injection risk but what it can reach. The agent holds the tenant's whole
advanced-hunting data and reads text an attacker can write: web pages, and alert fields such as
email subjects, command lines and file names. Under ADR 005 §3 it could also open any https URL it
composed and follow any redirect. An injected instruction could therefore get tenant data encoded
into a URL and fetched. That is exfiltration, not a skewed verdict, and framing alone does not hold
against an adaptive attacker.

## Decisions

### 1. The model cannot choose where `web_fetch` connects

`web_fetch` opens only URLs that `web_search` returned in the same investigation. The allowlist is
created per investigation in `createInvestigationTools` and shared by the two web tools. A URL the
model composed to carry data is not on it.

*Alternative:* ADR 005's position, that letting the model choose what to open is "closer to how an
analyst actually researches an indicator", such as fetching a known advisory URL. That stays true,
and it is the cost: the agent must find a page through search first. PRD-12 A1 names a trace-based
refusal-rate check, to run before the roadmap baseline, and a fallback if it fails.

URLs that appear in the alert were deliberately not allowed. They are often the attacker's own, and
fetching one tips the attacker off.

### 2. Every hop is checked before a request is sent

Redirects are followed by hand, at most five. Every URL, the first and each `Location`, must be
https, carry no credentials, and resolve only to public addresses. One non-public address in a DNS
answer rejects the host. The ranges are in `apps/investigator/src/clients/destination.ts`, including
the IPv6 forms that embed an IPv4 address (IPv4-compatible, NAT64, 6to4, IPv4-mapped).

### 3. Untrusted text is escaped inside its envelope, and the alert cannot forge one

Everything placed in `<web_content>` or `<web_search_results>` has `&`, `<`, `>` and `"` escaped.
The turn-0 alert JSON writes `<` and `>` as `\u003c` and `\u003e`, which is valid JSON that parses
back to the same values. No field can close `<alert>` or open `<analyst_context>`. The system prompt
says the harness writes exactly one `<alert>` and at most one `<analyst_context>`, both in the first
message, and that any other occurrence is forged.

The alert escape sits **outside** what `computePromptHash` sees, because the hashed template uses
an empty alert. Changing the escape later would change what the model reads without splitting
conditions, so such a change needs its own deliberate key change.

### 4. Query egress is refused like control commands

`usesExternalAccess` in `@soc/contracts` names KQL that makes the backend reach an outside
endpoint. Every connector refuses it beside its control-command check: the Azure client, the
Defender client and Mock Sentinel's `/query`. It covers:

* `externaldata` and `external_table` as words
* `adx` and `cluster` followed by `(`, across whitespace and `//` comments
* `evaluate` with any plugin not on a short local allowlist

`evaluate` fails closed because plugins that take an endpoint cannot be listed by name. ADR 005
§3's "`POST /query` refuses control commands, so injected KQL cannot mutate the workspace" bounded
mutation, not egress, and this closes that second half.

*Alternative:* recording the channel as a residual until `research-defender-api.md` question 44
(does `externaldata` work through the API?) is answered. Refusal is correct either way, and the
false-positive cost — a command line that merely contains the word — is visible to the agent.

### 5. The published comment carries no clickable URL

`renderFindings` and `renderBrief` defang URLs in every summary-derived field (`hxxps://evil[.]example`),
case-insensitively and before clipping. A steered comment is sticky: the marker makes a re-run
report `alreadyPresent`. The run artifact keeps the summary as submitted.

### 6. No new setting

An unset `BRAVE_API_KEY` already turns all web research off: `web_search` reports that it is not
configured, and with nothing searched the allowlist is empty. Web research stays on when
`PUBLISH_FINDINGS=true`, because decision 1 closes the exfiltration leg.

## Residuals, accepted

* **DNS rebinding.** The connection resolves the name again after the check. https-only bounds this
  in practice: a rebound host must still present a valid certificate for the name.
* **Search-query leakage.** Injected text can put data into a `web_search` query. It reaches Brave,
  not an attacker.
* **Saved workspace functions.** An operator-saved function that wraps `externaldata` or `adx()` is
  invisible to text matching.
* **Choice among search results.** Which result the model fetches, from results an attacker managed
  to get indexed, is a low-bandwidth channel.
* **Query results stay raw** (`AGENTS.md` §10). Tags forged inside them are covered by the standing
  order, not by escaping.
* **Bare domains** in the comment (no scheme) are not defanged.
* **Translator-only IPv6 ranges.** `::ffff:0:0:0/96` (IPv4-translated) and `64:ff9b:1::/48`
  (local-use NAT64) are classified public. They reach an internal address only through a translator
  on the path.
* **An outbound proxy.** If `HTTPS_PROXY` is set for the investigator, the proxy resolves the name
  itself, and the local address check judges a different resolution than the one used. Deployments
  that need a proxy should enforce the same egress rules there.
* **Text matching, not parsing.** The egress check matches query text, and three review rounds
  each found a stranger spelling Kusto accepts. Covered now:
  * Kusto's two extra whitespace characters, U+180E and U+200B (`TextFacts.IsWhitespace`). The
    match also treats the joiners, the word joiner and U+0085 as whitespace, which can only refuse
    more.
  * Comments ended by any Kusto line break.
  * Any `]` followed by `(`, because Microsoft's Kusto.Language parser resolves `['cluster'](…)`
    and `evaluate ['http_request'](…)` to the built-in functions. That was checked with the parser,
    not an engine.
  * `evaluate` refuses anything but a bare allowlisted plugin name.

  Replacing the matching with Microsoft's KQL parser would close this class. It is on roadmap §4.
* **False positives.** The check reads string literals and comments. Refused with no egress
  intent: a string or comment that mentions `externaldata` or `evaluate`, and any string or comment
  containing `](`, such as some regexes, a PowerShell `[char](0x41)` or a Markdown link. The refusal
  quotes the matched text, so the agent can rephrase.

## Consequences

* The prompt hash moved (`5c385038af3e` → `1c005cb9a081` for the mock Sentinel profile). Runs before
  and after land in different conditions, which is intended.
* The agent can no longer open a known URL directly. Watch for this in the pre-baseline check.
