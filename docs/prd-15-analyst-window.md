# PRD-15 — The analyst window

**Status:** Draft. Reworked 2026-12-20 around the analyst window, on the maintainer's word ("yes,
rework PRD-15 around the analyst window"). The design review of this version is pending.
**Depth:** Deep. The PRD:

- restructures the console's main pane;
- changes the submit contract and one tool's parameters, which the run record, the console,
  `evaluate` and the published comment read;
- flips the trace default;
- amends two accepted ADRs (005 §1 and §2, 008 §1 and §6) and AGENTS.md §10;
- changes text published to a live Defender tenant.

**Produces:** ADR 018 — The analyst window and its assessment contract. ADR 017 is taken on the
local `local/benchmark` branch.
**Amends:**

- ADR 005 §1: the submission fields.
- ADR 005 §2: traces are on by default; the artifact is still not a trace store.
- ADR 008 §1 and §6: a bounded block of cited query text joins the artifact.
- AGENTS.md §10: a successful result's text gains a leading citation id.
- The PRD-3 and PRD-5 tab set: four tabs become three.

It delivers part of roadmap §5: the evidence citations, the analyst-facing rework, and a way to
*express* Benign True Positive without scoring it.

## 1. Purpose

The analyst window is where a Tier 1 (T1) analyst decides about an alert. They can close it as a
false positive, close it as expected activity, close it as a true positive with no impact,
escalate, contain, or ask one person one question. Today that window does not support the
decision. The evidence below is a capture of the real console (130×48) on a bob.jones run from
`bench-prd13/arm-b`, combined with an audit of 778 local runs. Both are from 2026-12-20.

**The window splits the agent's work across two tabs and explains none of it.**

- *Agent stream* and *Activity* show the same 13 calls twice, once as a turn tree and once as a flat
  list. Neither says what a query was asking or what it found. The analyst reads
  `query_security_data  AWSCloudTrail` ten times, with `1.3k ch` and `$0.0013` beside it. Those are
  machine metrics, not investigation.
- The *Transcript* is raw KQL and JSON.
- Traces are off by default (`INVESTIGATOR_TRACE=false`). On an untraced run, all three tabs are
  empty, and a running investigation cannot be followed at all.

**The Verdict tab buries the decision.**

- Impact is never shown (`apps/console/src/ui/panes/main.ts:76-98`), although the docstring says it
  is.
- Below the split come nine lines of narrative, then "FOR — TRUE POSITIVE", which in this run
  argues *against* a true positive. The low-TP runs show the same pattern: in 239 of 248, `tpReason`
  argues the other way. Its field description forces the model to argue for a verdict it has already
  rejected.
- The key evidence starts below the fold.
- No evidence item links to the query behind it.
- The console treats 30–70 as inconclusive, while `evaluate` uses 41–59. So the same run reads
  differently in the two places.

**The assessment itself has gaps.**

- **Impact is wrong.** On the two read-only AWS false-positive scenarios, 23 of 24 recorded draws
  report impact other than `none`: 8 `unknown` and 15 `confirmed-compromise`. The prompt tells the
  model to judge impact "on what the activity as a whole accomplished" (`instructions.ts:38`), so a
  different actor's compromise of the same account becomes this alert's impact.
- **Some evidence is not evidence.** 65 runs cite Microsoft documentation as evidence.
- **The Defender comment cuts out the substance.** It cuts `whatHappened` at 420 characters, which
  usually lands mid-sentence. It never shows `fpReason`. Its closing line claims the run artifact
  holds the queries, which it does not.
- **Nothing says which entity to act on, or what is still unknown.**

Research during framing points the same way. AI-SOC products put the verdict first, accept an
honest "inconclusive", tie each claim to a query a human can re-run, and keep the detail one click
away. Microsoft's Phishing Triage Agent trial (arXiv 2511.13860) found that analysts were 29
points more likely to miss a planted false negative when the agent called it benign. So a benign
verdict has to show what was ruled out, and what was compromised elsewhere.

## 2. Goals

- **G1 — Three tabs, each with one job.**
  - **Case** answers "what do I decide?".
  - **Investigation** answers "what did the agent check, and what did each check find?". It merges
    Agent stream and Activity, and it is the tab to watch while a run is live.
  - **Raw** is the transcript, for audit only.
- **G2 — The Case tab puts the decision above the fold.** At 120×32 the first screen shows:
  - the verdict with its impact;
  - the decisive reason;
  - what would change the verdict;
  - the entities, each with a state;
  - the open question;
  - the first evidence item.

  Evidence and "checked, nothing found" link to the steps behind them. The narrative is collapsed at
  the bottom.
- **G3 — Each Investigation step reads as a check.** A step shows its purpose in the agent's own
  words, its table or source, its row count, whether the verdict cites it, and whether it failed.
  Pressing ⏎ shows the KQL and the raw result. Turns, tokens and cost move to a single footer line.
- **G4 — A running investigation can be followed.**
  - Traces are on by default.
  - While a run is live, the Case tab shows progress: step count and the latest step's purpose.
  - The Investigation tab grows step by step as the agent works.
- **G5 — The assessment fills the Case tab.** The submission carries:
  - the decisive fact and what would change the verdict;
  - the open question and who can answer it;
  - why the activity is not malicious, when it is not;
  - the entities, each with a state;
  - evidence that cites its step.

  Impact means the immediate outcome of the detected technique. Evidence means a telemetry fact.
- **G6 — The Defender comment is the Case tab in 1,000 characters.** Its parts are capped and drop
  in a fixed order. It never cuts mid-sentence and claims nothing false.
- **G7 — Older runs still open.** They parse and show every section they can. `evaluate` scores
  verdict and impact exactly as before. It also reports citation resolution, wrong and missed
  compromise, and open-question presence.
- **G8 — No harm, measured on impact as well as verdict.** The harm check gains an impact member,
  and it shows no member worse.

## 3. Non-Goals

- **Verdict semantics.** The `tpPercent` bands, the `impact` enum and their scoring stay as they
  are. A Benign True Positive *classification* that relabels bob.jones and jane.smith is roadmap
  §5's 2.0 change.
- **A timeline or enumerated hypotheses.** Both stay in roadmap §5 until analyst evidence asks for
  them. The Investigation tab's step order is the closest thing to a timeline this PRD ships.
- **Interpreting query results in the console.** A row count comes from the tool's own `details`,
  not from reading result rows (AGENTS.md §10, roadmap §5).
- **Retiring `tpReason`/`fpReason`, or merging `keyEvidence` and `researchDone`.** That is Stage 2,
  in roadmap §5. This PRD only rewords their descriptions (D9).
- **Writing to Defender.** Nothing writes classification, status, determination or a recommended
  action to Defender; PRD-10 §3's fence stays.
- **A `nextAction` field.** `openQuestion` takes its place (D10).
- **Sorting, routing or queue changes in the console.** Those belong to roadmap §6. The triage
  trial credits most of the speed gain to routing; that is recorded here as input for §6.
- **The T1/T2 analyst study.** It is a human track in roadmap §5, and this PRD gives it the window
  to review.
- **Trace retention or pruning.** Disk growth is noted in §7. A retention policy is roadmap §1
  work.
- **Scoring `benignBasis`.** It belongs to the company world's answer key on `local/benchmark`
  (PRD-14).
- **Comparing cited KQL with `discriminatingEvidence`.** Ground truth flows one way (AGENTS.md §3).

## 4. Design

### 4.1 Decisions (locked)

- **D1 — The window is built first, from today's data.**
  - **Phase 1** builds the three tabs, the Case layout, the Investigation steps and the new trace
    default from fields and traces that exist now. It moves no hash, and it can merge on its own.
  - **Phase 2** builds the agent-facing contract and ends in a live pilot that gates the rest.
  - **Phase 3** makes the window and `evaluate` read the new contract.
  - **Phase 4** measures and publishes.

  *Rationale:* most of the window's value needs no model change, and the analyst study can start on
  Phase 1.
- **D2 — Three tabs: Case, Investigation, Raw.**
  - Agent stream and Activity merge into Investigation. The turn grouping becomes a thin separator.
  - Investigation follows a live run, and ⏎ expands a step in place.
  - Transcript is renamed Raw and otherwise kept.
  - Keys `[`/`]` cycle three tabs.
- **D3 — The Case tab layout, top to bottom.**
  1. The verdict line: band, likelihood and impact.
  2. Decisive.
  3. Would flip.
  4. Entities by state.
  5. Open question.
  6. Evidence, each item with its step link.
  7. Checked, nothing found (`researchDone`), each line with its step link.
  8. The narrative, collapsed.

  For a run that predates Phase 3, the missing parts fall back:
  - **Decisive** falls back to the leading side's reason (both reasons at 41–59).
  - **Entities** fall back to the alert's entities, with no state shown.
  - **Step links** are absent.

  While a run is live, the Case tab shows `INVESTIGATING · N steps · latest: <purpose>` and the alert
  facts.
- **D4 — An Investigation step is one call, shown as a check.** Its columns are step number,
  citation id, purpose, table or source, rows, a cited marker, and a failed marker.
  - **Purpose** is the call's `purpose` argument (D8). For older traces it falls back to the
    existing argument summary.
  - **Rows** is `details.totalRows`. Zero rows are marked "empty". A failed call shows its error
    class.
  - The footer has one line: turns, tokens, cost and duration.
- **D5 — Traces are on by default.** `INVESTIGATOR_TRACE` defaults to `true`, and stream deltas stay
  off.

  *Rationale:* the Investigation tab and live following are the window's second job, and both need
  the trace. The reason for off ("the artifact is the durable output", PRD-2 §19) still holds: the
  artifact stays the scored record, and the trace stays optional to everything except display.

  *Cost:* about 400 KB per investigation (17 MB across 42 in `bench-prd13/arm-b`), on local disk,
  holding raw results. That is acceptable for
  a local, private corpus. ADR 018 records it, amending ADR 005 §2.

  *Rejected alternative:* a bounded step list in the artifact. It would grow toward ADR 008 §1's
  line and duplicate the trace.
- **D6 — Impact is the immediate outcome of the detected technique itself.** That means the same
  technique, from the same actor, against this target or another one.
  - For a sign-in, the outcome is access or none.
  - For a message, the outcome is delivery, which on its own is reach and rates `none`.
  - For execution, the outcome is what ran.

  Anything that followed is a later stage and not this alert's impact, even when this technique
  enabled it. Neither is another actor's activity. Activity that a control blocked rates `none`, or
  `contained` if it was reverted. Compromise elsewhere reaches the analyst through entity state and
  the Compromised line. *Rationale:* this is the reading all 14 scenario keys encode:
  - `disabled-account-signins` rates `confirmed-compromise`: the same sign-ins from the same address
    gained access as adelev.
  - `aws-bob-jones-readonly` rates `none`: mirage is another actor.
  - `phishing-quarantined` rates `none`: delivery to mirage is reach, and the takeover that followed
    is a later stage.
- **D7 — The prompt defines evidence.**
  - Evidence is a telemetry fact.
  - Documentation, schema descriptions, and a vendor's or Sentinel's own alert status are context,
    never evidence.
  - Each evidence item names its table and filter, and cites its step.
- **D8 — The agent-facing contract.**
  - **`purpose`** becomes a *required* parameter on `query_security_data`: "the question this query
    answers", 1–120 characters. It is required because a missing purpose leaves an unlabelled step.
    A Pi validation error costs one correction, and the harm check counts those.
  - **Five optional submit fields:**
    - `decisive` (≤300 characters);
    - `falsifier` (≤250);
    - `openQuestion { ask ≤200, who: user | asset-owner | admin | t2 }`;
    - `benignBasis` (`rule-misfire | authorised-activity`, used when `tpPercent` ≤ 40);
    - `entities`, up to 8 of `{ value ≤120, kind: account | host | ip | domain | app | file | other,
      state: compromised | targeted-only | attacker-controlled | clean | unknown }`.
      `attacker-controlled` marks the actor's own infrastructure. It never counts as compromise.
- **D9 — Every verdict description is reworded in the same hash move.**
  - `tpPercent` and `fpPercent` become the likelihood that the activity is, or is not, malicious.
  - `tpReason` and `fpReason` become "the strongest evidence for this side, stated even when this
    side lost".
  - `impact` follows D6, in both the schema and the prompt.
  - Bands and scoring do not change.
  - The Case tab derives an `AnalystClassification` label for display only. It is never written to
    Defender.

    | `tpPercent` | Label |
    |---|---|
    | ≥60 | TruePositive |
    | 41–59 | Undetermined |
    | ≤40, with `authorised-activity` | BenignPositive |
    | ≤40, otherwise | FalsePositive |
- **D10 — `openQuestion` replaces `nextAction`.** ADR 018 records how it answers ADR 005 §1 and
  PRD-10's fence:
  - it is scored, as presence on inconclusive scenarios;
  - it asks about a fact, not a remediation;
  - it is bounded and optional;
  - it states uncertainty, not an action.
- **D11 — Citation ids are issued by the tool layer and cited inline.**
  - Only a successful `query_security_data`, `web_search` or `web_fetch` call gets an id: `q1` and
    up for queries, `w1` and up for web calls. Ids are numbered per investigation, from a registry
    in the tool layer.
  - The id leads the result text as `[qN] `. Its format is one constant, hashed into `promptHash`.
  - The query-outcome classifier strips the marker before it parses the result.
  - The model cites by writing `[q3]` in `keyEvidence` and `researchDone` strings.
  - An unknown id is dropped and counted, never rejected.
  - The artifact records:
    - `citations: { resolved, unresolved }`;
    - `citedQueries`, holding cited calls only and no results: up to 8 `{ id, source, purpose, kql
      }` entries with `kql` ≤2,000 characters, and up to 8 `{ id, query }` or `{ id, url }`
      entries for web calls.

  So the Case tab's step links work for an untraced run as well. ADR 018 amends ADR 008 §1 and §6
  and AGENTS.md §10.
- **D12 — The comment is the Case tab, capped.** It keeps the Case order. These parts are never
  dropped, and each has a cap:

  | Part | Cap |
  |---|---|
  | Verdict line, with `benignBasis` as "(leading explanation: …)" | 110 |
  | Reason: decisive, or the leading side's reason; ≤150 per side at 41–59 | 300 |
  | Compromised line (`compromised` entities only, then "+N more") | 120 |
  | First evidence item | 280 |
  | Closing line | 70 |

  With the marker (≤54 characters), the never-dropped set is at most about 960 characters. The
  remaining parts drop from the bottom up, in this order:
  1. the narrative;
  2. evidence items 3 and 2;
  3. would flip, which ranks above evidence items 2–3 at ≤40;
  4. the open question.

  A capped part ends at the last sentence boundary inside its cap. If there is none, it ends at a
  word boundary followed by "…". Citation tokens are stripped. Every published field is defanged.
- **D13 — One band definition, in `@soc/contracts`.** `BANDS` moves out of
  `scripts/evaluate/scoring.ts`. The console and `evaluate` both import it. The legacy 30–70 band
  stays in `scoring.ts` for `band⁰` only.
- **D14 — `evaluate` reports more, and scores the same way.**
  - Scenario files gain an optional `compromisedEntities: string[]`, listing victim assets only. The
    `Scenario` Zod schema learns the field (`apps/mock-sentinel/src/scenarios/scenarios.ts:43`).
  - Missed compromise is counted against the scenario's own list.
  - Wrong compromise counts entities marked `compromised` that appear in *no* scenario's list.
    `attacker-controlled` entities count toward neither.
  - Entity names match on the full value, case-insensitively.
  - `evaluate` also reports:
    - citation resolution;
    - table match: whether a cited query reads a table that its evidence item names;
    - open-question presence on inconclusive scenarios.

  This changes what `evaluate` *reports*, which AGENTS.md §15 requires a decision for; the framing
  approved it.
- **D15 — The harm check measures the change, including its effect on impact.**
  - `scripts/harm-check.ts` gains a paired, pre-registered **impact miss-rate** member. Lower is
    better, and a failed draw counts as a miss. It runs under the same Holm correction as the other
    members.
  - **Size:** 14 scenarios × 3 draws per arm, on `gpt-5.6-luna`.
    - Arm A is `main`, reusing runs with a matching condition key.
    - Arm B is this branch. Its two guard scenarios, `disabled-account-signins` and
      `phishing-quarantined`, get 6 draws each.
  - **Ship rule:**
    - no member worse after Holm;
    - each guard scenario matches its key in at least 3 of 6 draws;
    - at least 3 of the 6 bob.jones and jane.smith draws report `none`. The baseline is 1 of 24.
  - Pilot runs never enter arm B.
- **D16 — The condition moves once, and failure has a defined path.**
  - Phase 2 moves `promptHash` and `submissionHash` together.
  - If the pilot misses its gate, the wording is revised once and re-piloted, and the pilot runs are
    discarded. A second miss escalates.
  - If the harm check fails, Phases 2–4 do not merge, and Phase 1 stands on its own.

### 4.2 Assumptions (load-bearing)

- **A1** — The model cites real steps once a result starts with its id. The pilot gate requires:
  - at least 50% of `keyEvidence` items carry a resolved citation;
  - at least 75% of those citations are table matches.
- **A2** — A required `purpose` and five optional fields do not raise turns, tokens or validation
  failures by a material amount. The harm check reports all three.
- **A3** — With the D12 caps, the comment fits 1,000 characters in two cases: every corpus summary,
  and every field at schema maximum. A real case that failed the uncapped design exists in
  `.data/research/prd14-phase0/`, at 58% TP.
- **A4** — The Case tab's decision block fits the first 16 rows of the main pane at 120×32. That
  block is the verdict line, decisive, would flip, two entity lines, the open question and the first
  evidence item, each capped by the layout and continued with "…". AC3 checks this.
- **A5** — Each scenario's compromised entities can be read off its existing `summary`.
- **A6** — The D6 wording moves bob.jones and jane.smith to `none` without costing either guard
  scenario. The pilot smoke-tests this, and the harm check decides it.
- **A7** — The trace already records each tool call's `details` (`source`, `totalRows`) and its
  arguments, so the Investigation tab needs no new trace event. *Checked 2026-12-20* on the
  bob.jones trace: 13 `tool_execution_end` events, each carrying `totalRows`.

### 4.3 Design details

**Case tab** (shown here at 120 columns, for the bob.jones example):

```text
FALSE POSITIVE · likely authorised       20% malicious · impact none
Decisive    MFA-backed session from bob's usual Mac; 4 read-only calls, no writes      q2 q5
Would flip  any write or IAM call by bob.jones, or a session without MFA
Entities    bob.jones clean · 203.0.113.50 clean
            mirage COMPROMISED · 198.51.100.42 attacker-controlled
Open ?      —
Evidence    1 ConsoleLogin 16:39Z, MFA=true, Success                                    q2 ▸
            2 5 events in total, all Describe*/Get*                                      q5 ▸
Checked, nothing found
            · write or IAM calls by bob.jones, 16:00–24:00                               q9 ▸
            · non-MFA sessions for bob.jones                                             q10 ▸
▸ What happened
```

- Selecting a `q`-link opens that step in the Investigation tab. The step resolves through the trace
  when there is one, and otherwise through `citedQueries`.
- The verdict line stays fixed while the rest scrolls.

**Investigation tab:**

```text
 #   id    purpose                                   source          rows     
 1         schema: AWSCloudTrail, SecurityAlert +3
 2   q1    bob.jones activity by source IP           AWSCloudTrail   3        ●
 3   q2    who else used 203.0.113.50                AWSCloudTrail   2        ●
 4   q3    related alerts for bob.jones              SecurityAlert   0 empty
 …
13         submitted — FP 80 · impact none
 5 turns · 41.2k tokens · $0.0065 · 33 s
```

- ⏎ on a step expands its KQL and the raw result in place, using today's `callDetail`.
- A live run appends steps as they occur, and the follow mode from today's Agent stream carries
  over.
- Reasoning summaries collapse to one dim line per turn, which ⏎ expands.

**Raw tab:** the current Transcript view, unchanged.

**Contract** (`apps/investigator/src/contracts/summary.ts`, `run.ts`, `tools/query-security-data.ts`):

- The D8 fields and the D9 descriptions.
- The record gains the same fields, all optional, plus `citedQueries` and `citations`.
- The tool layer creates one id registry per investigation. Ids are allocated synchronously when a
  call settles. Web tools put the id outside the `<web_content>` envelope.
- Untrusted text that contains `[q3]` is harmless, because an id resolves only to a call this run
  made.

**Comment** (`publish.ts`). The full form, for Sentinel alerts (up to 30,000 characters), renders
every Case section. The brief form, for Defender incidents (up to 1,000 characters), applies D12.
`defangSummary` covers every published field, and the forbidden-word test gains "Not malicious".

**`evaluate` and the harm check.**

- `report.ts` prints the D14 columns.
- `condition.ts` learns the new fields for shape inference.
- `harm-check.ts` gains the D15 member.

### 4.4 Platform facts

- **F1** — Graph caps an incident comment at 1,000 characters. *Verified*: measured on the live
  tenant (ADR 013 §8, `INCIDENT_COMMENT_MAX_CHARS`).
- **F2** — Defender shows a plain-text comment with its line breaks intact. *Unverified* for the
  card's line structure. AC17 depends on it.
- **F3** — Pi validates required and optional nested TypeBox parameters, and returns a violation as
  a correctable tool error. *Unverified* for nested objects. AC10 depends on it.
- **F4** — The provider for the model of record accepts the extended tool schemas. *Unverified*.
  AC12 depends on it.
- **F5** — OpenTUI's test renderer captures a frame that matches what the terminal draws.
  *Verified* 2026-12-20: the tab capture in §1 was produced with it, and it is the existing
  render-test tier (`apps/console/test/render.test.ts`).

## 5. Phasing

**Phase 1 — The analyst window, built from today's data.** No hash moves. This phase delivers:

- the three tabs;
- the Case layout with its D3 fallbacks;
- the Investigation steps with the D4 fallbacks, and the Raw tab;
- `INVESTIGATOR_TRACE` defaulting to `true`;
- `BANDS` moved to `@soc/contracts`, and impact shown in the verdict line;
- the comment card from the current fields (D12), with defanging and the false closing line removed;
- a console fixture: one bob.jones lab-scenario run and its trace, captured from
  `.data/bench-prd13/arm-b` with its date noted beside it. Training Lab data only, never the company
  world.

*Exit:* AC1–AC8 green and `bun run check` green. `promptHash` and `submissionHash` are unchanged.
This phase may merge on its own.

**Phase 2 — The agent-facing contract, then the pilot.**

1. Prove F3.
2. Add `purpose`, the D8 fields, the D9 descriptions, the D6/D7 prompt, the D11 registry, prefix,
   hashed marker and classifier strip, and the record fields.
3. Run the pilot: a smoke test of 12 investigations on the model of record. At n=2–3 it catches only
   gross failure; the harm check decides.

   | Scenario | Draws |
   |---|---|
   | `aws-bob-jones-readonly` | 3 |
   | `aws-jane-smith-readonly` | 3 |
   | `disabled-account-signins` | 2 |
   | `phishing-quarantined` | 2 |
   | `sunburst-domain-inconclusive` | 2 |

*Exit:* AC9–AC12 green and `bun run check` green. If the gate is missed, D16 applies.

**Phase 3 — The window and `evaluate` read the contract.** This phase delivers:

- Case step links, both from the trace and from `citedQueries`;
- entity states, decisive, would flip, open question and the D9 label;
- Investigation purposes and cited markers;
- `compromisedEntities` and the `Scenario` schema;
- the D14 columns and the D15 member;
- the comment extended with the new fields.

*Exit:* AC13–AC16 green and `bun run check` green.

**Phase 4 — Measure, publish, record.** This phase delivers:

- the D15 harm check;
- one comment published to a fresh Defender test-tenant incident;
- ADR 018, written as Accepted.

*Exit:* AC17–AC18 green and §6 filled in. The branch is ready to merge.

## 6. Success criteria / Metrics

Baselines come from the framing audit (778 runs) and the round-1 reviewer's tally (190 lab
summaries), both dated 2026-12-20. Phase 4 fills in arm B.

| Measure | Baseline | Expectation |
|---|---|---|
| Harm-check members worse after Holm (Brier, query classes, impact miss rate) | — | 0 (ship rule) |
| bob.jones + jane.smith draws with impact `none` | 1 of 24 | ≥3 of 6 |
| `disabled-account-signins` = `confirmed-compromise` | 9 of 14 | ≥3 of 6 (guard) |
| `phishing-quarantined` = `none` | 10 of 14 | ≥3 of 6 (guard) |
| Investigation steps with an agent-written purpose | 0 | ≥95% of `query_security_data` steps |
| `keyEvidence` items with a resolved citation; table matches among them | n/a | ≥50%; ≥75% (A1) |
| Low-TP runs whose `tpReason` argues against TP (framing heuristic, run as a command) | 239 of 248 | reported; expected far lower |
| `keyEvidence` items citing documentation | 65 runs | reported; expected near 0 |
| Wrong compromise on the two false-positive scenarios | n/a | reported; expected 0 |
| Turns, tokens and validation failures per investigation | arm A | reported (A2) |
| Comments where a never-dropped part is missing or a sentence is cut | 93% of narratives cut | 0 |

## 7. Observability

- `citations.{resolved, unresolved}` on the artifact, as fixed-size counters (ADR 008 §1).
- The D14 columns in `evaluate`.
- Trace disk use: `bun run console`'s `c` screen already names the trace directory. A sweep of 154
  alerts writes about 60 MB. Retention is a non-goal (§3).

## 8. Legacy removal checklist

- [ ] The Agent stream and Activity tabs, as separate tabs. `streamBody` and `activityBody` merge into
      the Investigation body.
- [ ] The 30–70 `verdictBand` and its stale "matches evaluate" docstring.
- [ ] The "For / Against" block heading the verdict. It becomes Decisive and the fallback reason.
- [ ] `renderBrief`'s false closing line, and the mid-sentence `clip(whatHappened, 420)`.
- [ ] The `verdictHead` docstring claiming impact is drawn, made true.
- [ ] The progress text "Activity and Stream follow this live", replaced with Investigation.

## 9. Acceptance criteria

- [ ] **AC1** — Given the captured bob.jones run with its trace, When the console opens it, Then the
      tab strip shows exactly Case · Investigation · Raw, and `[`/`]` cycles through those three.
      _(test: e2e, OpenTUI test renderer, fixture captured from `.data/bench-prd13/arm-b`)_
- [ ] **AC2** — Given that run, When the Case tab renders at 120×32, Then:
      - the verdict line shows the false-positive band, 20% and the impact;
      - no "FOR — TRUE POSITIVE" heading appears;
      - the fallback reason and the first evidence item are inside the first screen;
      - the narrative is collapsed.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC3** — Given a run with every Case field at schema maximum, When the Case tab renders at
      120×32, Then the verdict line, decisive, would flip, entities, open question and first
      evidence item all appear in the first 16 rows of the main pane. _(test: e2e, OpenTUI test
      renderer)_
- [ ] **AC4** — Given that run, When the Investigation tab renders, Then:
      - there is one row per tool call, 13 in total, each showing its source table and its row
        count from `details.totalRows`;
      - zero-row calls are marked empty;
      - one footer line carries turns, tokens and cost;
      - no per-turn cost appears on any step row;
      - ⏎ on a query step shows its KQL and result.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC5** — Given a trace file that grows while the console is open, When three tool calls
      are appended, Then the Investigation tab gains three rows without a keypress, and the Case tab
      reads `INVESTIGATING · 3 steps` with the latest step. _(test: e2e, OpenTUI test renderer)_
- [ ] **AC6** — Given the investigator's environment with no `INVESTIGATOR_TRACE` set, When a
      run executes against FixtureQL with a faux model, Then a trace file is written. With
      `INVESTIGATOR_TRACE=false`, none is written. _(test: integration, mocks the model)_
- [ ] **AC7** — Given runs at 35, 40, 41, 59 and 60% TP, When the console and `evaluate` classify
      them, Then both give the same band for each. _(test: unit)_
- [ ] **AC8** — Given every completed summary in the local corpus, When each is rendered for a
      Defender incident, Then every body:
      - is at most 1,000 characters;
      - keeps the never-dropped parts, within their caps;
      - ends no part mid-sentence (the 58% case in A3 is included);
      - contains no citation token and no forbidden word;
      - makes no claim about queries in the artifact.

      The command prints the count checked and zero failures. _(test: integration, the local run
      corpus)_
- [ ] **AC9** — Given a faux-model investigation over FixtureQL, When the model makes two successful
      queries, one failing query and one web fetch, Then:
      - the results the model receives begin `[q1]`, `[q2]` and `[w1]`;
      - the failing query has no id;
      - a second investigation restarts at `[q1]`;
      - each prefixed result classifies the same as when unprefixed, and the same as in a pre-PRD
        trace.

      _(test: integration, mocks the model)_
- [ ] **AC10** — Given a faux model that omits `purpose` on a query, or submits
      `openQuestion.who: "ceo"`, When Pi validates the call, Then the model gets a correctable tool
      error and its corrected call succeeds. _(test: integration, mocks the model)_
- [ ] **AC11** — Given a faux model that cites `[q1]`, `[w1]` (a `web_search`) and the nonexistent
      `[q9]`, When it submits, Then:
      - the run completes without another turn;
      - `citedQueries` holds q1's source, purpose and KQL, plus w1's search query;
      - `citations` is `{ resolved: 2, unresolved: 1 }`.

      A separate case with 40 cited calls keeps at most 8+8 entries, with no `kql` over 2,000
      characters and no result anywhere in the artifact. Changing the marker constant changes
      `promptHash`. _(test: integration, mocks the model)_
- [ ] **AC12** — Given the Phase 2 pilot, When it completes, Then:
      - the provider rejects no request for its schema;
      - at least 95% of query steps carry a `purpose`;
      - at least 50% of `keyEvidence` items carry a resolved citation, and at least 75% of those are
        table matches;
      - at least 3 of 6 bob.jones and jane.smith draws report `none`;
      - at least 1 of 2 draws matches the key on each guard scenario.

      This is a smoke test. _(test: live, model of record)_
- [ ] **AC13** — Given a Phase-3 run at 20% TP carrying `decisive`, `falsifier`, `openQuestion`,
      `benignBasis: authorised-activity`, entities (one compromised, one attacker-controlled) and
      `citedQueries`, but **no trace**, When the console opens it, Then:
      - the Case tab shows the BenignPositive label;
      - entities are grouped by state, with the attacker-controlled one not under Compromised;
      - the open question shows who can answer it;
      - selecting an evidence item's `q`-link shows its purpose and KQL from `citedQueries`.

      The same run *with* a trace opens the Investigation step instead, with ● on cited steps.
      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC14** — Given the legacy artifacts `apps/investigator/test/fixtures/runs/gen-1…gen-5` and
      the existing console fixtures, When the console and `evaluate` read them, Then they parse,
      score as before, and render with their available sections only. _(test: unit)_
- [ ] **AC15** — Given the stored runs and the scenarios with `compromisedEntities`, When
      `bun run evaluate` runs, Then:
      - it prints citation resolution, table match, wrong and missed compromise, and open-question
        presence;
      - a bob.jones run marking mirage `compromised` and 203.0.113.77 `attacker-controlled` shows no
        wrong compromise;
      - every verdict and impact score is identical to the pre-PRD output.

      _(test: integration)_
- [ ] **AC16** — Given a summary with every field at maximum length, URLs in `decisive`, `falsifier`,
      `openQuestion.ask` and an entity value, and both compromised and attacker-controlled entities,
      When the comment is rendered for a Defender incident, Then:
      - it is at most 1,000 characters;
      - every never-dropped part is present within its cap;
      - drops follow the D12 order;
      - each capped part is a prefix of its source ending at a sentence boundary or "…";
      - every URL is defanged;
      - no attacker-controlled entity appears on the Compromised line.

      _(test: unit)_
- [ ] **AC17** — Given a Phase-3 summary from a live run and a Defender test-tenant incident with no
      prior agent marker, When the comment is published and read back through Graph, Then:
      - the outcome is `published`;
      - the text is at most 1,000 characters;
      - the line breaks survive;
      - it contains no citation token and no forbidden word.

      _(test: live, the Defender test tenant)_
- [ ] **AC18** — Given the D15 harm check, When arm B is compared with arm A, Then:
      - no member is worse after Holm;
      - each guard scenario matches its key in at least 3 of 6 arm-B draws;
      - at least 3 of the 6 bob.jones and jane.smith draws report `none`.

      §6 records the remaining measures. _(test: live, model of record)_

## 10. Open questions

1. **Does Phase 3 wait for the T1/T2 analyst study?** *Recommendation:* no. Phase 1 gives the study
   the window, and the layout is console-only, so it can change after the study without moving a
   hash. This needs your word at build approval.
2. **Credits.** The pilot is 12 investigations. The harm check is up to 96, or 54 if arm A reuses
   runs, all on `gpt-5.6-luna`. Without credits, AC12 and AC18 are carried, and Phases 3–4 wait.
3. **Defender test-tenant access for AC17.** It needs credentials and a fresh incident. Without
   them, AC17 is carried.

## 11. References

- Roadmap §5, "Assessment Contract — What the Console Cannot Show", and its priority item "Rework
  the analyst-facing output". Roadmap §6, "Console as an Operator Surface".
- PRD-3 (analyst console) and PRD-5 (operator surface): the current tab set.
- ADR 005 §1 and §2, ADR 006 (console), ADR 008 §1, §6 and §7, ADR 013 §8, and PRD-10 §3 / §4.1 D5.
- AGENTS.md §3, §10 and §15.
- Ground truth for D6:
  `fixtures/scenarios/{disabled-account-signins,aws-bob-jones-readonly,phishing-quarantined,mirage-account-takeover}.json`.
- Code:
  - `apps/console/src/ui/app.ts:65-78` (tabs);
  - `apps/console/src/ui/panes/main.ts` (`verdictBody`, `activityBody`, `streamBody`,
    `progressBody`);
  - `apps/investigator/src/tools/query-security-data.ts:127-133` (`details`);
  - `apps/investigator/src/query-outcomes.ts`;
  - `scripts/harm-check.ts`.
- External sources from framing:
  - Dropzone investigation docs;
  - Microsoft Security Copilot Triage Agent;
  - Google SecOps triage agent;
  - Prophet, "How to evaluate AI SOC analysts";
  - CrowdStrike on confidence calibration;
  - arXiv 2503.02065;
  - arXiv 2511.13860.
