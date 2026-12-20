# PRD-15 — T1-ready investigation output

**Status:** Draft
**Depth:** Deep. It changes the submit contract that the run record, the console, `evaluate` and
the published comment all read. It amends two accepted ADRs (005 §1, 008 §1) and changes text
published to a live Defender tenant.
**Produces:** ADR 018 — T1 assessment contract (017 is taken on the local `local/benchmark` branch)
**Amends:** ADR 005 §1 (submission fields), ADR 008 §1 (a bounded block of cited query text joins
the artifact). It changes the comment layout in `apps/investigator/src/publish.ts` without moving
PRD-10 §3's fence. It delivers part of roadmap §5: the evidence citations, and a way to *express*
Benign True Positive without scoring it. The analyst-facing rework also gets a concrete artifact to
review.

## 1. Purpose

A Tier 1 (T1) analyst has a few minutes per alert. In that time they decide: close as a false
positive, close as expected activity, close as a true positive with no impact, escalate, contain,
or ask one person one question. The agent's submission makes that decision harder than it should be.
These numbers come from an audit of 778 completed runs in the local corpus (`.data/`, almost all
`gpt-5.6-luna`), done on 2026-12-20 while this PRD was being framed:

- **The reasons contradict the verdict.** In 239 of 248 low-TP runs, `tpReason` argues *against* a
  true positive. The field description ("Why the evidence supports a true positive") forces the
  model to argue for a verdict it has already rejected.
- **Verdict and impact contradict each other.** 33 runs pair ≤40% TP with `confirmed-compromise`.
  The prompt tells the model to judge impact "on what the activity as a whole accomplished"
  (`instructions.ts:38`). So in bob.jones, a *different* actor's compromise of the same AWS account
  becomes this alert's impact. Separately, an adware browser that Defender blocked was reported as
  `confirmed-compromise`.
- **Evidence cannot be traced to a query.** Items name a table but never the query. 65 runs cite
  Microsoft documentation as evidence. One cites a vendor's own `false_positive` status as proof.
  The query text is in the trace only, and traces are off by default.
- **The Defender comment drops the reason and the story.** It cuts `whatHappened` at 420 characters,
  and 93% of those texts are longer, so the comment usually ends mid-sentence. In bob.jones it cuts
  off exactly at the one actionable fact. It never shows `fpReason`. Its closing line says "the
  queries behind them are in the run artifact", which is false twice: the artifact holds no queries
  (ADR 008 §1), and a Defender reader cannot reach a local file anyway.
- **The console disagrees with `evaluate`.** The console calls 30–70 inconclusive
  (`apps/console/src/view/format.ts:176`), while `evaluate` uses 41–59 (`scripts/evaluate/scoring.ts`,
  ADR 008 §7). So a run at 35% reads "inconclusive" in the console and "false positive" in the score.
  The console's verdict head never draws impact (`apps/console/src/ui/panes/main.ts:76-98`), even
  though its docstring says it does.
- **Nothing tells the T1 which entity to act on, or what is still unknown.** The fact that would
  settle an inconclusive case, and the account that is compromised when it is not the one the alert
  names, are buried in prose.

External research during framing points the same way. AI-SOC products put the verdict first,
accept an honest "inconclusive", tie every claim to a query a human can re-run, and keep detail one
click away. Microsoft's Phishing Triage Agent trial had one more finding: analysts were 29 points
more likely to miss a planted false negative when the agent called it benign
(arXiv 2511.13860). A benign verdict therefore needs to show what was ruled out.

## 2. Goals

- **G1 — The comment is a decision card.** It shows the verdict, impact, the reason for the leading
  side, the strongest evidence, and the open question or what would change the verdict. It never
  cuts a sentence, and it claims nothing false.
- **G2 — The console agrees with `evaluate`.** Both use one band definition, and the console's
  verdict head shows impact.
- **G3 — Impact and evidence mean one thing.** Impact is what the activity the alert detected, and
  the actor behind it, achieved. Evidence is a fact from telemetry, not documentation or a vendor's
  disposition.
- **G4 — Every evidence item can lead to the query behind it.** The query text is carried in the run
  artifact in a block of fixed maximum size.
- **G5 — The submission carries the T1's missing facts:**
  - the decisive fact;
  - what would change the verdict;
  - the open question and who can answer it;
  - why the activity is not malicious, when it is not;
  - the affected entities, each with a state.
- **G6 — `evaluate` can see the new facts.** It reports citation resolution, entities wrongly
  marked compromised, and whether an open question is present on inconclusive scenarios. Verdict
  and impact scoring do not change.
- **G7 — No harm.** The lab harm check shows no scenario class worse after the change.

## 3. Non-Goals

- **Verdict semantics.** The `tpPercent` bands, the `impact` enum and their scoring stay as they
  are. A Benign True Positive *classification* that relabels bob.jones and jane.smith is
  roadmap §5's 2.0 change.
- **A timeline and enumerated hypotheses.** Both stay in roadmap §5, until analyst evidence asks for
  them. Research during framing found that T2 values a timeline more than T1 does, and no product
  ships enumerated hypotheses.
- **Retiring `tpReason`/`fpReason`, or merging `keyEvidence` and `researchDone` into a typed claims
  list.** That is Stage 2, gated on this PRD's data (roadmap §5).
- **Writing classification, status, determination or a recommended action to Defender.** PRD-10 §3's
  fence stays, and so does `publish.test.ts`'s forbidden-word list.
- **A `nextAction` field.** `openQuestion` takes its place (D10).
- **The T1/T2 analyst study.** It is a human track in roadmap §5. This PRD gives it something
  concrete to review.
- **Scoring `benignBasis`.** The 14 scenarios have two benign cases, both authorised activity, so
  there is nothing to tell apart. It belongs to the company world's answer key on
  `local/benchmark` (PRD-14), as a follow-up there.
- **Traces on by default.** This was the alternative to D7, and it was rejected there.
- **Queue sorting or routing in the console.** The triage trial attributes most of the speed gain to
  routing. That is roadmap §6, recorded here as research input.

## 4. Design

### 4.1 Decisions (locked)

- **D1 — Four phases, cheapest first.** Phase 1 changes the renderer and the console only and moves
  no hash. Phase 2 changes the prompt. Phase 3 changes the schema, the harness, the record, the
  console and `evaluate`. Phase 4 measures. *Rationale:* Phase 1 fixes bugs and false text on its
  own, and gives the analyst study something to look at.
- **D2 — The measurement condition moves once.** Phases 2 and 3 both change the condition key, but
  no run is measured between them. The harm check runs once, after Phase 3. *Rationale:* the
  roadmap says to change the schema once and buy one baseline.
- **D3 — Impact is scoped to the alert's activity and its actor.** Impact is what the activity the
  alert detected, and the actor behind it, achieved, wherever that actor succeeded. Other actors'
  activity on the same accounts or hosts does not count, and neither does delivery or reach without
  effect. Activity blocked by a control is `none` or `contained`. *Rationale:* the ground truth
  already encodes this:
  - `disabled-account-signins` is `confirmed-compromise`, because the *same address* succeeded as
    adelev.
  - `aws-bob-jones-readonly` is `none`, although mirage compromised the account, because mirage is a
    different actor.
  - `phishing-quarantined` is `none`, although the campaign reached another mailbox.

  "The named entity only", the framing's first wording, would have broken the first case.
  Compromise elsewhere reaches the T1 through entity state (D8).
- **D4 — The prompt defines evidence.**
  - Evidence is a telemetry fact.
  - Documentation, schema descriptions and a vendor's or Sentinel's own alert status are context,
    never evidence.
  - Each evidence item names its table and filter, and cites its query (D5).
- **D5 — The harness issues citation ids, and the model cites them inline.**
  - The tool layer gives each `query_security_data` call a per-investigation id (`q1`, `q2`, …),
    and each `web_search` and `web_fetch` call one too (`w1`, …).
  - The id is written at the start of that tool's result text, and the model sees it there.
  - The model cites by writing `[q3]` inside `keyEvidence` and `researchDone` strings. The string
    type does not change.

  *Rationale:* this is the lowest burden on the model, and there are no nested citation objects to
  fail validation.
- **D6 — Unknown citation ids are dropped and counted, never rejected.** A bad id costs no extra
  turn. The artifact records `citations: { resolved, unresolved }`.
- **D7 — A bounded `citedQueries` block on the record, for cited calls only.**
  - It holds at most 8 query entries `{ id, source, kql }`, each `kql` at most 2,000 characters and
    cut with a marker if longer.
  - It holds at most 8 web entries `{ id, url }`.
  - It holds no results, ever.

  Its size is fixed, so it does not grow with the length of an investigation, which is the intent
  of ADR 008 §1. ADR 018 amends that section's literal "no KQL text" to "no KQL text except at most
  eight cited queries". *Rejected alternative:* traces on by default. Traces grow without bound,
  carry results, and are opt-in today (`INVESTIGATOR_TRACE`).
- **D8 — Five new submit fields, all optional.** Each is optional in the tool schema and in the
  record:
  - **`decisive`** (≤300 characters) — the fact that settled the verdict.
  - **`falsifier`** (≤250) — what evidence would change the verdict.
  - **`openQuestion`** — `{ ask: ≤200, who: user | asset-owner | admin | t2 }`.
  - **`benignBasis`** — `rule-misfire | authorised-activity`, meaningful only when `tpPercent` ≤ 40.
  - **`entities`** — up to 8 entries of `{ value: ≤120, kind: account | host | ip | domain | app |
    file | other, state: compromised | targeted-only | clean | unknown }`.

  *Rationale:* these are the T1 decisions that §1 names, and optional fields keep old artifacts and
  the record parser working.
- **D9 — `tpPercent` is reworded to "likelihood the activity is malicious".** The bands and the
  scoring do not change. The console derives an `AnalystClassification` label for display only:
  - ≥60 → TruePositive;
  - 41–59 → Undetermined;
  - ≤40 with `authorised-activity` → BenignPositive;
  - ≤40 otherwise → FalsePositive.

  It is never written to Defender.
- **D10 — `openQuestion` instead of `nextAction`.** ADR 018 records how it answers ADR 005 §1's
  three objections and PRD-10's fence:
  - it is scored, as presence on inconclusive scenarios;
  - it asks about a fact rather than recommending a remediation;
  - it is bounded and optional;
  - it states uncertainty rather than recommending an action.
- **D11 — The comment is a deterministic decision card.** `renderBrief` and `renderFindings` keep
  one shape (§4.3).
  - The reason shown is `decisive`. When `decisive` is absent, it is the reason for the leading
    side: `tpReason` at ≥60, `fpReason` at ≤40, both at 41–59.
  - Citation tokens are stripped from the comment.
  - Text is cut at a sentence boundary, never mid-sentence.
  - The closing line says only what is true: that an automated agent wrote it and it changed nothing.
- **D12 — One band definition, in `@soc/contracts`.** `BANDS` moves from `scripts/evaluate/scoring.ts`
  to `packages/contracts`, and both the console and `evaluate` import it. The legacy 30–70 band
  stays in `scoring.ts` for its existing `band⁰` column only.
- **D13 — `evaluate` reports more and scores the same.**
  - Each scenario file gains an optional `compromisedEntities: string[]`, written from its existing
    `summary`.
  - New report columns:
    - citation resolution;
    - *false compromise*: entities marked `compromised` that the scenario does not list;
    - *missed compromise*: listed entities not marked `compromised`;
    - `openQuestion` presence on scenarios whose verdict is `inconclusive`.
  - Verdict and impact pass/fail are untouched.

  This is the AGENTS.md §15 change to what `evaluate` reports, and the framing approved it.
- **D14 — The harm check is the measurement.** It uses `scripts/harm-check.ts`, 14 scenarios × 3
  draws per arm, on `gpt-5.6-luna`:
  - **Arm A:** current `main`. It reuses existing `bench-prd13` runs where the condition key matches
    and draws new ones only where it does not.
  - **Arm B:** this branch.
  - **Ship rule:** no scenario class worse after Holm correction.

### 4.2 Assumptions (load-bearing)

- **A1** — When a tool result starts with its id and the prompt asks, the model cites inline. Phase 4
  measures the citation rate. If fewer than half of the `keyEvidence` items in arm B carry a resolved
  citation, escalate before closing.
- **A2** — Adding five optional fields does not raise turns, tokens or validation failures by a
  material amount. The harm check reports all three.
- **A3** — The decision card fits 1,000 characters for every summary in the local corpus, without
  cutting a sentence. Phase 1 checks this offline against `.data/`.
- **A4** — Each scenario's compromised entities can be read off its existing `summary` without new
  judgement. If one is ambiguous, it gets no `compromisedEntities` field and is reported as such.
- **A5** — The D3 wording fixes the bob.jones and jane.smith contradiction without costing
  `disabled-account-signins` its `confirmed-compromise`. AC13 checks both.

### 4.3 Design details

**Submit schema** (`apps/investigator/src/contracts/summary.ts`, TypeBox; the new fields are all
optional):

```ts
decisive?:     String(1..300)
falsifier?:    String(1..250)
openQuestion?: { ask: String(1..200), who: "user"|"asset-owner"|"admin"|"t2" }   // additionalProperties: false
benignBasis?:  "rule-misfire" | "authorised-activity"
entities?:     Array<{ value: String(1..120),
                       kind:  "account"|"host"|"ip"|"domain"|"app"|"file"|"other",
                       state: "compromised"|"targeted-only"|"clean"|"unknown" }>(0..8)
```

The descriptions of `tpPercent`, `keyEvidence` and `researchDone` change. `tpPercent` becomes the
likelihood the activity is malicious (D9). `keyEvidence` and `researchDone` state the citation form
and the evidence rule (D4, D5).

**Record** (`apps/investigator/src/contracts/run.ts`). `InvestigationSummaryRecord` gains the same
fields, all optional. Zod would otherwise strip them silently on write. `InvestigationResult` gains
two optional fields:

- `citedQueries`: `{ queries: {id, source, kql}[≤8], web: {id, url}[≤8] }`;
- `citations`: `{ resolved: int, unresolved: int }`.

**Citation flow.**

1. `createInvestigationTools` holds one counter per investigation.
2. `query-security-data.ts` prefixes its result text with `[qN] `. `web-search.ts` and `web-fetch.ts`
   prefix theirs with `[wN] `, outside the `<web_content>` envelope, so untrusted content cannot
   forge an id.
3. The harness already maps `toolCallId` to the query text (`harness.ts:372-384`). It extends that
   map to `id → { source, kql } | { url }`.
4. On a valid submission, the harness scans `keyEvidence` and `researchDone` for
   `\[(q|w)\d+\]`, resolves the ids, fills `citedQueries` in order of first citation up to the
   bounds, and counts what did not resolve.

Untrusted text can contain a literal `[q3]`. That is harmless, because the id resolves only to a
call made in this run.

**Comment** (`publish.ts`). One layout. The brief form is the full form with lower bounds:

```text
Automated investigation — 25% likely malicious; impact none.
Not malicious: authorised user activity.                      ← benignBasis, when present
<decisive, or the leading-side reason>
Key evidence:
- <keyEvidence[0..2], citation tokens stripped>
Open question (asset owner): <openQuestion.ask>               ← when present
Would change the verdict: <falsifier>                         ← when present and room
What happened: <whatHappened, cut at a sentence boundary>     ← last, takes the remaining room
Automated agent; this alert's status and classification are unchanged.
```

The order puts decision facts before narrative, so cutting removes narrative first. Defanging stays
before any cut. No word from the forbidden list appears, and "Not malicious:" replaces any
classification vocabulary.

**Console.**

- `verdictHead` draws impact.
- `verdictBand` imports `BANDS` (D12).
- The detail pane gains, in order:
  1. the derived classification label (D9);
  2. decisive / falsifier / open question;
  3. entities grouped by state;
  4. key evidence with each citation expandable to its KQL from `citedQueries`.
- Older runs show none of these sections.
- The console shows only query *text* from the artifact and never interprets results
  (AGENTS.md §10, roadmap §5).

**Prompt** (`instructions.ts`).

- The impact paragraph is reworded per D3.
- A short "What counts as evidence" paragraph per D4.
- The "Your assessment" paragraph names the new fields and their one-line purpose.
- It asks for an `openQuestion` whenever the split is 41–59, and for `benignBasis` whenever it is
  ≤40.

**`evaluate`.**

- `scripts/evaluate/report.ts` prints the D13 columns. The entity comparison is case-insensitive and
  uses the UPN local part.
- `condition.ts` already infers the submission shape when a run has no provenance. It learns the new
  shape's fields.

### 4.4 Platform facts

- **F1** — Graph caps an incident comment at 1,000 characters. *Verified*: measured on the live
  tenant, recorded in ADR 013 §8 and `INCIDENT_COMMENT_MAX_CHARS` (`packages/contracts/src/analyst.ts`).
- **F2** — Defender shows a plain-text incident comment with its line breaks intact. *Unverified*
  for the new layout's line structure, although PRD-10 published plain text. AC12 depends on it.
- **F3** — Pi validates optional nested TypeBox objects and enums with `additionalProperties: false`,
  and returns a violation to the model as a correctable tool error. *Unverified* for nested objects:
  today's schema has none. AC8 depends on it. Phase 3 proves it before anything builds on it.

## 5. Phasing

**Phase 1 — Comment and console.** No hash moves. This phase:

- rebuilds `renderBrief`/`renderFindings` as the D11 card from the *current* fields;
- strips citation tokens defensively;
- removes the false closing line;
- moves `BANDS` into `@soc/contracts` (D12);
- draws impact in `verdictHead`;
- fixes the stale docstrings in `format.ts` and `main.ts`;
- checks A3 against the local corpus.

*Exit:* AC1–AC4 green, `bun run check` green, and `promptHash` and `submissionHash` unchanged
(`provenance.test.ts` untouched).

**Phase 2 — Prompt.** The D3 impact wording, the D4 evidence rule. `promptHash` moves, and no run is
measured (D2).

*Exit:* `bun run check` green with the pinned hash updated, and the prompt diff shown.

**Phase 3 — Contract, citations, record, console, `evaluate`.** This phase:

1. Proves F3 first, with a scripted-model submission that carries an invalid nested field.
2. Adds the D8 fields and the D5–D7 citation flow.
3. Extends the record.
4. Adds the console sections.
5. Adds `compromisedEntities` to the scenarios and the D13 columns.
6. Extends the Phase 1 card with the new fields.
7. Writes ADR 018.

*Exit:* AC5–AC11 green, `bun run check` green, and ADR 018 committed as Accepted.

**Phase 4 — Measure and publish.** It runs the D14 harm check and publishes one Phase-3 comment to
the Defender test tenant.

*Exit:* AC12–AC13 green. §6 records the harm-check verdict and the measures, and A1 is either held
or escalated.

## 6. Success criteria / Metrics

The baselines are from the framing audit of the local corpus (2026-12-20). Phase 4 re-measures them
on arm B with the D13 columns and the harm check:

| Measure | Baseline | Expectation |
|---|---|---|
| Harm check: classes worse after Holm | — | 0 (ship rule) |
| bob.jones/jane.smith draws with ≤40 TP and `confirmed-compromise` | present in the corpus (part of the 33) | 0 |
| `disabled-account-signins` impact = `confirmed-compromise` | arm A rate | not lower |
| `keyEvidence` items citing documentation | 65 runs | reported; expected near 0 |
| `keyEvidence` items with ≥1 resolved citation | n/a | ≥50% (A1) |
| `openQuestion` present, inconclusive scenarios | n/a | reported |
| False compromise on the two FP scenarios | n/a | reported; expected 0 |
| Turns, tokens, validation failures per investigation | arm A | reported (A2) |
| Comments cut mid-sentence (corpus, offline) | 93% of narratives cut | 0 |

## 7. Observability

- The artifact records `citations.{resolved, unresolved}`, a fixed-size counter (ADR 008 §1).
- `evaluate` prints the D13 columns per scenario and per condition.
- Publication failures are already recorded on the artifact (PRD-10 §4.2). Nothing new is needed.

## 8. Legacy removal checklist

- [ ] The 30–70 `verdictBand` in `apps/console/src/view/format.ts`, and its stale "matches evaluate"
      docstring.
- [ ] The false closing line in `renderBrief` ("…the queries behind them are in the run artifact").
- [ ] The `clip(whatHappened, 420)` cut in the middle of a sentence.
- [ ] The `verdictHead` docstring that claims impact is drawn, made true or removed.

## 9. Acceptance criteria

- [ ] **AC1** — Given the bob.jones summary from a real run (fixture captured from `.data/`, dated
      beside it), When `findingsComment` renders it for a Defender incident, Then the body is at
      most 1,000 characters. It states the TP split and the impact, shows the leading-side reason,
      ends on a whole sentence, contains no `[q`/`[w` token and no forbidden word, and does not
      claim queries are in the artifact. _(test: unit, fixture captured from the local run corpus)_
- [ ] **AC2** — Given every completed summary in the local corpus, When each is rendered for a
      Defender incident, Then all of them are at most 1,000 characters and none ends mid-sentence;
      the command prints the counts. _(test: integration, the local run corpus)_
- [ ] **AC3** — Given runs at 35, 40, 41, 59 and 60% TP, When the console and `evaluate` classify
      them, Then both return the same band for every one. _(test: unit)_
- [ ] **AC4** — Given a run at 25% TP with impact `contained`, When the console opens it, Then the
      rendered verdict head shows the false-positive band and the impact. _(test: e2e, OpenTUI test
      renderer)_
- [ ] **AC5** — Given an investigation with a scripted model over the Kusto Emulator, When it runs
      two security queries and one web fetch, Then the model receives results that begin `[q1]`,
      `[q2]` and `[w1]`. A second investigation in the same sweep starts again at `[q1]`.
      _(test: integration)_
- [ ] **AC6** — Given a scripted model that cites `[q1]` and the nonexistent `[q9]` in `keyEvidence`,
      When it submits, Then the investigation completes on that submission without another turn.
      The artifact's `citedQueries` holds q1's KQL and source only, and `citations` is
      `{ resolved: 1, unresolved: 1 }`. _(test: integration)_
- [ ] **AC7** — Given a run with 40 cited queries, some longer than 2,000 characters, When the
      artifact is written, Then `citedQueries` holds at most 8 queries and 8 web entries, no `kql`
      exceeds 2,000 characters, and no query result appears anywhere in the artifact.
      _(test: unit)_
- [ ] **AC8** — Given a scripted model that submits `openQuestion.who: "ceo"`, When Pi validates it,
      Then the model gets a correctable tool error, and its corrected resubmission completes the
      investigation. _(test: integration)_
- [ ] **AC9** — Given the legacy artifacts `apps/investigator/test/fixtures/runs/gen-1…gen-5`, When
      the console and `evaluate` read them, Then they parse, score as before, and render with no new
      section. _(test: unit)_
- [ ] **AC10** — Given a run carrying `decisive`, `openQuestion`, `benignBasis: authorised-activity`
      at 20% TP, three entities, and `citedQueries`, When the console opens it, Then the detail pane
      shows the BenignPositive label, the open question with who can answer it, and the entities
      grouped by state. Expanding the first evidence item's citation shows its KQL.
      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC11** — Given the stored runs and scenarios with `compromisedEntities`, When
      `bun run evaluate` runs, Then it prints citation resolution, false and missed compromise, and
      open-question presence on inconclusive scenarios. Every verdict and impact score is identical
      to the same command before this PRD. _(test: integration)_
- [ ] **AC12** — Given a Phase-3 summary from a live run, When the comment is published to an
      incident in the Defender test tenant and read back through Graph, Then the text read back is at
      most 1,000 characters, keeps the card's line breaks, and contains no citation token and no
      forbidden word. _(test: live, the Defender test tenant)_
- [ ] **AC13** — Given the D14 harm check (14 scenarios × 3 draws per arm, `gpt-5.6-luna`), When arm B
      is compared with arm A, Then no class is worse after Holm. No bob.jones or jane.smith draw pairs
      ≤40 TP with `confirmed-compromise`. `disabled-account-signins` keeps `confirmed-compromise` at
      no lower a rate than arm A. §6 records the citation, open-question, entity and cost measures.
      _(test: live, model of record)_

## 10. Open questions

1. **Does Phase 3 wait for the T1/T2 analyst review?** Roadmap §5 says to commit to a layout only
   after analysts decide faster with it. *Recommendation:* do not wait. Every Phase 3 field is
   optional and additive. The layout is renderer-only and can change after the study without moving
   a hash, and Phase 1 gives the study its first concrete version. This needs your word at build
   approval.
2. **Credits for Phase 4.** AC13 needs up to 84 investigations on `gpt-5.6-luna`, or 42 if arm A
   reuses matching `bench-prd13` runs. The roadmap notes that the company world's baseline is
   already waiting on credits. If none are available, AC13 is carried and Phase 4 waits.
3. **Defender test-tenant access for AC12.** The credentials and an incident to comment on are
   needed at Phase 4. If they are unavailable, AC12 is carried.

## 11. References

- Roadmap §5 "Assessment Contract — What the Console Cannot Show" and its priority item "Rework the
  analyst-facing output".
- ADR 005 §1 (submission fields, `nextAction` removal), ADR 008 §1 and §7 (artifact bound, bands),
  ADR 013 §8 (comment cap), PRD-10 §3 / §4.1 D5 (publication fence).
- Ground truth: `fixtures/scenarios/{disabled-account-signins,aws-bob-jones-readonly,phishing-quarantined}.json`
  for D3.
- External sources from framing:
  - Dropzone investigation docs (docs.dropzone.ai);
  - Microsoft Security Copilot Triage Agent (learn.microsoft.com/security/agentic-security/triage-agent);
  - Google SecOps triage agent (docs.cloud.google.com/chronicle/docs/secops/triage-agent);
  - Prophet "How to evaluate AI SOC analysts";
  - CrowdStrike on confidence calibration;
  - arXiv 2503.02065 (analyst explanation needs);
  - arXiv 2511.13860 (Phishing Triage Agent randomized trial).
