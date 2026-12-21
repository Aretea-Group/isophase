# PRD-15 — The analyst window

**Status:** Draft. Reworked 2026-12-20 around the analyst window, on the maintainer's word ("yes,
rework PRD-15 around the analyst window"), and design reviewed in two rounds. Revised 2026-12-21
after the maintainer reviewed the Case tab mockup ("yes, cut impact and update the PRD"):
- impact and the likelihood percentage leave the window and the comment;
- the impact work is cut;
- the Case tab is laid out for checking the agent's call.

Design reviewed 2026-12-21: one round on the revision. Its blocking finding (the comment needed
an ADR 013 amendment) and all six major findings are applied. Awaiting build approval.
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
- ADR 013 §2 and §8 (the comment states the agent's assessment in words instead of a likelihood,
  and the narrative is the first part dropped, not a kept one);
- the PRD-3/PRD-5 tab set (four tabs become three), and PRD-3's verdict view with its impact block
  and impact colours.

It delivers part of roadmap §5: evidence citations, the analyst-facing rework, and a way to
*express* Benign True Positive without scoring it.

## 1. Purpose

The analyst window is where an analyst checks the agent's call before acting on it. To accept the
call or challenge it, the analyst needs four things:
- what the agent concluded;
- why;
- what it found;
- what it did to find it.

They also need each of those claims to lead back to the query behind it.

Today the window does not support that. The evidence below comes from two sources, both
2026-12-20: a capture of the real console (130×48) on a bob.jones run from `bench-prd13/arm-b`,
and an audit of 778 local runs.

**The window splits the agent's work across two tabs and explains none of it.**

- *Agent stream* and *Activity* show the same 13 calls twice, once as a turn tree and once as a
  flat list.
- Neither says what a query asked or what it found. The analyst reads
  `query_security_data  AWSCloudTrail` ten times, next to `1.3k ch` and `$0.0013`.
- A count that matched nothing returns one row containing `0`. That row looks the same as a hit.
- The *Transcript* is raw KQL and JSON.

**The Verdict tab shows the wrong things first.**

- It leads with a likelihood bar ("TP 20% … FP 80%"). That reads as a score, not a call.
- Below that come nine lines of narrative. Then comes "FOR — TRUE POSITIVE", which in this run
  argues *against* a true positive. This happens in 239 of 248 low-TP runs, because the field
  description forces the model to argue for a verdict it has rejected.
- The key evidence starts below the fold, and none of it links to the query behind it.
- The alert's severity sits beside the agent's verdict, so it reads as the agent's judgement. It
  is the detection rule's.
- The console's inconclusive band is 30–70; `evaluate` uses 41–59.

**The assessment has gaps.**

- **Impact is unreliable, and the comment states it as fact.** On the two read-only AWS
  false-positive scenarios, 23 of 24 draws report impact other than `none`. The window therefore
  stops showing it (D6). Fixing it is out of scope.
- **Evidence is mixed with context.** 65 runs cite documentation as evidence.
- **The Defender comment drops the substance.** It:
  - cuts `whatHappened` at 420 characters, mid-sentence;
  - never shows `fpReason`;
  - leads with "N% true positive, impact X";
  - falsely claims the artifact holds the queries.
- **Nothing says which entity to act on, or what is still unknown.**

Framing research points the same way. AI-SOC products put the verdict first, accept an honest
"inconclusive", tie each claim to a query a human can re-run, and keep detail one click away.
Microsoft's Phishing Triage Agent trial (arXiv 2511.13860) found analysts 29 points more likely to
miss a planted false negative when the agent called it benign. A benign call therefore has to show
its reasoning and what was checked, so it can be challenged.

## 2. Goals

- **G1 — Three tabs, each with one job.**
  - **Case** answers "what did the agent conclude, and should I believe it?".
  - **Investigation** answers "what did the agent check, and what did each check find?". It merges
    Agent stream and Activity, and it is the tab to watch while a run is live.
  - **Raw** is the transcript, for audit only.
- **G2 — The Case tab puts the call and its reasoning on the first screen of the real pane** (74
  columns × 26 body rows at 120×32). The first screen holds:
  - the alert facts, with the severity labelled as the rule's;
  - the asset and the entities;
  - the agent's call, as a label with no percentage and no impact;
  - Why: the agent's reason for the call;
  - Against: the strongest case the agent set aside;
  - what would flip the call;
  - the open question;
  - the first Found item.

  Found (evidence) and Did (research steps) link to their steps. The narrative and "why the alert
  fired" are collapsed.
- **G3 — Each Investigation step reads as a check.** A step shows:
  - what it asked: the agent's `purpose`, or for older traces a digest of the query;
  - its source table;
  - what it found, as an outcome class (`ok`, `empty`, `truncated`, or the error class) plus the row
    count;
  - whether the call cites it.

  ⏎ shows the KQL and the raw result. Turns, tokens and cost move to one footer line.
- **G4 — A console-started investigation can be followed live.** The Case tab shows progress, and
  the Investigation tab grows step by step. A selected step stays put while new steps append.
- **G5 — The assessment fills the Case tab.** It carries:
  - what would flip the call;
  - the open question and who can answer it;
  - why the activity is not malicious, when it is not;
  - the entities, each with a state;
  - evidence and research steps that cite their step.

  Evidence means a telemetry fact.
- **G6 — The Defender comment is the Case tab in 1,000 characters.** Its parts are capped and drop
  in a fixed order. It never cuts a sentence, shows no percentage or impact, and claims nothing
  false.
- **G7 — Older runs still open.** They parse and show every section they can. `evaluate` scores
  verdict and impact as before. It adds reports of citation resolution, wrong and missed
  compromise, and open-question presence.
- **G8 — No harm to the verdict or to query health.**

## 3. Non-Goals

- **Verdict semantics.** The `tpPercent` bands, the `impact` enum and their scoring are unchanged.
  Benign True Positive as a scored *classification* is roadmap §5's 2.0 change.
- **Improving impact.** The `impact` field, its description and its prompt text
  (`instructions.ts:38`) stay as they are, and `evaluate` keeps scoring it. The window and the
  comment stop showing it (D6). The 23-of-24 overstatement on the read-only AWS scenarios is
  recorded as input for whoever takes impact up.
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
  - **Phase 2** changes the agent's contract, behind one small live pilot.
  - **Phase 3** connects `evaluate` and the comment to the contract.
  - **Phase 4** measures and publishes.

  *Rationale:* without credits, Phase 1 may be all that ships. So it must already be useful on
  existing runs, and the caps that hash into the contract must be settled before the contract
  moves.
- **D2 — Three tabs: Case, Investigation, Raw.** `[`/`]` cycles through them. The key model is:

  | Tab | ↑/↓ | ⏎ | `g` | esc |
  |---|---|---|---|---|
  | **Case** | Moves between the rows: Alert, Entities, Why, Against, Would flip, Open ?, each Found item, each Did item, "What happened" and "Why the alert fired". | On a collapsed section, toggles it. On any other row, opens the row's detail: its full text, then each query it cites (purpose, source, outcome and KQL, from the trace or from `citedQueries`). | On a row that cites a step, switches to Investigation with the first cited step selected. Without a trace, does nothing. | Returns from the detail. |
  | **Investigation** | Selects a step; the selection is always scrolled into view. | Opens today's `callDetail` for the step. | — | Returns from the detail. |
  | **Raw** | Today's Transcript behaviour. | Today's Transcript behaviour. | — | Today's Transcript behaviour. |

  - **Following a live run:** when the newest step is selected (or nothing is), new steps move the
    selection to the newest. When another step is selected, the selection and scroll stay put.
  - Nothing is pinned. The Case tab opens at the top.
  - The Case and Investigation keys apply only while pane [4] has focus. Today ⏎ is not
    focus-gated (`apps/console/src/ui/app.ts:2149-2156`), and gating it is part of this change.
    Compose and filter modes keep taking every key first.
  - D2's follow rule replaces the Stream tab's `F` sticky-scroll toggle.
  - Pane [3], today titled "Case — <id>", is renamed "Alert — <id>", so only one thing is called
    Case.
- **D3 — The Case layout, for a 68-column usable width.** The first screen holds, top to bottom,
  with exactly three blank rows (marked ◦):
  1. **Alert**, at most 2 lines: the alert title, `rule severity <S>`, the incident time, and the
     tactic and technique.
  2. **Asset**, 1 line.
  3. **Entities**, at most 3 lines. Entities are packed into lines in order: compromised first,
     then attacker-controlled, then the rest. Each entity is its value followed by its state. When
     they do not fit, the last line ends "+k more", or reads only "+k more" if nothing else fits
     beside it.
  4. ◦
  5. **AGENT SAYS**, 1 line: the D9 label. No percentage and no impact appear anywhere in the tab.
  6. ◦
  7. **Why**: the leading side's reason, at most 4 lines.
  8. **Against**: the other side's reason, at most 2 lines.
  9. **Would flip**: `falsifier`, at most 2 lines.
  10. **Open ?**: `<who>: <ask>`, at most 2 lines.
  11. ◦
  12. **Found**: the first evidence item, at most 2 lines.

  A clamped row ends in "…", and ⏎ shows it in full (D2). Values sit in a 56-column text column
  beside a 12-column label gutter. Why, Against and each Found and Did row carry the ids of the
  steps they cite (D11).

  At 41–59 the label is Undetermined. Why and Against become **Malicious** (`tpReason`) and
  **Benign** (`fpReason`), at most 3 lines each, so neither side gets more room.

  Below the first screen come:
  - the rest of Found;
  - **Did**: the `researchDone` items, each with its step link where it cites one;
  - the collapsed "What happened" and "Why the alert fired".

  Older runs use fallbacks:
  - **Entities** fall back, in order, to:
    - the alert's own entities from the transcript (`apps/console/src/view/alert.ts:18-21`), shown
      with their kind and no state;
    - then the alert's `compromisedEntity`;
    - otherwise the line is omitted.
  - **Would flip** and **Open ?** are omitted.
  - **Step links** are absent.

  A step link the run cannot resolve renders as "not kept". That happens for an untraced run when
  the citation is beyond the 8 cited queries kept.

  While a run is live, AGENT SAYS reads `INVESTIGATING · N steps · latest: <asked>`, cut to one
  line with "…", and "Why the alert fired" is expanded.

  The run list (pane [2]) shows the D9 label's short form (`FP`, `BP`, `TP`, `?`) in place of
  `TP n%`.
- **D4 — An Investigation step is one call, drawn on two lines.**
  - **Line 1:** step number, citation id, source table, outcome class with row count, and the cited
    marker.
  - **Line 2:** what the step asked, which is one of:
    - `purpose`;
    - for older traces, a digest of the KQL, `[<window>] <filters> → <shaping>`, built by the rules
      in §4.3 and truncated to the line;
    - for non-KQL or unparseable queries, the raw text, truncated.

    The time window stays in the digest because it is often the whole question. Without it, the
    captured run's "bob.jones, any time" and "bob.jones after the sign-in" read identically.
  - **The submit step** reads `submitted — <D9 label>`.

  The outcome class is `classifyQueryOutcome`, which counts a `count()` of 0 as `zero_rows` and
  shows it as `empty`. The class reaches the console in one of two ways:
  - **New traces:** the harness emits a `query_step { toolCallId, outcome, citationId? }` event for
    every query call, including engine errors and argument-validation failures. A thrown tool
    reaches Pi as `details: {}`, so `details` cannot carry the class. The event is harness-owned
    and model-invisible, like `schema_coverage` (`apps/investigator/src/harness.ts:41,247,376-386`).
  - **Older traces:** the console's data layer applies the same function, from `@soc/contracts`,
    to the recorded call and result.

  An in-flight call shows `running`. The cited marker appears only once the run has submitted. One
  footer line carries turns, calls, failures, tokens, cost and duration, and reasoning shows as one
  dim line per turn.
- **D5 — The field caps come from the layout budget.** The budget assumes 56 columns of text. The
  proposed caps:

  | Field | Proposed cap | Lines |
  |---|---|---|
  | `falsifier` | 100 | ≤2 |
  | `openQuestion.ask` | 85 | ≤2, after a `<who>: ` prefix of up to 13 |
  | entity `value` | 32 | at worst one entity per line: 32 + a space + `attacker-controlled` (19) = 52 |
  | `purpose` | 58 | its own step line: 68 columns less the 10-column indent |

  The caps leave about 10 columns per line for word wrap, so a capped field never wraps past its
  line count.

  `tpReason` and `fpReason` stay uncapped. The tab clamps them (D3), and ⏎ shows them in full.

  The first screen therefore needs at most 22 rows, in both layouts and while live:
  - alert 2, asset 1, entities 3;
  - call 1, Why and Against 6 (4+2, or 3+3 at 41–59), would flip 2, open question 2;
  - first Found item 2;
  - the 3 blank rows D3 fixes.

  That is inside the 26 body rows at 120×32. Phase 1 proves it with every field at its maximum
  (AC3). If the budget fails, Phase 1 lowers the caps or the clamps before the Phase 2 hash move,
  never after.
- **D6 — Impact and the likelihood percentage are recorded, not shown.**
  - `impact`, `tpPercent` and `fpPercent` stay in the contract, the run record and `evaluate`'s
    scoring, unchanged.
  - No percentage and no impact appear in:
    - the Case tab;
    - the Investigation tab's submit step;
    - the run list;
    - either comment form.
  - The analyst sees the call, as the D9 label, and the reasoning behind it.
  - Raw, and the submit step's `callDetail` (which shows the raw submit arguments), are audit views
    and still show both.

  *Rationale:* the maintainer, reviewing the mockup on 2026-12-21, gave two reasons.
  - **Impact is the agent's guess stated as fact.** It is wrong in 23 of 24 draws on the read-only
    AWS scenarios.
  - **A percentage reads as a score, not a call.**
- **D7 — The prompt defines evidence.**
  - Evidence is a telemetry fact.
  - Documentation, schema descriptions, and a vendor's or Sentinel's own status are context, never
    evidence.
  - Each evidence item names its table and filter, and cites its step.
- **D8 — The agent-facing contract.**
  - `purpose` becomes a *required* parameter on `query_security_data` ("the question this query
    answers", capped per D5). A missing purpose costs one correctable error. It lands in the
    `tool_argument` class, which is a Holm member of the harm check (`harm-check.ts:209-218`). A2
    is therefore gated through that member, by design.
  - Four optional submit fields:
    - `falsifier`;
    - `openQuestion { ask, who: user | asset-owner | admin | t2 }`;
    - `benignBasis` (`rule-misfire | authorised-activity`, used at ≤40);
    - `entities`: up to 8 of `{ value, kind: account | host | ip | domain | app | file | other,
      state: compromised | targeted-only | attacker-controlled | clean | unknown }`.
      `attacker-controlled` marks the actor's own infrastructure, and it never counts as
      compromise.

  The caps are the ones D5 settled. There is no separate "decisive" field: Why is the leading
  side's reason, which D9 rewords to be the strongest evidence for that side.
- **D9 — The reason and likelihood descriptions are reworded in the same hash move.**
  - `tpPercent` and `fpPercent` become the likelihood that the activity is, or is not, malicious.
  - `tpReason` and `fpReason` become "the strongest evidence for this side, stated even when it
    lost".
  - `impact`'s description is unchanged.
  - Bands and scoring are unchanged.
  - The window and the comment show an `AnalystClassification` label, for display only:

    | Likelihood | Label | Short |
    |---|---|---|
    | ≥60 | True positive | TP |
    | 41–59 | Undetermined | ? |
    | ≤40 with `authorised-activity` | Benign positive — authorised activity | BP |
    | ≤40 with `rule-misfire` | False positive — rule misfire | FP |
    | ≤40, otherwise | False positive | FP |
- **D10 — `openQuestion` replaces `nextAction`.** ADR 018 records how it answers ADR 005 §1 and
  PRD-10:
  - its presence is reported on inconclusive scenarios (D14), not scored;
  - it asks about a fact, not a remediation;
  - it is bounded and optional;
  - it states uncertainty rather than an action.
- **D11 — Citation ids come from the tool layer and are cited inline.**
  - Only a successful `query_security_data`, `web_search` or `web_fetch` call gets an id (`qN` or
    `wN`). Ids are numbered per investigation, from a registry in the tool layer.
  - The id leads the result text as `[qN] `. The format is one hashed constant.
  - The classifier strips the id before it parses the result.
  - The model cites in `tpReason`, `fpReason`, `keyEvidence` and `researchDone` only. The Case tab
    shows these as Why/Against, Found and Did, so the reason an analyst is most likely to challenge
    links to its queries too. Unknown ids are dropped and counted, never rejected.
  - The token pattern lives in `@soc/contracts` from Phase 1, and the console reads it there.
  - The console learns a call's id from the `query_step` event (D4), never by parsing the result
    text.
  - Each result (`InvestigationResult`) records `citations: { resolved, unresolved }` and a
    `citedQueries` block. That block holds cited calls only, and no results:
    - up to 8 query entries `{ id, source, purpose, kql }`, with `kql` ≤2,000 characters;
    - up to 8 web entries, each `{ id, query }` or `{ id, url }`.

  ADR 018 amends ADR 008 §1 and §6, and AGENTS.md §10.
- **D12 — The comment is the Case tab, capped.** It keeps the Case order, and it carries no
  percentage and no impact (D6).
  - **The call line** reads `Agent's assessment: <D9 label, lower case>`, for example "Agent's
    assessment: false positive".
  - **It amends ADR 013 §2**, which has the comment state a likelihood. The comment states the
    agent's assessment in words instead. It still never writes Defender's `classification`,
    `status` or `determination` fields, so PRD-10 §3 holds unchanged.
  - **The closing line keeps the disclaimer** that status and classification are unchanged. The
    forbidden-word test keeps the enum spellings (`TruePositive`, `BenignPositive`, …) and adds
    "Not malicious". ADR 018 records this reading.

  Each never-dropped part has a cap:

  | Part | Cap |
  |---|---|
  | Call line | 110 |
  | Why: the leading side's reason; at 41–59, "Malicious: …" and "Benign: …" at ≤140 each | 300 |
  | Compromised line, only when `entities` has a `compromised` member | 120 |
  | First Found item | 280 |
  | Closing line | 70 |

  - The Compromised line never falls back to the alert's `compromisedEntity`: on a false positive,
    that would name the user as compromised.
  - With the marker (≤54), the parts total at most about 960 characters.
  - The rest drops from the bottom up:
    1. the narrative, which ADR 013 §8 kept and this amends;
    2. Did;
    3. Found items 3 and 2;
    4. Against;
    5. Would flip;
    6. the open question.

  - A capped part ends at a sentence boundary, or at a word boundary followed by "…".
  - Citation tokens are stripped, and every published field is defanged.
  - The brief (Defender) form uses only paragraphs separated by blank lines, the one structure
    `renderBrief` already publishes (`publish.ts:114-127`). Found items are separate paragraphs.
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
- **D15 — The harm check.**
  - `scripts/harm-check.ts` runs as it stands: paired sign-flip over Brier and the query-failure
    classes, under Holm correction.
  - Draws: 14 scenarios on `gpt-5.6-luna`, 3 per scenario per arm.
    - Arm A, `main`: reuses runs with a matching condition key where they exist.
    - Arm B: this branch.
  - **Ship rule:** no member worse after Holm.
  - Pilot runs never enter arm B.
- **D16 — One pilot, before the condition is fixed.**
  - **Contract pilot:** after the D7 and D9 text, the `purpose` parameter, the new fields and the
    citation flow, run 4 investigations, covering `sunburst-domain-inconclusive` and
    `aws-bob-jones-readonly`.
    - Gate: the provider accepts the schema, `purpose` is present, and citations meet A1.
  - **Discards and hashes:** pilot runs are discarded. The condition is fixed after the pilot. A
    missed gate gets one revision and a re-pilot, and a second miss escalates.
  - **Merging:** if the harm check fails, Phases 2–4 do not merge, and Phase 1 stands.

### 4.2 Assumptions (load-bearing)

- **A1** — The model cites real steps once a result starts with its id. The contract pilot and the
  harm check require two things: at least 50% of `keyEvidence` items carry a resolved citation, and
  at least 75% of those are table matches.
- **A2** — A required `purpose` and four optional fields do not raise turns, tokens or validation
  failures materially. The harm check reports all three.
- **A3** — With the D12 caps, the comment fits 1,000 characters in two cases: for every corpus
  summary, including the 58% case in `.data/research/prd14-phase0/`, and at schema maximum.
- **A4** — The D3 first screen fits in 26 body rows at 120×32 with every field at its D5 cap and
  every clamp full. AC3 measures this in Phase 1.
- **A5** — Each scenario's compromised entities can be read off its `summary`.
- **A6** — The trace already records each successful call's `details` and every call's arguments
  and result text (*checked 2026-12-20*: 13 `tool_execution_end` events on the bob.jones trace).
  A failed call carries `details: {}`, which is why D4 adds a harness `query_step` event, and why
  the console classifies older traces itself.
- **A7** — The D4 digest gives distinct, non-blank "asked" lines on older traces. *Checked
  2026-12-21* on the captured bob.jones trace: 11 query steps, 11 distinct digests.

### 4.3 Design details

**Case tab.** The usable width at 120×32 is 68 columns.

On a Phase-3 run (bob.jones; the agent's wording is illustrative). The rows down to the first
Found item are the first screen; Open ? is absent because this run has no open question.

```text
Alert       AWS console sign-in · rule severity MED
            2026-12-15 16:39Z · InitialAccess T1078.004
Asset       bob.jones
Entities    mirage COMPROMISED · 198.51.100.42 attacker-controlled
            bob.jones clean · 203.0.113.50 clean

AGENT SAYS  Benign positive — authorised activity

Why         The sign-in used MFA from the only address bob.jones
            has ever used, his other four calls only read, and
            nothing followed the sign-in.                q4 q9 q11 ▸
Against     A successful console sign-in from an external
            address, which is what the rule exists to catch.
Would flip  a write or IAM call by bob.jones, or a bob.jones
            session without MFA

Found     ▶ · ConsoleLogin 16:39Z from 203.0.113.50, MFA=true,  q4 ▸
              Success
            · bob.jones has 5 events ever: the sign-in plus     q9 ▸
              Describe*/Get*
            · the hour's CreateUser, StopLogging, DeleteTrail   q7 ▸
              were mirage

Did         · pulled the alert and other alerts for bob.jones   q3 ▸
            · listed every bob.jones event in the alert hour    q4 ▸
            · looked for bob.jones activity after the sign-in: q11 ▸
              none
▸ What happened
▸ Why the alert fired
```

On today's captured run, the same tab shows:
- Why and Against from `fpReason` and `tpReason`;
- the alert's own entities, without state;
- Found and Did from `keyEvidence` and `researchDone`, without links;
- no Would flip and no Open ?.

**Investigation tab** (each step takes two lines). On the captured run, from the D4 digest:

```text
 ┄ turn 4
 10       AWSCloudTrail   ok · 1 row
          [any time] "bob.jones" → summarize
 11       AWSCloudTrail   ok · 1 row
          [any time] "203.0.113.50" → summarize
▶12       AWSCloudTrail   ok · 1 row
          [16:39–24:00] "bob.jones" → summarize
 ┄ turn 5 · Clarifying impact definitions
 13       submitted — False positive
 5 turns · 13 calls · 0 failed · 37.7k tokens · $0.0065 · 33 s
```

On a Phase-3 run, line 2 is the agent's `purpose`, line 1 carries `qN`, and cited steps carry `●`:

```text
  5  q4   AWSCloudTrail   ok · 5 rows                         ●
          bob.jones's events in the alert hour, in full
```

**The D4 digest, for traces without `purpose`.** It is a pure function in `src/view`, with no
general KQL parser. When a rule cannot apply, it falls back to the raw text.

| Part | Rule |
|---|---|
| Parse | Strip comments, then split the query on top-level `\|`. The first stage must be a bare table name. A leading `let`, `union`, `search` or anything else makes the query unparseable: the raw text, truncated. |
| Time predicates | Predicates in `where` stages on `TimeGenerated` or `Timestamp`: `between (datetime(a) .. datetime(b))`, `>`/`>=`/`<`/`<=` against `datetime(x)`, and `> ago(d)`. They are taken out of the filters and rendered as `<window>`. |
| `<window>` | Both bounds on one UTC day: `HH:MM–HH:MM`, where an end of `00:00` the next day or `23:59:59` reads `24:00`. A whole day (`00:00–24:00`): `Mon D`. Several whole days: `Mon D–D`, or `Mon D–Mon D` across months. Any other span: `Mon D HH:MM–Mon D HH:MM`. `ago(7d)`: `last 7d`. One bound only: `from …` or `until …`. A time predicate of another form: `time filter`. No time predicate: `any time`. |
| `<filters>` | For each remaining `where` predicate, its literal operands: double- or single-quoted strings, numbers and booleans. Each is cut to at most 14 characters including the "…". An `in`/`in~`/`!in` list renders `<column> in N values`, with N counted by parsing the list. A predicate with no literal renders `<column> filter`. A predicate's own `and`/`or` is kept, and separate `where` stages join with ` and `. With no `where` predicate left: `all events`. |
| `<shaping>` | The last stage whose operator is not `where`, `order`, `sort`, `take`, `limit`, `top` or `extend`. `summarize … by a, b` renders `summarize by a, b`, with `bin(col, 1h)` written `col/1h`. `project` renders `project N cols`. `count` stays `count`. With no such stage, the ` → <shaping>` part is omitted. |
| Line | `[<window>] <filters> → <shaping>`, cut to 58 columns with "…". |

AC20 holds this table to a case list.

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
- Neither form shows a percentage or impact. These go:
  - in `renderFindings`: the "N% true positive, M% false positive" opener and the `Impact:` line
    (`publish.ts:34-35`), and the "Supporting a true/false positive:" lines, which become Why and
    Against;
  - in `renderBrief`: the "N% true positive, impact X" opener (`publish.ts:118`).
- The test assertions that "90% true positive" and "Impact: …" appear
  (`test/publish.test.ts:235,251-252`) become absence checks. The docstrings at `publish.ts:28`
  and `packages/contracts/src/analyst.ts:12` are updated to the ADR 018 reading.
- `defangSummary` covers every published field.
- The forbidden-word test gains "Not malicious".

**`evaluate` and the harm check.**

- `report.ts` prints the D14 columns.
- `condition.ts` learns the new fields.
- `harm-check.ts` is unchanged.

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

- builds the three tabs and the D2 key model, and renames pane [3];
- builds the full D3 Case layout, with its fallbacks, and the run list's short label;
- builds the D4 Investigation steps, with the digest for older traces;
- moves `classifyQueryOutcome` and the token pattern to `@soc/contracts`;
- has the harness emit the `query_step` event;
- settles the D5 caps and clamps;
- moves `BANDS` to `@soc/contracts` (D13);
- renders the comment from the current fields (D12), with defanging, without the percentage,
  impact or the false line;
- adds two console fixtures:
  - one bob.jones lab run with its trace, captured from `.data/bench-prd13/arm-b` with its date
    beside it. This is Training Lab data only, never the company world.
  - one hand-written maximum-length run that carries every Phase 2 field: 8 entities × 40
    characters, a 500-character first evidence item, 600-character reasons, every other field at
    its cap, and 9 cited queries.

*Exit:* AC1–AC8, AC19 and AC20 green, and `bun run check` green. `promptHash` and `submissionHash` are
unchanged.
This phase may merge on its own.

**Phase 2 — The agent's contract, behind one pilot.** In order:

1. F3 proven.
2. The D7 and D9 text, `purpose`, the D8 fields, the D11 registry, prefix, hashed marker and
   classifier strip, and the record fields.
3. The contract pilot.

*Exit:* AC9–AC12 green and `bun run check` green. If the gate is missed, D16 applies.

**Phase 3 — `evaluate` and the comment read the contract.** This phase:

- connects the Case tab to the live data;
- adds `compromisedEntities` and the `Scenario` schema;
- adds the D14 columns;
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
| Harm-check members worse after Holm (Brier, query classes) | — | 0 |
| Investigation query steps with an agent-written purpose | 0 | ≥95% |
| Empty aggregates shown as a hit (bench-prd13/arm-b) | 32 of 65 empty results | 0 on new traces |
| `keyEvidence` items with a resolved citation; table matches | n/a | ≥50%; ≥75% |
| `researchDone` items with a resolved citation | n/a | reported |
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
- [ ] The TP/FP likelihood bar in `verdictHead`; `TP n%` in the run list (`ui/panes/lists.ts:154`);
      `TP n / FP m` on the submit row (`view/activity.ts:98`).
- [ ] The dead `resultRows` (`ui/panes/lists.ts:184-214`), which also shows TP% and impact.
- [ ] The help overlay's IMPACT section (`ui/app.ts:301-311`).
- [ ] "For / Against" heading the verdict.
- [ ] `renderFindings`' percentage opener, `Impact:` line and "Supporting a true/false positive:"
      lines.
- [ ] `renderBrief`'s percentage-and-impact opener, its false closing line and its mid-sentence
      clip.
- [ ] The docstrings at `publish.ts:28` and `packages/contracts/src/analyst.ts:12`.
- [ ] The `verdictHead` docstring, made true.
- [ ] The progress text "Activity and Stream follow this live".
- [ ] Pane [3]'s "Case" title.

## 9. Acceptance criteria

- [ ] **AC1** — Given the captured bob.jones run with its trace, When the console opens it, Then the
      tab strip shows exactly Case · Investigation · Raw, `[`/`]` cycles through all three, and pane
      [3] is titled "Alert". _(test: e2e, OpenTUI test renderer, fixture captured from
      `.data/bench-prd13/arm-b`)_
- [ ] **AC2** — Given that run at 120×32, When the Case tab renders, Then the first screen shows
      all of these:
      - the alert facts with `rule severity MED`;
      - the asset and the alert's entities;
      - `AGENT SAYS  False positive`;
      - Why from `fpReason` and Against from `tpReason`, clamped to 4 and 2 lines;
      - the first Found item.

      Also:
      - The tab renders byte-identically when the run's `tpPercent` and `fpPercent` are changed
        within the same band, and when `impact` is changed. No "FOR — TRUE POSITIVE" heading
        appears.
      - The run list shows `FP`, not `TP 20%`.
      - Did lists the five `researchDone` items.
      - "What happened" and "Why the alert fired" are collapsed, and ⏎ expands each.
      - ⏎ on Against opens a detail with `tpReason` in full.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC3** — Given the hand-written maximum-length run, When the Case tab renders at 120×32, Then
      the D3 first-screen block fits in the 26 body rows with no field cut mid-word, and every row,
      the label gutter included, is within 68 columns:
      - Entities stop at 3 lines ending in "+k more".
      - Why, Against and the first Found item stop at 4, 2 and 2 lines ending in "…".
      - Would flip and Open ? each fit in 2 lines without a clamp.

      The fixture holds:
      - 8 entities × 32 characters, three of them `attacker-controlled`;
      - 600-character reasons and a 500-character first evidence item;
      - `openQuestion.who: asset-owner`;
      - every D5 field at its cap.

      It renders twice:
      - at 20% with `benignBasis: authorised-activity`, the longest label;
      - at 50%, where the Malicious and Benign rows stop at 3 lines each.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC4** — Given the captured run, When the Investigation tab renders, Then:
      - there is one row per call (13);
      - no query step's "asked" line is blank;
      - the 11 query steps have 11 distinct "asked" lines, and step 12's reads
        `[16:39–24:00] "bob.jones" → summarize`;
      - every step shows its source and an outcome class, computed by the console's data layer
        because this trace predates `query_step`. The class matches `classifyQueryOutcome` on the
        same call.
      - the submit step reads `submitted — False positive`;
      - one footer line carries turns, tokens and cost;
      - no step row carries a cost;
      - ⏎ on a step shows its KQL and result.

      _(test: e2e, OpenTUI test renderer)_
- [ ] **AC5** — Given a new-format trace (carrying `query_step` events) appended live, When it gains a
      running call, then a completed `count()` returning 0, then a failed query, Then the rows read
      `running` → `empty`, and the failed query shows its error class taken from its `query_step`
      event.
      - With the newest step selected, the selection follows each new step.
      - With an earlier step selected, the selection and scroll stay put.
      - No step carries `●` before the run submits.
      - The Case tab reads `INVESTIGATING · 3 steps` with the latest step, on one line, and "Why the
        alert fired" is expanded.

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
      - keeps, within their caps, every never-dropped part the summary can supply (the Compromised
        line is absent, since these summaries carry no `entities`);
      - ends no part mid-sentence;
      - uses only paragraphs separated by blank lines;
      - is byte-identical when `tpPercent`/`fpPercent` change within the band and when `impact`
        changes, and contains no `% true positive` opener and no `Impact:` line;
      - contains no citation token and no forbidden word, and keeps the "status and classification
        are unchanged" disclaimer;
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
- [ ] **AC12** — Given the contract pilot, When it completes, Then the provider rejects no request,
      at least 95% of query steps carry a `purpose`, and citations meet A1.
      _(test: live, model of record; smoke test)_
- [ ] **AC13** — Given a Phase-3 run at 20% carrying every new field, an attacker-controlled entity,
      `benignBasis: authorised-activity` and `citedQueries`, but **no trace**, When the Case tab
      renders, Then:
      - it shows `Benign positive — authorised activity`;
      - it shows entities grouped by state, with the attacker-controlled one not under Compromised;
      - it shows Would flip, and the open question with who can answer it;
      - ⏎ on Why, or on a Found or Did row, opens a detail with the full text and each cited query's
        purpose and KQL;
      - a link to a 9th cited query reads "not kept";
      - `g` does nothing.

      With a trace, `g` on a citing row switches to Investigation with the first cited step selected
      and marked ●.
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
      - no attacker-controlled entity is on the Compromised line;
      - with no `compromised` entity, there is no Compromised line;
      - the call line reads `Agent's assessment: benign positive — authorised activity`;
      - the body is byte-identical when `tpPercent`/`fpPercent` change within the band and when
        `impact` changes.

      _(test: unit)_
- [ ] **AC17** — Given a Phase-3 summary from a live run and a Defender test-tenant incident with no
      prior marker, When the comment is published and read back through Graph, Then:
      - the outcome is `published`;
      - the text is at most 1,000 characters;
      - paragraphs survive;
      - no citation token or forbidden word appears.

      _(test: live, the Defender test tenant)_
- [ ] **AC18** — Given the D15 harm check, When arm B is compared with arm A, Then no member is
      worse after Holm. §6 records the rest. _(test: live, model of record)_
- [ ] **AC19** — Given the hand-written maximum-length run with 9 cited queries and no trace, When
      the Case tab is focused and ⏎ is pressed on the first Found item, Then the detail shows the
      item's full 500 characters, then the cited query's purpose and KQL from `citedQueries`, and
      esc returns. A link to the 9th cited query reads "not kept". With pane [1] focused instead,
      ⏎ and `g` do not act on the Case tab. _(test: e2e, OpenTUI test renderer)_
- [ ] **AC20** — Given the digest function and a case list, When each query is digested, Then each
      line matches its expected text exactly. The case list covers:
      - a within-day window;
      - a whole day with an exclusive `00:00` end;
      - a window ending `23:59:59`;
      - several whole days, and across a month boundary;
      - a partial window across midnight;
      - `ago(7d)`, and an open-ended `>=`;
      - a `Timestamp` column;
      - no `where`;
      - predicates joined with `and` and with `or`, and two `where` stages;
      - a numeric and a single-quoted literal;
      - `in~ ("a", "b")`, with a space after the comma;
      - `summarize … by bin(TimeGenerated, 1h), User`;
      - a trailing `take`;
      - `let`, `union`, and non-KQL text, each falling back to raw text.

      The 11 query steps of the captured run are in the list too. _(test: unit)_

## 10. Open questions

1. **Does Phase 3 wait for the T1/T2 analyst study?** *Recommendation:* no. Phase 1 gives the study
   the window, and its layout can change after the study without moving a hash, because the caps
   are settled in Phase 1. This needs your word at build approval.
2. **Credits.** The pilot takes 4 investigations. The harm check takes up to 84:
   - arm B: 42;
   - arm A: 42, none if arm A can reuse existing runs.

   All on `gpt-5.6-luna`. Without credits, AC12 and AC18 are carried and Phases 2–4 wait, while
   Phase 1 still ships.
3. **Defender test-tenant access for AC17.** Credentials and a fresh incident are needed at Phase
   4. Without them, AC17 is carried.

## 11. References

- Roadmap §5 and §6.
- PRD-3 and PRD-5, which defined the current tab set.
- ADR 005 §1, ADR 006, ADR 007, ADR 008 §1/§6/§7, ADR 013 §8, and PRD-10 §3 / §4.1 D5.
- AGENTS.md §3, §10 and §15.
- Code:
  - `apps/console/src/ui/app.ts:65-78, 717, 1178, 1427-1429, 1849-1856`;
  - `apps/console/src/ui/panes/main.ts`;
  - `apps/console/src/view/{activity.ts,alert.ts,layout.ts,run-list.ts}`;
  - `apps/console/src/ui/panes/lists.ts:154, 184-214`;
  - `apps/console/src/index.ts:63`;
  - `apps/investigator/src/publish.ts:28, 34-35, 118` and `test/publish.test.ts:235, 248-263`;
  - `docs/adr/013-findings-write-path.md` §2 and §8;
  - `apps/investigator/src/tools/query-security-data.ts:127-133`;
  - `apps/investigator/src/query-outcomes.ts:194-222`;
  - `scripts/harm-check.ts`.
- Mockups (2026-12-21, from the captured run): the Case and Investigation frames in §4.3.
- External sources from framing:
  - Dropzone docs;
  - Microsoft Security Copilot Triage Agent;
  - Google SecOps triage agent;
  - Prophet, "How to evaluate AI SOC analysts";
  - CrowdStrike on calibration;
  - arXiv 2503.02065;
  - arXiv 2511.13860.
