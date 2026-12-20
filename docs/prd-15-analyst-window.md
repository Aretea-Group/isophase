# PRD-15 — The analyst window

**Status:** Draft. Reworked 2026-12-20 around the analyst window, on the maintainer's word ("yes,
rework PRD-15 around the analyst window"). Design reviewed 2026-12-20: two rounds on the rework. Round 2 found no blocking issue, and its
findings are applied. Awaiting build approval.
**Depth:** Deep. The PRD:

- restructures the console's main pane;
- changes the submit contract and one tool's parameters, which the run record, the console,
  `evaluate` and the published comment all read;
- amends two accepted ADRs, 005 §1 and 008 §1/§6, and AGENTS.md §10;
- changes text published to a live Defender tenant.

**Produces:** ADR 018 — The analyst window and its assessment contract. ADR 017 is taken on the
local `local/benchmark` branch.
**Amends:**

- ADR 005 §1 (the submission fields);
- ADR 008 §1 and §6 (a bounded block of cited query text joins the artifact);
- AGENTS.md §10 (a successful result's text gains a leading citation id);
- the PRD-3/PRD-5 tab set (four tabs become three).

It delivers part of roadmap §5: evidence citations, the analyst-facing rework, and a way to
*express* Benign True Positive without scoring it.

## 1. Purpose

The analyst window is where a Tier 1 (T1) analyst decides what to do with an alert. The options
are:

- close it as a false positive;
- close it as expected activity;
- close it as a true positive with no impact;
- escalate;
- contain;
- ask one person one question.

Today the window does not support that decision. The evidence below comes from two sources, both
2026-12-20: a capture of the real console (130×48) on a bob.jones run from `bench-prd13/arm-b`,
and an audit of 778 local runs.

**The window splits the agent's work across two tabs and explains none of it.**

- *Agent stream* and *Activity* show the same 13 calls twice, once as a turn tree and once as a
  flat list.
- Neither says what a query asked or what it found. The analyst reads
  `query_security_data  AWSCloudTrail` ten times, next to `1.3k ch` and `$0.0013`.
- A count that matched nothing returns one row containing `0`. That row looks the same as a hit.
- The *Transcript* is raw KQL and JSON.

**The Verdict tab buries the decision.**

- Impact is never drawn (`apps/console/src/ui/panes/main.ts:76-98`).
- Below the split come nine lines of narrative, and then "FOR — TRUE POSITIVE", which in this run
  argues *against* a true positive. This happens in 239 of 248 low-TP runs, because the field
  description forces the model to argue for a verdict it has rejected.
- The key evidence starts below the fold, and none of it links to the query behind it.
- The console's inconclusive band is 30–70; `evaluate` uses 41–59.

**The assessment has gaps.**

- **Impact is overstated.** On the two read-only AWS false-positive scenarios, 23 of 24 draws report
  impact other than `none`. Part of this is the prompt's "judge impact on what the activity as a
  whole accomplished" (`instructions.ts:38`), which turns another actor's compromise into this
  alert's impact. Most of it is verdict error: 15 of those draws judged the user to be the attacker.
- **Evidence is mixed with context.** 65 runs cite documentation as evidence.
- **The Defender comment drops the substance.** It cuts `whatHappened` at 420 characters,
  mid-sentence. It never shows `fpReason`. It falsely claims the artifact holds the queries.
- **Nothing says which entity to act on, or what is still unknown.**

Framing research points the same way. AI-SOC products put the verdict first, accept an honest
"inconclusive", tie each claim to a query a human can re-run, and keep detail one click away.
Microsoft's Phishing Triage Agent trial (arXiv 2511.13860) found analysts 29 points more likely to
miss a planted false negative when the agent called it benign. A benign verdict therefore has to
show what was ruled out and what was compromised elsewhere.

## 2. Goals

- **G1 — Three tabs, each with one job.**
  - **Case** answers "what do I decide?".
  - **Investigation** answers "what did the agent check, and what did each check find?". It merges
    Agent stream and Activity, and it is the tab to watch while a run is live.
  - **Raw** is the transcript, for audit only.
- **G2 — The Case tab puts the decision on the first screen of the real pane** (74 columns × 26 body
  rows at 120×32). The first screen holds:
  - the verdict with its impact;
  - the alert facts;
  - the decisive reason;
  - what would change the verdict;
  - the entities by state;
  - the open question;
  - the first evidence item.

  Evidence and "checked, nothing found" link to their steps. The narrative and "why the alert
  fired" are collapsed.
- **G3 — Each Investigation step reads as a check.** A step shows:
  - what it asked: the agent's `purpose`, or for older traces the query's filter;
  - its source table;
  - what it found, as an outcome class (`ok`, `empty`, `truncated`, or the error class) plus the row
    count;
  - whether the verdict cites it.

  ⏎ shows the KQL and the raw result. Turns, tokens and cost move to one footer line.
- **G4 — A console-started investigation can be followed live.** The Case tab shows progress, and
  the Investigation tab grows step by step. A selected step stays put while new steps append.
- **G5 — The assessment fills the Case tab.** It carries:
  - the decisive fact and what would change the verdict;
  - the open question and who can answer it;
  - why the activity is not malicious, when it is not;
  - the entities, each with a state;
  - evidence that cites its step.

  Impact means the immediate outcome of the detected technique. Evidence means a telemetry fact.
- **G6 — The Defender comment is the Case tab in 1,000 characters.** Its parts are capped and drop
  in a fixed order. It never cuts a sentence and claims nothing false.
- **G7 — Older runs still open.** They parse and show every section they can. `evaluate` scores
  verdict and impact as before. It adds reports of citation resolution, wrong and missed
  compromise, and open-question presence.
- **G8 — No harm, measured on impact as well as verdict.**

## 3. Non-Goals

- **Verdict semantics.** The `tpPercent` bands, the `impact` enum and their scoring are unchanged.
  Benign True Positive as a scored *classification* is roadmap §5's 2.0 change.
- **Fixing verdict error on bob.jones and jane.smith.** jane.smith is judged TP in 10 of 12 draws.
  The harm check's Brier member watches this; the PRD does not target it.
- **A timeline or enumerated hypotheses.** Roadmap §5.
- **Interpreting query results in the console beyond the investigator's own classifier.** The
  outcome class is `classifyQueryOutcome`, the same function behind the artifact's `queryOutcomes`
  counters. New traces record it, and older traces have it applied by the console's data layer. No
  other judgement about result rows is made (AGENTS.md §10; ADR 018 records this exception).
- **Changing the trace default.** Console-started runs already trace (`apps/console/src/index.ts:63`).
  CLI and `--watch` runs stay opt-in (`INVESTIGATOR_TRACE`), and their Investigation tab says
  "not traced".
- **Retiring `tpReason`/`fpReason`, or merging `keyEvidence` and `researchDone`.** That is Stage 2.
  This PRD only rewords their descriptions (D9).
- **Writing to Defender.** No classification, status, determination or recommended action is
  written. PRD-10 §3 stays.
- **A `nextAction` field.** `openQuestion` takes its place (D10).
- **Queue sorting or routing.** This belongs to roadmap §6. The triage trial credits most of the
  speed gain to routing, and that is recorded there as input.
- **The T1/T2 analyst study.** A human track in roadmap §5. Phase 1 gives it the window.
- **Scoring `benignBasis`.** This belongs to the company world on `local/benchmark` (PRD-14).
- **Comparing cited KQL with `discriminatingEvidence`.** AGENTS.md §3.

## 4. Design

### 4.1 Decisions (locked)

- **D1 — The window is built first, and it is complete.**
  - **Phase 1** builds the three tabs and the full Case and Investigation layouts, including the
    sections for fields the agent does not produce yet. Those sections are tested against a
    hand-written fixture at maximum length. Phase 1 also:
    - sets the field caps from the layout budget;
    - moves `classifyQueryOutcome` and the citation-token pattern into `@soc/contracts`;
    - has the harness record a model-invisible `query_step` trace event.

    No hash moves, and Phase 1 may merge on its own.
  - **Phase 2** changes the agent's contract, behind two small live pilots.
  - **Phase 3** connects `evaluate` and the comment to the contract.
  - **Phase 4** measures and publishes.

  *Rationale:* without credits, Phase 1 may be all that ships. So it must already be useful on
  existing runs, and the caps that hash into the contract must be settled before the contract
  moves.
- **D2 — Three tabs: Case, Investigation, Raw.** `[`/`]` cycles through them. The key model is:

  | Tab | ↑/↓ | ⏎ | esc |
  |---|---|---|---|
  | **Case** | Moves between the selectable rows: each evidence item, each "checked" line, "What happened" and "Why the alert fired". | On a step link, switches to Investigation with that step selected. When the run has no trace, it opens the cited query's detail from `citedQueries` instead. On a collapsed section, it toggles the section. | Returns from the detail. |
  | **Investigation** | Selects a step; the selection is always scrolled into view. | Opens today's `callDetail` for the step. | Returns from the detail. |
  | **Raw** | Today's Transcript behaviour. | Today's Transcript behaviour. | Today's Transcript behaviour. |

  - **Following a live run:** when the newest step is selected (or nothing is), new steps move the
    selection to the newest. When another step is selected, the selection and scroll stay put.
  - Nothing is pinned. The verdict line is simply the first row, and the Case tab opens at the top.
  - The Case and Investigation keys apply only while pane [4] has focus. Today ⏎ is not
    focus-gated (`apps/console/src/ui/app.ts:2149-2156`), and gating it is part of this change.
    Compose and filter modes keep taking every key first.
  - D2's follow rule replaces the Stream tab's `F` sticky-scroll toggle.
- **D3 — The Case layout, for a 68-column usable width.** The first screen holds, top to bottom:
  1. the verdict line: band, likelihood, impact;
  2. the alert facts: severity, incident time, asset;
  3. Decisive;
  4. Would flip;
  5. Entities by state, at most 3 lines: compromised entities first, then the rest, then "+k more";
  6. Open question;
  7. the first evidence item, at most 2 lines ending in "…". ⏎ shows it in full.

  Values sit in a 56-column text column beside a 12-column label gutter.

  Below the first screen come the rest of the evidence, "Checked, nothing found", and then the
  collapsed "What happened" and "Why the alert fired".

  Older runs use fallbacks:
  - **Decisive** falls back to the leading side's reason (≤40 or ≥60), or to both at 41–59.
  - **Entities** fall back to the alert's `compromisedEntity`, or the line is omitted.
  - **Step links** are absent.

  A step link the run cannot resolve renders as "not kept". That happens for an untraced run when
  the citation is beyond the 8 cited queries kept.

  While a run is live, the tab shows `INVESTIGATING · N steps · latest: <purpose>` under the alert
  facts.
- **D4 — An Investigation step is one call, drawn on two lines.**
  - **Line 1:** step number, citation id, source table, outcome class with row count, and the cited
    marker.
  - **Line 2:** what the step asked, which is one of:
    - `purpose`;
    - for older traces, the KQL pipeline after its leading table, with only the time-window stage
      removed, whitespace collapsed and truncated to the line, so the shaping operator survives;
    - for non-KQL or unparseable queries, the raw text, truncated.

  The outcome class is `classifyQueryOutcome`, which counts a `count()` of 0 as `zero_rows` and
  shows it as `empty`. The class reaches the console in one of two ways:
  - **New traces:** the harness emits a `query_step { toolCallId, outcome, citationId? }` event for
    every query call, including engine errors and argument-validation failures. A thrown tool
    reaches Pi as `details: {}`, so `details` cannot carry the class. The event is harness-owned
    and model-invisible, like `schema_coverage` (`apps/investigator/src/harness.ts:41,247,376-386`).
  - **Older traces:** the console's data layer applies the same function, from `@soc/contracts`,
    to the recorded call and result.

  An in-flight call shows `running`. One footer line carries turns, tokens, cost and duration, and
  reasoning shows as one dim line per turn.
- **D5 — The field caps come from the layout budget.** The budget assumes 56 columns of text. The
  proposed caps:

  | Field | Proposed cap | Lines |
  |---|---|---|
  | `decisive` | 200 | ≤4 |
  | `falsifier` | 110 | ≤2 |
  | `openQuestion.ask` | 110 | ≤2 |
  | entity `value` | 40 | one entity per line within D3's 3-line clamp |
  | `purpose` | 60 | its own step line, at 64 columns |

  The first screen therefore needs at most about 18 rows: verdict 1, facts 1, live line 1, decisive
  4, would flip 2, entities 3, open question 2, the first evidence item 2, plus spacing. That is
  inside the 26 body rows at 120×32. Phase 1 proves it with every field at its maximum (AC3). If the
  budget fails, Phase 1 lowers the caps before the Phase 2 hash move, never after.
- **D6 — Impact is the immediate outcome of the detected technique itself.** The same technique,
  from the same actor, against this target or another one, counts:
  - for a sign-in, the outcome is access, or none;
  - for a message, the outcome is delivery, which on its own is reach and rates `none`;
  - for execution, the outcome is what ran.

  These are not impact:
  - anything that followed is a later stage;
  - another actor's activity;
  - activity judged benign, which rates `none`.

  Activity that a control blocked rates `none`, or `contained` if it was reverted. Compromise
  elsewhere reaches the analyst through entity state and the Compromised line.

  *Rationale:* `disabled-account-signins` (same address gained access as adelev →
  `confirmed-compromise`), `aws-bob-jones-readonly` (another actor → `none`) and
  `phishing-quarantined` (delivery is reach → `none`) all encode this reading.

  *Known misses:* `adele-azure-destruction` and `app-credential-added` are keyed `unknown`, and all
  12 bench draws say `confirmed-compromise`. D6 does not target them, and they are reported.
- **D7 — The prompt defines evidence.**
  - Evidence is a telemetry fact.
  - Documentation, schema descriptions, and a vendor's or Sentinel's own status are context, never
    evidence.
  - Each evidence item names its table and filter, and cites its step.
- **D8 — The agent-facing contract.**
  - `purpose` becomes a *required* parameter on `query_security_data` ("the question this query
    answers", capped per D5). A missing purpose costs one correctable error, which the harm check
    counts.
  - Five optional submit fields:
    - `decisive`;
    - `falsifier`;
    - `openQuestion { ask, who: user | asset-owner | admin | t2 }`;
    - `benignBasis` (`rule-misfire | authorised-activity`, used at ≤40);
    - `entities`: up to 8 of `{ value, kind: account | host | ip | domain | app | file | other,
      state: compromised | targeted-only | attacker-controlled | clean | unknown }`.
      `attacker-controlled` marks the actor's own infrastructure, and it never counts as
      compromise.

  The caps are the ones D5 settled.
- **D9 — Every verdict description is reworded in the same hash move.**
  - `tpPercent` and `fpPercent` become the likelihood that the activity is, or is not, malicious.
  - `tpReason` and `fpReason` become "the strongest evidence for this side, stated even when it
    lost".
  - `impact` follows D6, in both the schema and the prompt.
  - Bands and scoring are unchanged.
  - The Case tab shows an `AnalystClassification` label, for display only:

    | Likelihood | Label |
    |---|---|
    | ≥60 | TruePositive |
    | 41–59 | Undetermined |
    | ≤40 with `authorised-activity` | BenignPositive |
    | ≤40, otherwise | FalsePositive |
- **D10 — `openQuestion` replaces `nextAction`.** ADR 018 records how it answers ADR 005 §1 and
  PRD-10:
  - it is scored on inconclusive scenarios;
  - it asks about a fact, not a remediation;
  - it is bounded and optional;
  - it states uncertainty rather than an action.
- **D11 — Citation ids come from the tool layer and are cited inline.**
  - Only a successful `query_security_data`, `web_search` or `web_fetch` call gets an id (`qN` or
    `wN`). Ids are numbered per investigation, from a registry in the tool layer.
  - The id leads the result text as `[qN] `. The format is one hashed constant.
  - The classifier strips the id before it parses the result.
  - The model cites in `keyEvidence` and `researchDone` only. Unknown ids are dropped and counted,
    never rejected.
  - The token pattern lives in `@soc/contracts` from Phase 1, and the console reads it there.
  - The console learns a call's id from the `query_step` event (D4), never by parsing the result
    text.
  - Each result (`InvestigationResult`) records `citations: { resolved, unresolved }` and a
    `citedQueries` block. That
    block holds cited calls only, and no results:
    - up to 8 query entries `{ id, source, purpose, kql }`, with `kql` ≤2,000 characters;
    - up to 8 web entries, each `{ id, query }` or `{ id, url }`.

  ADR 018 amends ADR 008 §1 and §6, and AGENTS.md §10.
- **D12 — The comment is the Case tab, capped.** It keeps the Case order. Each never-dropped part
  has a cap:

  | Part | Cap |
  |---|---|
  | Verdict line, including "(leading explanation: …)" | 110 |
  | Reason: decisive, or the leading side's reason (≤150 each at 41–59) | 300 |
  | Compromised line | 120 |
  | First evidence item | 280 |
  | Closing line | 70 |

  With the marker (≤54), these total at most about 960 characters. The rest drops from the bottom
  up:
  1. the narrative;
  2. evidence items 3 and 2;
  3. would flip, which ranks above evidence items 2–3 at ≤40;
  4. the open question.

  - A capped part ends at a sentence boundary, or at a word boundary followed by "…".
  - Citation tokens are stripped, and every published field is defanged.
  - The brief (Defender) form uses only paragraphs separated by blank lines, the one structure
    `renderBrief` already publishes (`publish.ts:114-127`). Evidence items are separate paragraphs.
    "- " item lines are allowed only in the full (Sentinel) form, until AC17 shows that Defender
    keeps them.
- **D13 — One band definition, in `@soc/contracts`.** Both the console and `evaluate` import it. The
  legacy 30–70 band stays for `band⁰` only.
- **D14 — `evaluate` reports more and scores the same.**
  - Scenarios gain an optional `compromisedEntities` field, listing victim assets only. The
    `Scenario` Zod schema learns it (`apps/mock-sentinel/src/scenarios/scenarios.ts:43`).
  - *Missed compromise* is measured against the scenario's own list.
  - *Wrong compromise* is measured against the union of all scenarios' lists.
    `attacker-controlled` entities count toward neither.
  - Matching is on the full value, case-insensitive.
  - Also reported:
    - citation resolution;
    - table match: whether the cited query reads a table the evidence item names;
    - open-question presence on inconclusive scenarios.
  - This is an AGENTS.md §15 change to what is *reported*, and the framing approved it.
- **D15 — The harm check, aimed at what D6 can move.**
  - `scripts/harm-check.ts` gains a paired, pre-registered **impact miss-rate** member. It is
    lower-is-better, a failed draw counts as a miss, and it sits under the same Holm correction.
  - Draws: 14 scenarios on `gpt-5.6-luna`.
    - Arm A, `main`: 3 draws per scenario, reusing runs with a matching condition key.
    - Arm B, this branch: 3 draws per scenario, except 6 each on bob.jones, jane.smith,
      `disabled-account-signins` and `phishing-quarantined`.
  - **Ship rule:**
    - no member worse after Holm;
    - each guard scenario matches its key in at least 3 of 6 arm-B draws;
    - among the bob.jones and jane.smith draws judged ≤40, at least two thirds report `none` and none
      reports `confirmed-compromise`.
  - **Pre-registered floor.** If fewer than 3 bob.jones and jane.smith draws are judged ≤40, the
    third rule cannot be evaluated. bob.jones is then topped up by at most 6 more arm-B draws. If
    that still leaves fewer than 3, AC18 is carried.
  - The unconditional count of `none` is reported, not gated.
  - Pilot runs never enter arm B.
- **D16 — Two pilots, wording first.**
  - **Wording pilot:** after the D6, D7 and D9 text changes alone, run 12 investigations: 8
    bob.jones, 2 `disabled-account-signins`, 2 `phishing-quarantined`. bob.jones is judged ≤40 in
    6 of 12 corpus draws, so 8 draws give at least 3 qualifying draws about 86% of the time.
    - Gate, on bob.jones draws judged ≤40 only: most report `none`, and none reports
      `confirmed-compromise`.
    - If fewer than 3 bob.jones draws are judged ≤40, the pilot reports and the harm check
      decides.
  - **Contract pilot:** after the `purpose` parameter, the new fields and the citation flow, run 4
    investigations, covering `sunburst-domain-inconclusive` and `aws-bob-jones-readonly`.
    - Gate: the provider accepts the schema, `purpose` is present, and citations meet A1.
  - **Discards and hashes:** all pilot runs are discarded. The condition is fixed after the contract
    pilot. A missed gate gets one revision and a re-pilot, and a second miss escalates.
  - **Merging:** if the harm check fails, Phases 2–4 do not merge, and Phase 1 stands.

### 4.2 Assumptions (load-bearing)

- **A1** — The model cites real steps once a result starts with its id. The contract pilot and the
  harm check require two things: at least 50% of `keyEvidence` items carry a resolved citation, and
  at least 75% of those are table matches.
- **A2** — A required `purpose` and five optional fields do not raise turns, tokens or validation
  failures materially. The harm check reports all three.
- **A3** — With the D12 caps, the comment fits 1,000 characters in two cases: for every corpus
  summary, including the 58% case in `.data/research/prd14-phase0/`, and at schema maximum.
- **A4** — The D3 first screen fits in 26 body rows at 120×32 with every field at its D5 cap. AC3
  measures this in Phase 1.
- **A5** — Each scenario's compromised entities can be read off its `summary`.
- **A6** — The D6 wording moves FP-judged bob.jones and jane.smith draws to `none`, and costs neither
  guard scenario its match.
- **A7** — The trace already records each successful call's `details` and every call's arguments
  and result text (*checked 2026-12-20*: 13 `tool_execution_end` events on the bob.jones trace).
  A failed call carries `details: {}`, which is why D4 adds a harness `query_step` event, and why
  the console classifies older traces itself.

### 4.3 Design details

**Case tab.** The usable width at 120×32 is 68 columns. Example (bob.jones):

```text
FALSE POSITIVE · likely authorised   20% · impact none
MED · incident 2026-12-15 16:39Z · asset bob.jones
Decisive    MFA-backed session from bob's usual Mac; four
            read-only calls and no writes.
Would flip  a write or IAM call by bob.jones, or a session
            without MFA
Entities    bob.jones clean · 203.0.113.50 clean
            mirage COMPROMISED
            198.51.100.42 attacker-controlled
Open ?      —
Evidence    1 ConsoleLogin 16:39Z, MFA=true, Success     q2 ▸
            2 5 events, all Describe*/Get*               q5 ▸
Checked, nothing found
            · write or IAM calls by bob.jones            q9 ▸
            · non-MFA sessions for bob.jones            q10 ▸
▸ What happened
▸ Why the alert fired
```

**Investigation tab** (each step takes two lines):

```text
 1       schema                AWSCloudTrail +4
 2  q1   AWSCloudTrail         ok · 3                     ●
         bob.jones activity by source IP
 3  q2   AWSCloudTrail         ok · 2                     ●
         who else used 203.0.113.50
 4  q3   SecurityAlert         empty
         related alerts for bob.jones
 …
13       submitted — FP 80 · impact none
 5 turns · 41.2k tokens · $0.0065 · 33 s
```

**Phase 1 changes outside the console.**
- `classifyQueryOutcome` and its helpers move to `@soc/contracts`, along with the citation-token
  pattern. The investigator and `scripts/query-outcomes.ts` import them from there.
- The harness emits `query_step` when a query call ends, whether it succeeded or failed. Trace
  events are not sent to the model, so no hash moves.

**Contract, Phase 2.** `summary.ts`, `run.ts` and `tools/*` carry the D8 fields, the D9
descriptions and the D11 registry. The registry allocates ids synchronously when a call settles.
Web tools put the id outside `<web_content>`. A literal `[q3]` in untrusted text resolves only to
this run's own calls.

**Comment.**

- The full form (Sentinel, up to 30,000 characters) renders every Case section.
- The brief form (Defender, up to 1,000 characters) applies the D12 caps and drops.
- `defangSummary` covers every published field.
- The forbidden-word test gains "Not malicious".

**`evaluate` and the harm check.**

- `report.ts` prints the D14 columns.
- `condition.ts` learns the new fields.
- `harm-check.ts` gains the D15 member and its conditional summary.

### 4.4 Platform facts

- **F1** — Graph caps an incident comment at 1,000 characters. *Verified* on the live tenant
  (ADR 013 §8).
- **F2** — Defender keeps the comment's paragraphs and item lines. *Unverified* for this layout,
  although it uses only structures already published. AC17 depends on it.
- **F3** — Pi validates required parameters and optional nested TypeBox parameters, and returns a
  violation as a correctable tool error. *Unverified* for nested objects. AC10 depends on it.
- **F4** — The model-of-record provider accepts the extended tool schemas. *Unverified*. AC12
  depends on it.
- **F5** — OpenTUI's test renderer captures what the terminal draws. *Verified* 2026-12-20 by the
  §1 capture and the existing render tests.

## 5. Phasing

**Phase 1 — The analyst window.** No hash moves. This phase:

- builds the three tabs and the D2 key model;
- builds the full D3 Case layout, with its fallbacks;
- builds the D4 Investigation steps;
- moves `classifyQueryOutcome` and the token pattern to `@soc/contracts`;
- has the harness emit the `query_step` event;
- settles the D5 caps;
- moves `BANDS` to `@soc/contracts` (D13);
- renders the comment from the current fields (D12), with defanging and without the false line;
- adds two console fixtures:
  - one bob.jones lab run with its trace, captured from `.data/bench-prd13/arm-b` with its date
    beside it. This is Training Lab data only, never the company world.
  - one hand-written maximum-length run that carries every Phase 2 field: 8 entities × 40
    characters, a 500-character first evidence item, every other field at its cap, and 9 cited
    queries.

*Exit:* AC1–AC8 and AC19 green, and `bun run check` green. `promptHash` and `submissionHash` are
unchanged.
This phase may merge on its own.

**Phase 2 — The agent's contract, behind two pilots.** In order:

1. The D6, D7 and D9 text changes, then the wording pilot.
2. F3 proven.
3. `purpose`, the D8 fields, the D11 registry, prefix, hashed marker and classifier strip, and the
   record fields.
4. The contract pilot.

*Exit:* AC9–AC12 green and `bun run check` green. If a gate is missed, D16 applies.

**Phase 3 — `evaluate` and the comment read the contract.** This phase:

- connects the Case tab to the live data;
- adds `compromisedEntities` and the `Scenario` schema;
- adds the D14 columns and the D15 member;
- extends the comment with the new fields.

*Exit:* AC13–AC16 green and `bun run check` green.

**Phase 4 — Measure, publish, record.** This phase runs:

- the D15 harm check;
- one comment published to a fresh Defender test-tenant incident;
- ADR 018, as Accepted.

*Exit:* AC17–AC18 green and §6 filled in. The branch is then ready to merge.

## 6. Success criteria / Metrics

Baselines come from the framing audit and the reviewers' tallies (2026-12-20). Phase 4 fills in
arm B.

| Measure | Baseline | Expectation |
|---|---|---|
| Harm-check members worse after Holm (Brier, query classes, impact miss rate) | — | 0 |
| bob.jones/jane.smith draws judged ≤40 that report `none` / `confirmed-compromise` | 1 / 1 of 8 (8 of 24 judged ≤40) | ≥⅔ / 0 |
| bob.jones/jane.smith draws reporting `none`, unconditional | 1 of 24 | reported |
| `disabled-account-signins` = `confirmed-compromise` | 9 of 14 | ≥3 of 6 (guard) |
| `phishing-quarantined` = `none` | 10 of 14 | ≥3 of 6 (guard) |
| Investigation query steps with an agent-written purpose | 0 | ≥95% |
| Empty aggregates shown as a hit (bench-prd13/arm-b) | 32 of 65 empty results | 0 on new traces |
| `keyEvidence` items with a resolved citation; table matches | n/a | ≥50%; ≥75% |
| Low-TP `tpReason` arguing against TP | 239 of 248 | reported; expected far lower |
| `keyEvidence` citing documentation | 65 runs | reported; expected near 0 |
| Wrong compromise on the two false-positive scenarios | n/a | expected 0 |
| Turns, tokens, validation failures | arm A | reported |
| Comments missing a never-dropped part, or cut mid-sentence | 93% of narratives cut | 0 |

## 7. Observability

- `citations.{resolved, unresolved}` on the artifact, as fixed counters.
- The D14 columns in `evaluate`.
- An Investigation tab on an untraced run says so, and names `INVESTIGATOR_TRACE`.

## 8. Legacy removal checklist

- [ ] The Agent stream and Activity tabs. `streamBody` and `activityBody` merge into the
      Investigation body, and the Stream-only `F` sticky-scroll toggle goes with them.
- [ ] The 30–70 `verdictBand` and its stale docstring.
- [ ] "For / Against" heading the verdict.
- [ ] `renderBrief`'s false closing line and its mid-sentence clip.
- [ ] The `verdictHead` docstring, made true.
- [ ] The progress text "Activity and Stream follow this live".

## 9. Acceptance criteria

- [ ] **AC1** — Given the captured bob.jones run with its trace, When the console opens it, Then the
      tab strip shows exactly Case · Investigation · Raw, and `[`/`]` cycles through all three.
      _(test: e2e, OpenTUI test renderer, fixture captured from `.data/bench-prd13/arm-b`)_
- [ ] **AC2** — Given that run at 120×32, When the Case tab renders, Then the first screen shows
      all of these:
      - the false-positive band, 20% and the impact;
      - the alert facts line;
      - the fallback reason;
      - the first evidence item.

      "FOR — TRUE POSITIVE" does not appear. "What happened" and "Why the alert fired" are
      collapsed, and ⏎ expands each. _(test: e2e, OpenTUI test renderer)_
- [ ] **AC3** — Given the hand-written maximum-length run, When the Case tab renders at 120×32, Then
      the D3 first-screen block fits in the 26 body rows with no field cut mid-word. Entities stop
      at 3 lines ending in "+k more". The first evidence item stops at 2 lines ending in "…". The
      fixture holds 8 entities × 40 characters, a 500-character first evidence item, and every D5
      field at its cap. _(test: e2e, OpenTUI test renderer)_
- [ ] **AC4** — Given the captured run, When the Investigation tab renders, Then:
      - there is one row per call (13);
      - no query step's "asked" line is blank;
      - no two different queries in the fixture share their "asked" text;
      - every step shows its source and an outcome class, computed by the console's data layer
        because this trace predates `query_step`. The class matches `classifyQueryOutcome` on the
        same call.
      - one footer line carries turns, tokens and cost;
      - no step row carries a cost;
      - ⏎ on a step shows its KQL and result.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC5** — Given a trace appended live, When it gains a running call, then a completed
      `count()` returning 0, then a failed query, Then the rows read `running` → `empty`, and the
      failed query shows its error class.
      - With the newest step selected, the selection follows each new step.
      - With an earlier step selected, the selection and scroll stay put.
      - The Case tab reads `INVESTIGATING · 3 steps` with the latest step.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC6** — Given a faux-model investigation over FixtureQL, When the model makes four calls:
      - a `count()` that matches nothing;
      - a query that returns rows;
      - a query the engine rejects;
      - a call that fails argument validation;

      Then the trace carries one `query_step` event per call, with outcomes `zero_rows`, `ok`, the
      engine error's class and `tool_argument`. `promptHash` is unchanged.
      _(test: integration, mocks the model)_
- [ ] **AC7** — Given runs at 35, 40, 41, 59 and 60%, When the console and `evaluate` classify them,
      Then both give the same band for each. _(test: unit)_
- [ ] **AC8** — Given every completed summary in the local corpus, When each is rendered for a
      Defender incident, Then every body:
      - is at most 1,000 characters;
      - keeps its never-dropped parts within their caps;
      - ends no part mid-sentence;
      - uses only paragraphs separated by blank lines;
      - contains no citation token and no forbidden word;
      - makes no claim about queries.

      The command prints the count and zero failures. _(test: integration, the local run corpus)_
- [ ] **AC9** — Given a faux-model investigation, When it runs two successful queries, one failing
      query and one web fetch, Then:
      - the results the model receives begin `[q1]`, `[q2]` and `[w1]`;
      - the failure has no id;
      - a second investigation restarts at `[q1]`;
      - prefixed results classify exactly as unprefixed ones and as a pre-PRD trace.

      _(test: integration, mocks the model)_
- [ ] **AC10** — Given a faux model that omits `purpose` or submits `openQuestion.who: "ceo"`, When
      Pi validates the call, Then the model gets a correctable error and its corrected call
      succeeds. _(test: integration, mocks the model)_
- [ ] **AC11** — Given a faux model citing `[q1]`, `[w1]` (a `web_search`) and `[q9]`, When it
      submits, Then:
      - the run completes without another turn;
      - `citedQueries` holds q1's source, purpose and KQL, and w1's query;
      - `citations` is `{ resolved: 2, unresolved: 1 }`.

      With 40 cited calls, `citedQueries` holds at most 8+8 entries, no `kql` exceeds 2,000
      characters, and no result appears anywhere. Changing the marker constant changes
      `promptHash`. _(test: integration, mocks the model)_
- [ ] **AC12** — Given the two pilots, When they complete, Then:
      - **Wording pilot:** among draws judged ≤40, most report `none` and none
        `confirmed-compromise`, or it reports fewer than 3 such draws.
      - **Contract pilot:** the provider rejects no request, at least 95% of query steps carry a
        `purpose`, and citations meet A1.

      _(test: live, model of record; smoke test)_
- [ ] **AC13** — Given a Phase-3 run at 20% carrying every new field, an attacker-controlled entity
      and `citedQueries`, but **no trace**, When the Case tab renders, Then:
      - it shows the BenignPositive label, entities grouped by state (the attacker-controlled one not
        under Compromised), and the open question with who can answer it;
      - ⏎ on an evidence link opens the cited query's purpose and KQL;
      - a link to a 9th cited query reads "not kept".

      With a trace, ⏎ switches to Investigation with that step selected and marked ●.
      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC14** — Given `gen-1…gen-5` and the existing console fixtures, When the console and
      `evaluate` read them, Then they parse, score as before, and render only the sections they can.
      _(test: unit)_
- [ ] **AC15** — Given the stored runs and scenarios with `compromisedEntities`, When
      `bun run evaluate` runs, Then:
      - it prints citation resolution, table match, wrong and missed compromise, and open-question
        presence;
      - a bob.jones run marking mirage `compromised` and 203.0.113.77 `attacker-controlled` shows
        no wrong compromise;
      - every verdict and impact score is identical to the pre-PRD output.

      _(test: integration)_
- [ ] **AC16** — Given a summary with every field at maximum, URLs in each new published field, and
      compromised and attacker-controlled entities, When it is rendered for a Defender incident,
      Then:
      - it is at most 1,000 characters;
      - the never-dropped parts are within their caps;
      - drops follow D12;
      - each capped part is a prefix ending at a sentence boundary or "…";
      - every URL is defanged;
      - no attacker-controlled entity is on the Compromised line.

      _(test: unit)_
- [ ] **AC17** — Given a Phase-3 summary from a live run and a Defender test-tenant incident with no
      prior marker, When the comment is published and read back through Graph, Then:
      - the outcome is `published`;
      - the text is at most 1,000 characters;
      - paragraphs survive;
      - no citation token or forbidden word appears.

      _(test: live, the Defender test tenant)_
- [ ] **AC18** — Given the D15 harm check, When arm B is compared with arm A, Then:
      - no member is worse after Holm;
      - both guard floors hold;
      - among bob.jones/jane.smith draws judged ≤40, at least ⅔ report `none` and none
        `confirmed-compromise`.

      §6 records the rest. _(test: live, model of record)_
- [ ] **AC19** — Given the hand-written maximum-length run with 9 cited queries and no trace, When
      the Case tab is focused and ⏎ is pressed on the first evidence link, Then the detail shows that
      query's purpose and KQL from `citedQueries`, and esc returns. A link to the 9th cited query
      reads "not kept". With pane [1] focused instead, ⏎ does not act on the Case tab.
      _(test: e2e, OpenTUI test renderer)_

## 10. Open questions

1. **Does Phase 3 wait for the T1/T2 analyst study?** *Recommendation:* no. Phase 1 gives the study
   the window, and its layout can change after the study without moving a hash, because the caps
   are settled in Phase 1. This needs your word at build approval.
2. **Credits.** The pilots take 16 investigations. The harm check takes up to 102:
   - arm B: 54, plus up to 6 top-up draws;
   - arm A: 42, none if arm A can reuse existing runs.

   All on `gpt-5.6-luna`. Without credits, AC12 and AC18
   are carried and Phases 2–4 wait, while Phase 1 still ships.
3. **Defender test-tenant access for AC17.** Credentials and a fresh incident are needed at Phase
   4. Without them, AC17 is carried.

## 11. References

- Roadmap §5 and §6.
- PRD-3 and PRD-5, which defined the current tab set.
- ADR 005 §1, ADR 006, ADR 007, ADR 008 §1/§6/§7, ADR 013 §8, and PRD-10 §3 / §4.1 D5.
- AGENTS.md §3, §10 and §15.
- Ground truth for D6: `fixtures/scenarios/*.json`.
- Code:
  - `apps/console/src/ui/app.ts:65-78, 717, 1178, 1427-1429, 1849-1856`;
  - `apps/console/src/ui/panes/main.ts`;
  - `apps/console/src/view/{activity.ts,layout.ts}`;
  - `apps/console/src/index.ts:63`;
  - `apps/investigator/src/tools/query-security-data.ts:127-133`;
  - `apps/investigator/src/query-outcomes.ts:194-222`;
  - `scripts/harm-check.ts`.
- External sources from framing:
  - Dropzone docs;
  - Microsoft Security Copilot Triage Agent;
  - Google SecOps triage agent;
  - Prophet, "How to evaluate AI SOC analysts";
  - CrowdStrike on calibration;
  - arXiv 2503.02065;
  - arXiv 2511.13860.
