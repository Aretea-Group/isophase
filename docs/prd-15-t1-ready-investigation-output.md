# PRD-15 — T1-ready investigation output

**Status:** Draft — design reviewed 2026-12-20 (two rounds; r2 findings applied, the blocking D11 budget fixed with per-part caps), awaiting build approval
**Depth:** Deep. It changes the submit contract that the run record, the console, `evaluate` and
the published comment all read. It amends two accepted ADRs (005 §1, 008 §1 and §6) and one
AGENTS.md rule (§10). It also changes text published to a live Defender tenant.
**Produces:** ADR 018 — T1 assessment contract. ADR 017 is taken on the local `local/benchmark`
branch.
**Amends:**

- ADR 005 §1: the submission fields.
- ADR 008 §1 and §6: a bounded block of cited query text joins the artifact.
- AGENTS.md §10: a successful result's text gains a leading citation id.

It changes the comment layout in `apps/investigator/src/publish.ts` without moving PRD-10 §3's
fence. It delivers part of roadmap §5: the evidence citations, and a way to *express* Benign True
Positive without scoring it. The analyst-facing rework also gets a concrete artifact to review.

## 1. Purpose

A Tier 1 (T1) analyst has a few minutes per alert. In that time they decide whether to close it as
a false positive, close it as expected activity, close it as a true positive with no impact,
escalate, contain, or ask one person one question. The agent's submission makes that decision
harder than it should be. The figures below come from an audit of 778 completed runs in the local
corpus (`.data/`, almost all `gpt-5.6-luna`), made during framing on 2026-12-20.

- **The reasons contradict the verdict.** In 239 of 248 low-TP runs, `tpReason` argues *against* a
  true positive. Its description ("Why the evidence supports a true positive") forces the model to
  argue for a verdict it has rejected.
- **The impact is wrong.** On the two read-only AWS false-positive scenarios, 23 of 24 recorded
  draws report an impact other than `none`. Eight of those are `unknown` and 15 are
  `confirmed-compromise`. The prompt tells the model to judge impact "on what the activity as a
  whole accomplished" (`instructions.ts:38`). So a *different* actor's compromise of the same AWS
  account becomes this alert's impact. Separately, an adware browser that Defender blocked was
  reported as `confirmed-compromise`.
- **The evidence cannot be traced to a query.**
  - Items name a table but never the query.
  - 65 runs cite Microsoft documentation as evidence.
  - One run cites a vendor's own `false_positive` status as proof.
  - The query text exists only in the trace, and traces are off by default.
- **The Defender comment drops the reason and the story.**
  - It cuts `whatHappened` at 420 characters. 93% of those texts are longer, so the comment usually
    ends mid-sentence. In bob.jones the cut lands exactly on the one actionable fact.
  - It never shows `fpReason`.
  - Its closing line says "the queries behind them are in the run artifact". That is false twice:
    the artifact holds no queries (ADR 008 §1), and a Defender reader cannot reach a local file.
- **The console disagrees with `evaluate`.** The console treats 30–70 as inconclusive
  (`apps/console/src/view/format.ts:176`). `evaluate` uses 41–59 (`scripts/evaluate/scoring.ts`,
  ADR 008 §7). The console's verdict head never draws impact
  (`apps/console/src/ui/panes/main.ts:76-98`), although its docstring says it does.
- **Nothing tells the T1 which entity to act on, or what is still unknown.** Two things are buried
  in prose: the fact that would settle an inconclusive case, and the compromised account when it is
  not the one the alert names.

External research during framing points the same way. AI-SOC products put the verdict first,
accept an honest "inconclusive", tie each claim to a query a human can re-run, and keep detail one
click away. Microsoft's Phishing Triage Agent trial (arXiv 2511.13860) has one more finding.
Analysts were 29 points more likely to miss a planted false negative when the agent called it
benign. A benign verdict therefore has to show what was ruled out, and what was compromised
elsewhere.

## 2. Goals

- **G1 — The comment is a decision card.** It shows the verdict, the impact and the reason for the
  leading side. It also shows any compromised entities, the strongest evidence, and the open question
  or what would change the verdict. Its parts are dropped in a fixed order. It never cuts a sentence
  and claims nothing false.
- **G2 — The console agrees with `evaluate`.** Both use one band definition, and the console's
  verdict head shows impact.
- **G3 — Impact and evidence mean one thing each.**
  - Impact is the immediate outcome of the detected technique, from the same actor, against this
    target or another one.
  - Evidence is a fact from telemetry. Documentation and a vendor's disposition are not evidence.
- **G4 — Every evidence item can lead to the query behind it.** The query text is carried in the run
  artifact in a block of fixed maximum size. Citing does not change how a query result is
  classified.
- **G5 — The submission carries what the T1 is missing:**
  - the decisive fact;
  - what would change the verdict;
  - the open question and who can answer it;
  - why it is not malicious, when it is not;
  - the affected entities, each with a state.
- **G6 — `evaluate` sees the new facts and scores the old ones the same way.** It reports citation
  resolution, wrong and missed compromise, and open-question presence. Verdict and impact pass/fail
  are unchanged.
- **G7 — No harm, measured on impact as well as verdict.** The harm check gains a per-scenario
  impact-match member, and shows no member worse.

## 3. Non-Goals

- **Verdict semantics.** The `tpPercent` bands, the `impact` enum and how they are scored stay as
  they are. A Benign True Positive *classification* that relabels bob.jones and jane.smith belongs
  to roadmap §5's 2.0 change.
- **A timeline, and enumerated hypotheses.** Both stay in roadmap §5 until analyst evidence asks for
  them.
- **Retiring `tpReason`/`fpReason`, or merging `keyEvidence` and `researchDone` into a typed claims
  list.** That is Stage 2, gated on this PRD's data (roadmap §5). This PRD only rewords their
  descriptions (D9).
- **Writing to Defender.** No classification, status, determination or recommended action is
  written to Defender. PRD-10 §3's fence stays.
- **A `nextAction` field.** `openQuestion` takes its place (D10).
- **The T1/T2 analyst study.** It is a human track in roadmap §5. This PRD gives it something
  concrete to review.
- **Scoring `benignBasis`.** The 14 scenarios contain two benign cases, both authorised activity.
  Scoring it belongs to the company world's answer key on `local/benchmark` (PRD-14), as a
  follow-up there.
- **Comparing cited KQL with `discriminatingEvidence`.** `evaluate` never does this; the fence is
  in ADR 018. Ground truth flows one way (AGENTS.md §3).
- **Traces on by default.** This was the alternative rejected in D7.
- **Sorting or routing the console queue.** This is roadmap §6, recorded here as research input.

## 4. Design

### 4.1 Decisions (locked)

- **D1 — Settle the risky bets first.**
  - Phase 1 changes the comment and the console from the *current* fields. It moves no hash and can
    merge on its own.
  - Phase 2 builds the agent-facing contract: prompt, schema, citation ids and the record. It ends
    in a small live pilot that gates the rest.
  - Phase 3 builds what reads the contract: the console sections, `evaluate`, the harm-check member
    and the full card.
  - Phase 4 measures and publishes.

  *Rationale:* whether the model cites, and whether the new impact wording works, decide whether the
  console and `evaluate` work is worth building.
- **D2 — The measurement condition moves once.**
  - Phase 2 moves `promptHash` and `submissionHash` together.
  - The pilot runs under that condition.
  - If the pilot forces a wording change, its runs are discarded and the condition moves once more,
    before any harm-check run.
  - Phases 2–4 stay on one unmerged branch until the harm check passes.
- **D3 — Impact is the immediate outcome of the detected technique itself.** That means the same
  technique, from the same actor, against this target or another one.
  - For a sign-in, the outcome is access, or none.
  - For a message, the outcome is delivery, which on its own is reach and rates `none`.
  - For execution, the outcome is what ran.

  Anything that followed is a later stage and not this alert's impact, even if this technique
  enabled it: credential use, takeover, persistence, exfiltration. Another actor's activity on the
  same accounts or hosts is not this alert's impact either. Activity that a control blocked rates
  `none`, or `contained` if it was reverted. Compromise that is not this alert's impact reaches the
  T1 through entity state (D8) and the card's "Compromised" line (D11). *Rationale:* this is the
  reading the ground truth encodes, and the other 12 scenarios agree with it.
  - `disabled-account-signins` is `confirmed-compromise`. The same sign-in technique from the same
    address gained access as adelev.
  - `aws-bob-jones-readonly` is `none`. mirage compromised the account, but mirage is another actor.
  - `phishing-quarantined` is `none`. The campaign's mail to mirage was delivered, and delivery is
    reach. mirage's takeover is a later stage, even though that mail enabled it.
- **D4 — The prompt defines evidence.**
  - Evidence is a telemetry fact.
  - Documentation, schema descriptions, and a vendor's or Sentinel's own alert status are context,
    never evidence.
  - Each item names its table and filter, and cites its call (D5).
- **D5 — Citation ids are issued by the tool layer and cited inline.**
  - Only a *successful* `query_security_data`, `web_search` or `web_fetch` call gets an id: `q1`,
    `q2`, … for queries and `w1`, … for web calls.
  - Ids are numbered per investigation, in the tool layer's own registry: `id → { source, kql }`
    for a query, `{ query }` for a search, `{ url }` for a fetch. The registry is not the harness's
    pending-call map, which is deleted on completion and never knows the resolved source.
  - The id leads the result text as `[qN] `, in a format held in one constant. That constant is
    hashed into `promptHash` the way `REPAIR_PROMPT` is (`provenance.ts:122`).
  - The query-outcome classifier strips the marker before parsing, as it already does for
    `COLUMN_REPAIR_MARKER`.
  - The model cites by writing `[q3]` in `keyEvidence` and `researchDone` strings.
- **D6 — Unknown citation ids are dropped and counted, never rejected.** A bad id costs no extra
  turn. The artifact records `citations: { resolved, unresolved }`.
- **D7 — A bounded `citedQueries` block, for cited calls only.**
  - Up to 8 query entries `{ id, source, kql }`. Each `kql` is at most 2,000 characters and is cut
    with a marker if longer.
  - Up to 8 web entries `{ id, query }` or `{ id, url }`.
  - No results, ever.

  ADR 018 amends ADR 008 §1 ("no KQL text") and §6 to allow at most eight cited queries. The intent
  of §1, that the block must not grow with the investigation, holds. *Rejected alternative:* traces
  on by default. Traces are unbounded, carry results, and are opt-in today (`INVESTIGATOR_TRACE`).
- **D8 — Five new submit fields, all optional** in the tool schema and in the record:
  - `decisive` (≤300 characters);
  - `falsifier` (≤250);
  - `openQuestion { ask ≤200, who: user | asset-owner | admin | t2 }`;
  - `benignBasis` (`rule-misfire | authorised-activity`, used when `tpPercent` ≤ 40);
  - `entities` (≤8 of `{ value ≤120, kind: account | host | ip | domain | app | file | other, state:
    compromised | targeted-only | attacker-controlled | clean | unknown }`). `attacker-controlled`
    covers the actor's own infrastructure: source addresses, sender domains, payload files. It never
    counts as compromise.
- **D9 — Every verdict description is reworded in the same hash move.**
  - `tpPercent` and `fpPercent` become the likelihood the activity is, or is not, malicious.
  - `tpReason`/`fpReason` become "the strongest evidence for this side, stated even when this side
    lost". They no longer read as an argument for that side.
  - The `impact` description follows D3 in both the schema and the prompt.
  - Bands and scoring do not change.
  - The console derives an `AnalystClassification` label for display only:

    | `tpPercent` | Label |
    |---|---|
    | ≥60 | TruePositive |
    | 41–59 | Undetermined |
    | ≤40 with `authorised-activity` | BenignPositive |
    | ≤40 otherwise | FalsePositive |

    It is never written to Defender.
- **D10 — `openQuestion` replaces `nextAction`.** ADR 018 records how it answers ADR 005 §1 and
  PRD-10's fence:
  - it is scored, as presence on inconclusive scenarios;
  - it asks about a fact and recommends no remediation;
  - it is bounded and optional;
  - it states uncertainty, not an action.
- **D11 — The comment is a deterministic card with capped parts and a fixed drop order** (§4.3).
  - These parts are never dropped, and each has a cap:

    | Part | Cap |
    |---|---|
    | Headline, including `benignBasis` as "(leading explanation: authorised activity)" or "(… detection misfire)" | 110 |
    | Reason: `decisive`, or the leading side's reason; at 41–59 both sides, ≤150 each | 300 |
    | "Compromised:" line, entities in state `compromised` only, then "+N more" | 120 |
    | First evidence item | 280 |
    | Closing line | 70 |

    With the marker (≤54 for a 40-character alert id), labels and line breaks, the set is at most
    about 960 characters.
  - The other parts are dropped bottom-up when space runs out: the narrative first, then evidence
    items 3 and 2, then the falsifier, then the open question. At ≤40, the falsifier ranks above
    evidence items 2–3.
  - A capped or cut part ends at the last sentence boundary inside the cap. If there is none, it ends
    at the last word boundary followed by "…".
  - Citation tokens are stripped, and every published field is defanged, the new ones included.
  - "Leading explanation" states a basis, not a determination.
- **D12 — One band definition, in `@soc/contracts`.** `BANDS` moves out of
  `scripts/evaluate/scoring.ts`, and the console and `evaluate` both import it. The legacy 30–70
  band stays in `scoring.ts`, for `band⁰` only.
- **D13 — `evaluate` reports more and scores the same.**
  - Scenario files gain an optional `compromisedEntities: string[]` listing victim assets only, and
    the `Scenario` Zod schema learns the field (`apps/mock-sentinel/src/scenarios/scenarios.ts:43`).
  - *Missed compromise* is measured against the scenario's own list.
  - *Wrong compromise* is an entity marked `compromised` that appears in no scenario's list, so
    marking mirage compromised in bob.jones is correct. `attacker-controlled` entities count
    towards neither measure.
  - Also reported: citation resolution, *table match* (whether a cited query reads a table the
    evidence item names, comparing the agent's text with the agent's call), and open-question
    presence on inconclusive scenarios.
  - Verdict and impact pass/fail are untouched. This is the AGENTS.md §15 change to what `evaluate`
    reports; the framing approved it.
- **D14 — The harm check is the measurement, and it can see impact.**
  - `scripts/harm-check.ts` gains a paired, pre-registered impact *miss-rate* member. It is
    lower-is-better, like the others. A failed or unscored draw counts as a miss. It sits alongside
    Brier and the query-failure classes, under the same Holm correction.
  - The family test cannot see one scenario collapsing. So two guard scenarios,
    `disabled-account-signins` and `phishing-quarantined`, get 6 arm-B draws each and pre-registered
    floors: at least 3 of 6 must match the key. At baseline rates that passes about 87% of the time,
    and about 29% if the rate halves.
  - Pilot runs never enter arm B.
  - The check runs 14 scenarios × 3 draws per arm on `gpt-5.6-luna`.
  - Arm A is `main`. It reuses runs whose condition key matches and draws new ones only for the
    rest.
  - Arm B is this branch.
  - The ship rule is no member worse after Holm, both guard floors met, and the D3 target below.
  - The target D3 exists for is ≥3 of 6 bob.jones and jane.smith draws returning `none`. The baseline
    is 1 of 24, so this difference is detectable at this size. Smaller per-scenario changes are not.
- **D15 — Failure path.**
  - If the pilot misses its gate, the agent-facing wording is revised once and re-piloted. A second
    miss escalates.
  - If the harm check fails, Phases 2–4 do not merge. Phase 1 stands on its own.

### 4.2 Assumptions (load-bearing)

- **A1** — When a successful result starts with its id and the prompt asks for citations, the model
  cites real calls. The pilot gate (AC10) requires two things. At least half of `keyEvidence` items
  carry a resolved citation. Of those, at least three quarters are table matches. That second
  condition stops a model that appends `[q1]` to everything from passing.
- **A2** — Five optional fields do not raise turns, tokens or validation failures by a material
  amount. The harm check reports all three.
- **A3** — With the D11 caps, the card fits in 1,000 characters for every corpus summary, and for
  a summary with every field at schema maximum, without dropping a never-dropped part. A real
  failure case for the uncapped design exists in `.data/research/prd14-phase0/`: 58% TP, with
  reasons of 243 and 314 characters. AC2 and AC14 check this.
- **A4** — Each scenario's compromised entities can be read off its existing `summary`. A scenario
  where they cannot gets no list and is reported.
- **A5** — The D3 wording moves bob.jones and jane.smith to `none` without costing
  `disabled-account-signins` its `confirmed-compromise`, or `phishing-quarantined` its `none`. The
  pilot smoke-tests this, and the harm check's guard floors decide it.

### 4.3 Design details

**Submit schema** (`apps/investigator/src/contracts/summary.ts`, TypeBox). The new fields are
optional. Nested objects set `additionalProperties: false`.

```ts
decisive?:     String(1..300)
falsifier?:    String(1..250)
openQuestion?: { ask: String(1..200), who: "user"|"asset-owner"|"admin"|"t2" }
benignBasis?:  "rule-misfire" | "authorised-activity"
entities?:     Array<{ value: String(1..120),
                       kind:  "account"|"host"|"ip"|"domain"|"app"|"file"|"other",
                       state: "compromised"|"targeted-only"|"attacker-controlled"|"clean"|"unknown" }>(0..8)
```

Descriptions change per D9. `keyEvidence` and `researchDone` state the citation form and the
evidence rule (D4).

**Record** (`apps/investigator/src/contracts/run.ts`).

- `InvestigationSummaryRecord` gains the same fields, optional. Zod would otherwise strip them on
  write.
- `InvestigationResult` gains `citedQueries` (D7) and `citations` (D6), also optional.

**Citation flow.**

1. `createInvestigationTools` creates one registry per investigation.
2. Each tool registers on success and prefixes its text. Web tools put the prefix outside the
   `<web_content>` envelope.
3. Ids are allocated synchronously when a call settles, so parallel calls get distinct ids.
4. On a valid submission, the harness reads the registry. It resolves the
   `\[(q|w)\d+\]` tokens in `keyEvidence` and `researchDone`, fills `citedQueries` in order of first
   citation up to the bounds, and counts the tokens that do not resolve.
5. A literal `[q3]` in attacker text is harmless, because ids resolve only to calls this run made.

**Comment** (`publish.ts`). One layout, which the brief and full forms share. The full form, for
Sentinel alerts (30,000 characters), keeps every section and adds `researchDone`. The brief form
for Defender incidents applies D11's drop order to fit 1,000 characters.

```text
Automated investigation — 25% likely malicious (leading explanation: authorised activity); impact none.
<decisive, or the leading side's reason; ≤300>
Compromised: mirage (account)                                 ← state=compromised only, ≤120, "+N more"
Key evidence:
- <keyEvidence[0] ≤280, then [1..2]; citation tokens stripped>
Would change the verdict: <falsifier>
Open question (asset owner): <openQuestion.ask>
What happened: <whatHappened, cut at a sentence boundary>
Automated agent; this alert's status and classification are unchanged.
```

`defangSummary` covers every field that is published. The forbidden-word test gains
"Not malicious".

**Console.**

- `verdictHead` draws impact.
- `verdictBand` imports `BANDS`.
- The detail pane adds, in this order:
  1. the D9 label;
  2. decisive, falsifier and open question;
  3. entities grouped by state;
  4. key evidence, where each citation expands to its KQL, query or URL from `citedQueries`.
- Older runs show none of these.
- The console shows query *text* only and never interprets results.

**Prompt** (`instructions.ts`).

- The impact paragraph follows D3.
- A "What counts as evidence" paragraph follows D4.
- The assessment paragraph names each new field in one line. It asks for `openQuestion` at 41–59,
  for `benignBasis` at ≤40, and for every entity marked `compromised`, wherever it is.

**`evaluate` and the harm check.**

- `report.ts` prints the D13 columns. Entity comparison is on the full value, case-insensitive.
  Local-part matching would span three unrelated tenants.
- `condition.ts` learns the new fields for shape inference.
- `harm-check.ts` gains the D14 impact member.

### 4.4 Platform facts

- **F1** — Graph caps an incident comment at 1,000 characters. *Verified*: measured on the live
  tenant and recorded in ADR 013 §8 and `INCIDENT_COMMENT_MAX_CHARS`
  (`packages/contracts/src/analyst.ts`).
- **F2** — Defender shows a plain-text incident comment with its line breaks intact. *Unverified*
  for the card's line structure. AC16 depends on it.
- **F3** — Pi validates optional nested TypeBox objects and enums, and returns a violation as a
  correctable tool error. *Unverified* for nested objects, because today's schema has none. AC8
  depends on it, and it is proved first in Phase 2.
- **F4** — The model-of-record provider accepts the extended tool schema (optional properties,
  nested objects, enums) without rejecting the request. *Unverified*. The faux provider cannot
  show it. AC10 depends on it.

## 5. Phasing

**Phase 1 — Comment and console from the current fields.** No hash moves.

- The D11 card, with the never-dropped set and the drop order applied to today's fields.
- The defanging and the forbidden-word additions.
- The false closing line removed.
- `BANDS` moved into `@soc/contracts`.
- Impact drawn in `verdictHead`.
- The stale docstrings fixed.

*Exit:* AC1–AC4 green and `bun run check` green. `promptHash` and `submissionHash` are unchanged,
and `provenance.test.ts` is untouched. This phase may merge on its own.

**Phase 2 — Agent-facing contract and pilot.**

1. F3 is proved first, with a faux-model submission carrying an invalid nested field.
2. Then the D3/D4 prompt, the D9 descriptions, the D8 fields, the D5–D7 citation registry, the
   prefix and the hashed marker, the classifier strip, and the record fields.
3. Then the pilot, a smoke test of 12 investigations on the model of record. Its n=2–3 checks catch
   only gross failure. The harm check decides.

   | Scenario | Draws |
   |---|---|
   | `aws-bob-jones-readonly` | 3 |
   | `aws-jane-smith-readonly` | 3 |
   | `disabled-account-signins` | 2 |
   | `phishing-quarantined` | 2 |
   | `sunburst-domain-inconclusive` | 2 |

*Exit:* AC5–AC9 green, `bun run check` green, and the AC10 gate met. If the gate is missed, D15
applies.

**Phase 3 — What reads the contract.**

- The console sections.
- `compromisedEntities` on the scenarios, and the `Scenario` schema.
- The D13 columns.
- The D14 harm-check member.
- The card extended with the new fields.

*Exit:* AC11–AC15 green and `bun run check` green.

**Phase 4 — Measure, publish, record.**

- The D14 harm check.
- One Phase-3 comment published to a fresh Defender test-tenant alert.
- ADR 018 written as Accepted, amending ADR 005 §1, ADR 008 §1 and §6, and AGENTS.md §10, with the
  D13 fence.

*Exit:* AC16–AC17 green and §6 filled in. The branch is ready to merge.

## 6. Success criteria / Metrics

The baselines come from the framing audit (778 runs) and from the reviewer's tally of 190 lab
summaries, both 2026-12-20. Phase 4 fills in arm B.

| Measure | Baseline | Expectation |
|---|---|---|
| Harm check: members worse after Holm (Brier, query classes, impact miss rate) | — | 0 (ship rule) |
| bob.jones + jane.smith draws with impact `none` | 1 of 24 | ≥3 of 6 |
| `disabled-account-signins` impact `confirmed-compromise` | 9 of 14 | ≥3 of 6 (guard floor) |
| `phishing-quarantined` impact `none` | 10 of 14 | ≥3 of 6 (guard floor) |
| Low-TP runs whose `tpReason` argues against TP (framing heuristic, run as a command) | 239 of 248 | reported; expected far lower |
| `keyEvidence` items citing documentation | 65 runs | reported; expected near 0 |
| `keyEvidence` items with a resolved citation, and how many of those are table matches | n/a | ≥50% resolved, ≥75% of those table matches (A1) |
| `openQuestion` present on inconclusive scenarios | n/a | reported |
| Wrong compromise on the two FP scenarios | n/a | reported; expected 0 |
| Turns, tokens and validation failures per investigation | arm A | reported (A2) |
| Corpus comments where a never-dropped part is missing or a sentence is cut | 93% of narratives cut | 0 |

## 7. Observability

- The artifact records `citations.{resolved, unresolved}`, a fixed-size counter (ADR 008 §1).
- `evaluate` prints the D13 columns per scenario and per condition.
- Publication outcomes are already recorded (PRD-10 §4.2).

## 8. Legacy removal checklist

- [ ] The 30–70 `verdictBand` in `apps/console/src/view/format.ts`, and its stale "matches evaluate"
      docstring.
- [ ] The false closing line in `renderBrief`.
- [ ] The `clip(whatHappened, 420)` cut that lands mid-sentence.
- [ ] The `verdictHead` docstring that claims impact is drawn, made true.

## 9. Acceptance criteria

- [ ] **AC1** — Given the bob.jones summary from a real run (fixture captured from `.data/`, dated
      beside it), When `findingsComment` renders it for a Defender incident, Then:
      - the body is at most 1,000 characters;
      - the headline, the leading-side reason (capped per D11), the first evidence item (capped)
        and the closing line are present;
      - any narrative section is a prefix of `whatHappened` ending at a sentence boundary;
      - no citation token and no forbidden word appears;
      - nothing claims queries are in the artifact.

      _(test: unit, fixture captured from the local run corpus)_
- [ ] **AC2** — Given every completed summary in the local corpus, When each is rendered for a
      Defender incident, Then every body meets AC1's conditions. That includes the 58% case named
      in A3. The command prints the count checked and the failures (zero). _(test: integration, the local run corpus)_
- [ ] **AC3** — Given runs at 35, 40, 41, 59 and 60% TP, When the console and `evaluate` classify
      them, Then both give the same band for each. _(test: unit)_
- [ ] **AC4** — Given a run at 25% TP with impact `contained`, When the console opens it, Then the
      rendered verdict head shows the false-positive band and the impact. _(test: e2e, OpenTUI test
      renderer)_
- [ ] **AC5** — Given a faux-model investigation over FixtureQL, When the model makes two successful
      queries, one failing query and one web fetch, Then:
      - the model receives results beginning `[q1]`, `[q2]` and `[w1]`;
      - the failing query has no id;
      - a second investigation in the sweep starts again at `[q1]`;
      - each prefixed result gets the same query-outcome class as the same result without the
        prefix, and as a pre-PRD trace fixture.

      _(test: integration, mocks the model)_
- [ ] **AC6** — Given a faux model that cites `[q1]`, `[w1]` (a `web_search`) and the nonexistent
      `[q9]`, When it submits, Then:
      - the investigation completes without another turn;
      - `citedQueries` holds q1's source and KQL, and w1's search query;
      - `citations` is `{ resolved: 2, unresolved: 1 }`.

      _(test: integration, mocks the model)_
- [ ] **AC7** — Given 40 cited calls, some with KQL longer than 2,000 characters, When the artifact is
      written, Then:
      - `citedQueries` holds at most 8 query entries and 8 web entries;
      - no `kql` is longer than 2,000 characters;
      - no query result appears anywhere in the artifact.

      _(test: unit)_
- [ ] **AC8** — Given a faux model that submits `openQuestion.who: "ceo"`, When Pi validates the
      submission, Then the model receives a correctable tool error, and its corrected resubmission
      completes the investigation. _(test: integration, mocks the model)_
- [ ] **AC9** — Given the citation-marker constant, When its format changes, Then `promptHash`
      changes, and so does the condition key derived from it. _(test: unit)_
- [ ] **AC10** — Given the Phase 2 pilot (12 investigations on the model of record), When it
      completes, Then all of the following hold (a smoke test; at n=2–3 these catch only gross
      failure):
      - the provider rejects no request for its schema;
      - at least 50% of `keyEvidence` items carry a resolved citation;
      - at least 75% of those citations are table matches;
      - at least 3 of the 6 bob.jones and jane.smith draws report impact `none`;
      - at least 1 of 2 `disabled-account-signins` draws reports `confirmed-compromise`;
      - at least 1 of 2 `phishing-quarantined` draws reports `none`.

      _(test: live, model of record)_
- [ ] **AC11** — Given the legacy artifacts `apps/investigator/test/fixtures/runs/gen-1…gen-5`, When
      the console and `evaluate` read them, Then they parse, score as before, and render with no new
      section. _(test: unit)_
- [ ] **AC12** — Given a run at 20% TP carrying `decisive`, `openQuestion`,
      `benignBasis: authorised-activity`, three entities (one compromised) and `citedQueries`, When
      the console opens it, Then:
      - the detail pane shows the BenignPositive label, the open question with who can answer it,
        and the entities grouped by state;
      - expanding the first evidence item's citation shows its KQL.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC13** — Given the stored runs and the scenarios with `compromisedEntities`, When
      `bun run evaluate` runs, Then:
      - it prints citation resolution, table match, wrong and missed compromise, and open-question
        presence;
      - a bob.jones run that marks mirage `compromised` and 203.0.113.77 `attacker-controlled`
        shows no wrong compromise;
      - every verdict and impact score is identical to the same command before this PRD.

      _(test: integration)_
- [ ] **AC14** — Given a summary with every field at maximum length and a compromised entity, When
      it is rendered for a Defender incident, Then:
      - the body is at most 1,000 characters;
      - every never-dropped part (D11) is present, within its cap;
      - the parts that were dropped follow the D11 order;
      - each capped or cut part is a prefix of its source, ending at a sentence boundary or with "…"
        after a word boundary;
      - an `attacker-controlled` entity never appears on the Compromised line.

      _(test: unit)_
- [ ] **AC15** — Given a URL in `decisive`, `falsifier`, `openQuestion.ask` and an entity value, When
      the comment is rendered, Then every one of them is defanged. _(test: unit)_
- [ ] **AC16** — Given a Phase-3 summary from a live run, and a Defender test-tenant incident that
      carries no prior agent marker, When the comment is published and read back through Graph,
      Then:
      - the outcome is `published`;
      - the text read back is at most 1,000 characters;
      - it keeps the card's line breaks;
      - it contains no citation token and no forbidden word.

      _(test: live, the Defender test tenant)_
- [ ] **AC17** — Given the D14 harm check, When arm B is compared with arm A, Then no member (Brier,
      query classes, impact miss rate) is worse after Holm. Both guard floors hold: at least 3 of 6
      arm-B draws match the key on `disabled-account-signins` and on `phishing-quarantined`. At
      least 3 of the 6 bob.jones and jane.smith draws report `none`. §6 records the remaining
      measures. _(test: live, model of record)_

## 10. Open questions

1. **Does Phase 3 wait for the T1/T2 analyst review?** Roadmap §5 says to commit to a layout only
   after analysts decide faster with it. *Recommendation:* no. Every new field is optional, and the
   layout is renderer-only, so it can change after the study without moving a hash. Phase 1 gives
   the study its first version. This needs your word at build approval.
2. **Credits.** The pilot needs 12 investigations. The harm check needs up to 96: 42 + 12 in arm B,
   because the guard scenarios run 6 draws, and 42 in arm A. That falls to 54 if arm A reuses runs
   with a matching condition key. All on `gpt-5.6-luna`. If no credits are available,
   AC10 and AC17 are carried, and Phases 3–4 wait.
3. **Defender test-tenant access for AC16.** It needs credentials and a fresh incident at Phase 4.
   Without them AC16 is carried.

## 11. References

- Roadmap §5 "Assessment Contract — What the Console Cannot Show", including its priority item
  "Rework the analyst-facing output".
- ADRs and earlier PRDs:
  - ADR 005 §1: submission fields, and the removal of `nextAction`.
  - ADR 008 §1, §6 and §7: the artifact bound, the trajectory, and the bands.
  - ADR 013 §8: the comment cap.
  - PRD-10 §3 and §4.1 D5: the publication fence.
- AGENTS.md §3 (ground truth flows one way), §10 (tooling), §15 (stop and ask).
- Ground truth for D3: `fixtures/scenarios/{disabled-account-signins,aws-bob-jones-readonly,phishing-quarantined,mirage-account-takeover}.json`.
- Code: `apps/investigator/src/query-outcomes.ts` (classifier, `COLUMN_REPAIR_MARKER`),
  `scripts/harm-check.ts` (members), `apps/investigator/test/harness.test.ts` (faux-model tier).
- External sources from framing:
  - Dropzone investigation docs (docs.dropzone.ai);
  - the Microsoft Security Copilot Triage Agent
    (learn.microsoft.com/security/agentic-security/triage-agent);
  - the Google SecOps triage agent (docs.cloud.google.com/chronicle/docs/secops/triage-agent);
  - Prophet, "How to evaluate AI SOC analysts";
  - CrowdStrike on confidence calibration;
  - arXiv 2503.02065 (what analysts need from explanations);
  - arXiv 2511.13860 (the Phishing Triage Agent randomized trial).
