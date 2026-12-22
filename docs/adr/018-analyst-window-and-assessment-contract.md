# ADR 018 — The analyst window and its assessment contract

**Status:** Accepted — 2026-12-21, at PRD-15 Phase 4 exit, with the harm check's result

**Date:** 2026-12-21

**Implements:** PRD-15 — The analyst window

**Amends:**
- ADR 005 §1 (the submission fields): `purpose` on queries; `wouldFlip`, `openQuestion`, `entities`
  and `benignBasis` on the submission (§2).
- ADR 008 §1 and §6 (what the artifact may hold): a bounded block of cited query text joins the
  result (§4).
- `AGENTS.md` §10 (no interpreting of results in the tool layer): a successful result leads with its
  citation id, and the console applies the shared outcome classifier to recorded calls (§3, §5).
- ADR 013 §2 and §8 (the comment): it states the agent's assessment in words, not a likelihood, and
  the narrative is the first part dropped, not a kept one (§6).

## Context

The console showed the agent's work twice and explained none of it, led with a likelihood bar that
read as a score, and put the alert's severity beside the agent's call. The comment cut the
narrative mid-sentence and claimed the artifact held the queries. PRD-15 rebuilt the window around
the analyst's question — what did the agent conclude, why, what did it find, what did it do — and
gave the agent a contract that lets each claim lead back to the query behind it.

Where this record and PRD-15 disagree, this record wins and the PRD stays as written.

## Decisions

### 1. Three tabs, and the call is words

Case, Investigation and Raw replace Verdict, Agent stream, Activity and Transcript. The Case tab
shows the call as a label — True positive, Benign positive, False positive, Likely benign — nothing
malicious found, Undetermined — and never a percentage or `impact`, which stay in the contract, the
artifact and `evaluate`'s scoring unchanged (PRD-15 D3, D6, D9). The bands are one definition, in
`@soc/contracts` (D13).

### 2. The submission grows four optional fields and one conditional one (ADR 005 §1)

- `wouldFlip` (≤3): what the agent would expect if its call were wrong, each `not-seen` with the
  step that looked, or `not-checked`. It replaces the free-text falsifier the first draft had.
- `openQuestion { ask, who }`: the one fact still unknown. **It answers ADR 005 §1's removal of
  `nextAction` without undoing it:** it asks about a fact, never a remediation; it is bounded and
  optional; it states uncertainty rather than an action; and its presence is reported, not scored
  (PRD-15 D10).
- `entities` (≤8, each with a state). `attacker-controlled` marks the actor's own infrastructure
  and is never a compromise. *Since the amendment below, each carries a role instead.*
- `benignBasis`, required at or below the false-positive bound. TypeBox cannot express the
  condition, so the submit tool checks it beside the sum-to-100 rule and throws: one correctable
  resubmission, not a lost run. `nothing-found` exists so a call that rests only on finding nothing
  is not filed as a false positive.
- `purpose` is required on every `query_security_data` call.

### 3. A result leads with its citation id (`AGENTS.md` §10)

A successful query or web call gets `qN` or `wN` from a per-investigation registry in the tool
layer, and its result text leads with `[qN] `. That is the only addition to the result; nothing is
summarised or interpreted. Web ids sit outside `<web_content>`, and a literal `[q3]` inside
untrusted text resolves only to this run's own calls, because resolution reads the registry, never
the text. The marker is one constant, rendered into the instructions, so the prompt hash covers it.

A web call has no `query_step` event (§5), so the console reads its id from the `[wN] ` at the head
of its recorded result, the prefix only and never the page after it. PRD-15 D4 and D11 left this
gap; the build review found it.

Only the bracketed forms `[q3]` and `[q5, q8]` are citations. Anything else the agent writes in
brackets, such as the `[alert]` seen on the AC17 run, is its own text: it does not resolve, it is
not counted as unresolved, and the comment publishes it as written.

### 4. The artifact keeps the cited calls, never their results (ADR 008 §1, §6)

Each result records `citations { resolved, unresolved, unresolvedIds }` and `citedQueries`: up to
eight query entries `{ id, source, purpose, kql (≤2,000), outcome }` and eight web entries. That is
bounded query *text*, which ADR 008 §1 kept out; it is admitted because an untraced run otherwise
cannot show what a claim rests on, and it is never a result row.

The eight are the first eight resolved ids in reading order, `tpReason` first, so an untraced
low-likelihood run keeps its Against side's queries ahead of its Why side's. `source` is the
query's leading table, falling back to the source id when the query has none (a `union`); a
reader that needs the tables reads `kql` through `tablesRead`.

### 5. The console applies the shared classifier, and the classifier counts `[]` as empty

`classifyQueryOutcome` moved to `@soc/contracts`. New traces carry a model-invisible `query_step`
event with each call's class and id; for older traces the console's data layer applies the same
function to the recorded call and result. Beyond that classification the console reads only the
row count a result reports (PRD-15 G3) and a web result's leading id (§3) (`AGENTS.md` §10).

PRD-15 D1 moved only the classifier and the citation pattern. The build also moved the query
digest, the window formatter, the Looked at rules and the KQL text rules (`kql-text`, from
`@soc/sentinel-client`, which re-exports them) to `@soc/contracts`, because §12 A3 puts the Looked
at line in the comment: the investigator writes it and the console draws it, from one definition.

Phase 1 also counted `[]` and `{}` cells as empty: 349 of 3,536 stored steps moved from `ok` to
`zero_rows`, and nothing else moved. Artifacts written before keep the counts they recorded, so
PRD-13's guarantee that the artifact and `scripts/query-outcomes.ts` count a run the same way holds
for runs written after the fix.

### 6. The comment states the assessment in words (ADR 013 §2, §8)

The call line reads `Agent's assessment: <label>`. The comment still never writes Defender's
`classification`, `status` or `determination`, so PRD-10 §3 holds. The forbidden-word check reads
the renderer's own words — the call line, the labels, the closing line — not the agent's sentences
it quotes (PRD-15 §12 A2): quoting "…has no threat name, determination, or remediation result"
states no classification. The narrative is now the first part dropped when the comment must shrink.

### 7. Deviation: the pilot and the harm check ran on Claude Haiku 5.5

PRD-15 D15 and D16 name `gpt-5.6-luna`. OpenAI credits were exhausted (checked 2026-12-21: the API
answered `credit_balance_exhausted`), and the local benchmark had already moved its model of record
to Claude Haiku 5.5 for the same reason on 2026-12-20. Both arms of the harm check used Haiku, so
the comparison is like for like; the result does not transfer to `gpt-5.6-luna` without a re-run.

### 8. A known model behaviour the window now shows

On this harness Haiku sometimes folds later submission fields into a string argument — an XML-like
`</fpReason><parameter name="whatHappened">` inside `fpReason` — so Pi rejects the submission as
missing fields. `main` shows it too. The Investigation tab now reads such a step as
"submission rejected" with the first complaint, rather than repeating the call's label.

## Consequences

- Runs written from PRD-15 Phase 2 are a new condition: the prompt and submission hashes moved once.
- The console reads every older artifact; Phase-2 fields, citations and absence lines appear only on
  runs that carry them.
- **Harm check: holds.** On Claude Haiku 5.5, 14 scenarios × 3 draws per arm, no member of the
  eight-test family is worse after Holm. Brier improved from 0.122 to 0.085, and band accuracy
  from 8/14 to 9/14. PRD-15 §6 records the rest.
- **The contract costs turns.** Arm B averaged 6.0 rejected submissions a run against 1.3, 12.1
  turns against 7.1, and twice the spend; 2 of its 42 draws stopped without submitting, against 0.
  - Most rejections are caps: `wouldFlip[].expect` at 36 characters alone was broken 108 times.
  - Reasons the instructions now ask to carry the argument break their unchanged 500-character
    caps 116 times against 3.
  - Fields folded into a string (§8) rose about fourfold with the larger schema.
- The harm check does not measure this, because a rejection that is corrected costs nothing it
  scores. A later change that loosens the display-only caps, and clamps in the view instead, is
  the obvious next step, and needs its own measurement.

## Amendment — entities carry a role (2026-12-21)

PRD-15 §12 A6 replaces the entity `state` (`compromised`, `targeted-only`, `attacker-controlled`,
`clean`, `unknown`) with a `role` (`affected`, `source`, `involved`, `unknown`), defined once in
`@soc/contracts`. A first-line triage reports what part an entity played in the logs, not whether
it was compromised; the published comment's Compromised line becomes an Affected line. Older
artifacts are read through `entityRole`, so none becomes unreadable. The prompt and submission
hashes moved, so runs written since are a new condition, and the harm check above has not been
re-run on it (roadmap §15).
