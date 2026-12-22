# PRD-15 — The analyst window

**Status:** Approved — 2026-12-21, build approved for Phase 1 ("go ahead and build phase 1 …
otherwise, good to go"), then end to end ("Build end-to-end and tell me when you're ready"). §10
is resolved: Phases 2–4 ran on Claude Haiku 5.5 (ADR 018 §7), and AC17 ran on the test tenant.

Draft history: reworked 2026-12-20 around the analyst window, on the maintainer's word ("yes,
rework PRD-15 around the analyst window"), and design reviewed in two rounds. Revised 2026-12-21
after the maintainer reviewed the Case tab mockup ("yes, cut impact and update the PRD"):
- impact and the likelihood percentage leave the window and the comment;
- the impact work is cut;
- the Case tab is laid out for checking the agent's call.

Design reviewed 2026-12-21: one round on the revision. Its blocking finding (the comment needed
an ADR 013 amendment) and all six major findings are applied.

Revised again 2026-12-21 to fold in the SOC operating-model research
([`research-soc-operating-model.md`](./research-soc-operating-model.md)), on the maintainer's word
("yes pls"). The additions:
- typed absence;
- the basis of a benign call, including "nothing found";
- Would flip as a checklist;
- a Looked at row;
- an uncited marker.

The reviewer agent the research sketches is future work. Design reviewed 2026-12-21: one round on
this revision, which found nothing blocking. All five major findings and all five minor ones are
applied. They covered:
- Looked at's width, which gave it a third line;
- telling unresolved citations from queries that were not kept;
- outcome words on every link;
- reporting and gating of the `benignBasis` check;
- failed windows;
- the console reader.

Rendered 2026-12-21. Eleven frames were drawn at 120×32 from real lab runs and traces, in the
console's palette:
- one alert of each call type;
- today's run;
- the live state;
- the maximum-length fixture;
- both ⏎ details;
- both Investigation variants.

The render pass changed the design:
- outcome words replace glyph marks;
- Likely benign is drawn neutral;
- "Still open" replaces "Open ?";
- Alert line 2 drops the tactic when it is too long;
- entity values are shortened in the middle rather than capped at 32;
- "not queried" skips app entities;
- one shared window formatter serves both tabs.

It also found two measured defects:
- the digest left 18% of runs without a window;
- the classifier counts 349 empty results as `ok`.

An independent review of the render-pass changes found two blocking and two major issues, all
applied:
- Looked at's counts come from the re-classified trace, not from old artifact counters;
- the comment's Compromised line shortens values;
- "not queried" uses an exclusion matching Sentinel's entity types;
- the window rules are ordered and complete.

Build approved 2026-12-21.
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

The SOC operating-model research (2026-12-21) adds three findings:
- **Missed attacks hinge on scope, baseline and missing data.** Above all, an empty or failed
  query gets read as "nothing happened".
- **"False positive" often hides "could not attribute".**
- **Every challenge technique asks one question:** if the other explanation were true, what would
  we expect to see, and did we look?

The Case tab therefore shows:
- what the agent looked at;
- which checks came back empty;
- whether a benign call rests on benign evidence or only on finding nothing;
- what it expected and did not check;
- which reasoning cites no query.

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
  - Looked at: the time windows queried, the checks with their empty and failed counts, and any
    entity no query named;
  - the agent's call, as a label with no percentage and no impact;
  - Why: the agent's reason for the call;
  - Against: the strongest case the agent set aside;
  - Would flip: what the agent would expect to see if its call were wrong, each item marked not
    seen or not checked;
  - the open question;
  - the first Found item.

  Reasoning or evidence that cites no query is marked `uncited`. A Found or Did item resting on
  an empty result shows that step and its window.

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
  - what would flip the call, as a checklist of expected observations, each marked not seen (with
    its step) or not checked;
  - the open question and who can answer it;
  - why the activity is not malicious, when it is not, including when that rests only on finding
    nothing;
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
- **A timeline, enumerated hypotheses or an assumptions list.** Roadmap §5. Would flip (D8) covers
  the reverse hypothesis's core.
- **A reviewer (T2) agent behind the investigator.** The research note sketches one. It needs its
  own PRD and ADR (AGENTS.md §15).
- **Entities seen in results but never queried.** Finding them means reading result rows, which
  AGENTS.md §10 keeps out of the console. D17's "not queried" reads only query text.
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
  | **Case** | Moves between the rows: Alert, Entities, Looked at, Why, Against, Would flip, Still open, each Found item, each Did item, "What happened" and "Why the alert fired". | On a collapsed section, toggles it. On Looked at, opens its detail: every query step's window and source, the full counts and every entity not queried. On any other row, opens the row's detail: its full text, then each query it cites (purpose, source, outcome, window and KQL, from the trace or from `citedQueries`). | On a row that cites a step, switches to Investigation with the first cited step selected. Without a trace, does nothing. | Returns from the detail. |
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
  1. **Alert**, 2 lines. Line 1 is the alert title, clamped with "…". Line 2 is `rule severity <S>
     · <incident time> · <tactic> <technique>`. When line 2 does not fit, the tactic drops and the
     technique id stays. On the avsvmcloud run, line 2's value needed 68 columns against the
     56-column text column. Line 2 shows the incident start time only, and with several
     techniques, the first. If it still does not fit, it is clamped with "…".
  2. **Asset**, 1 line.
  3. **Entities**, at most 3 lines. Entities are packed into lines in order: compromised first,
     then attacker-controlled, then the rest. Each entity is its value followed by its state, with
     `targeted-only` shown as `targeted`. A
     value longer than 36 columns is shortened in the middle with "…", and ⏎ shows it in full.
     When the entities do not fit, the last line ends "+k more", or reads only "+k more" if
     nothing else fits beside it.
  4. **Looked at**, at most 3 lines: the windows queried, the check counts, and any entity no
     query names (D17).
  5. ◦
  6. **AGENT SAYS**, 1 line: the D9 label. No percentage and no impact appear anywhere in the tab.
  7. ◦
  8. **Why**: the leading side's reason, at most 4 lines.
  9. **Against**: the other side's reason, at most 2 lines.
  10. **Would flip**: the `wouldFlip` items, one line each, at most 3. Each line is
      `· <expect>`, with its status right-aligned in the link column:
      - `not seen qN ▸`: the cited query returned data, and the observation was not in it;
      - `empty qN ▸` or `truncated qN ▸`: the cited query returned nothing, or was cut (D17);
      - `not seen qN`, without ▸, when the step is not kept;
      - `not seen uncited`;
      - `not checked`.
  11. **Still open**: `<who>: <ask>`, at most 2 lines. The label is "STILL OPEN"; "OPEN ?" read
      as a typo in the render.
  12. ◦
  13. **Found**: the first evidence item, at most 2 lines, absence line included (D17).

  A clamped row ends in "…", and ⏎ shows it in full (D2). Labels are upper case in the label
  colour, as in today's verdict view. Values sit in a 56-column text column beside a 12-column
  label gutter. Why, Against and each Found and Did row carry the ids of the steps they cite (D11).
  The ids are right-aligned on the row's last line. When they do not fit beside the text, the last
  words move down a line rather than leaving the ids alone on a line.

  In the link column of Why and Against, an id whose step came back empty or truncated is
  followed by the word, never a glyph. The rule:
  - plain ids come first;
  - then ` · `, then each group of empty or truncated ids followed once by its word, for example
    `q3 · q4 empty ▸`;
  - when every id is empty, there is no separator: `q6 q11 q12 empty ▸` means all three were
    empty.

  On Found and Did rows those ids move to the absence line instead (D17). A `∅` mark was tried and rejected,
  because in a terminal font `q4∅` reads as "q40". On a run that records `citations`, a Why,
  Against or Found row that resolves no citation reads `uncited` in the link column instead
  (D17).

  The selected row has a faint background band and a bar in the indent, and its label turns
  bright. The call's colour follows its direction:
  - True positive: red;
  - False positive and Benign positive: green;
  - Undetermined: amber;
  - Likely benign — nothing malicious found: neutral bold. It rests on absence, so it does not
    borrow the benign green, the colour analysts over-trust (§1).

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
  - **Looked at** keeps what its sources supply (D17), and is omitted when they supply nothing.
  - **Would flip** and **Still open** are omitted.
  - **Step links**, absence lines and `uncited` are absent.

  A step link the run cannot resolve renders as "not kept". That happens for an untraced run when
  the citation is beyond the 8 cited queries kept.

  While a run is live:
  - AGENT SAYS reads `INVESTIGATING · N steps · latest: <asked>`, cut to one line with "…";
  - Looked at grows with the trace;
  - "Why the alert fired" is expanded;
  - a dim line under it reads "Each check appears on the Investigation tab as it runs. ]";
  - the run list shows the running row's ● and leaves its label column blank.

  The run list (pane [2]) shows the D9 label's short form (`FP`, `BP`, `NF`, `TP`, `?`) in place
  of `TP n%`. The help overlay spells out each short form.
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
  shows it as `empty`.

  Phase 1 fixes one gap in it. A `summarize` without `by` that matched nothing returns one row such
  as `[0, [], [], null]`, and today only `0`, `null`, `""` and `"0"` count as empty cells, so
  that row is classed `ok`. The fix counts `[]` and `{}` as empty too.
  - Measured 2026-12-21 over the 3,536 stored query steps: 349 move from `ok` to `zero_rows`.
    That is 30% of all empty results.
  - One of them is the srv-dc01 run's SecurityEvent check, which the agent itself reported as
    zero rows.
  - Both classes are successes, so no harm-check member changes (`harm-check.ts:206` gates only
    `isFailure` classes).
  - `coverage-bench`'s `zero_rows` and "wasted" figures rise, so a before/after comparison must
    re-classify both sides. The class reaches the console in one of two ways:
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
  | `wouldFlip[].expect` | 36 | 1 each, ≤3 items: `· ` (2) + 36 + a 2-column gap + a 16-column status = 56. The widest statuses are `not seen uncited` (16) and `truncated q12 ▸` (15) |
  | `openQuestion.ask` | 85 | ≤2, after a `<who>: ` prefix of up to 13 |
  | entity `value` | 128 | the view shortens values over 36 columns in the middle, so at worst one entity per line: 36 + a space + `attacker-controlled` (19) = 56. A 32 cap would have cut ordinary lab UPNs: `adelev@m365x816222.onmicrosoft.com` is 34, `VadimJ@buildseccxpninja.onmicrosoft.com` 39 |
  | `purpose` | 58 | its own step line: 68 columns less the 10-column indent |

  The wrapped caps leave about 10 columns per line for word wrap, so a capped field never wraps
  past its line count. `expect` never wraps: its line is fixed-width.

  `tpReason` and `fpReason` stay uncapped. The tab clamps them (D3), and ⏎ shows them in full.

  The first screen therefore needs at most 26 rows, in both layouts and while live:
  - alert 2, asset 1, entities 3, looked at 3;
  - call 1, Why and Against 6 (4+2, or 3+3 at 41–59), would flip 3, open question 2;
  - first Found item 2, absence line included;
  - the 3 blank rows D3 fixes.

  That fills the 26 body rows at 120×32, with no row spare. Looked at takes its third line only
  when an entity is not queried. Phase 1 proves it with every field at its maximum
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
  - Three optional submit fields:
    - `wouldFlip`: up to 3 of `{ expect, status: not-seen | not-checked, cite? }`.
      - `expect` is an observation the agent would expect if its call were wrong. At 41–59, it is
        an observation that would settle the call.
      - `not-seen` means a query looked for it and found nothing, and `cite` names that query's id
        (D11).
      - `not-checked` means no query looked. These items are the analyst's to-do list.
    - `openQuestion { ask, who: user | asset-owner | admin | t2 }`;
    - `entities`: up to 8 of `{ value, kind: account | host | ip | domain | app | file | other,
      state: compromised | targeted-only | attacker-controlled | clean | unknown }`.
      `attacker-controlled` marks the actor's own infrastructure, and it never counts as
      compromise.
  - One conditionally required field: `benignBasis` (`rule-misfire | authorised-activity |
    nothing-found`), which is required at `tpPercent` ≤40.
    - `nothing-found` means the call rests only on finding nothing malicious, with no positive
      benign evidence.
    - The schema keeps it optional, because TypeBox cannot express the condition. The submit tool
      checks it beside the sum-to-100 rule (`submit-investigation.ts:38`) and throws, so a missing
      basis costs one correctable resubmission.
    - The threshold comes from `BANDS` (D13). The field's description states the rule, so the
      rule is inside `submissionHash` (`provenance.ts:138-140` hashes the schema, descriptions
      included).
    - The rejection is not a query, so no harm-check member sees it. D14 reports submit
      rejections per run, and the D16 gate covers the case.

  The caps are the ones D5 settled. There is no separate "decisive" field: Why is the leading
  side's reason, which D9 rewords to be the strongest evidence for that side.

  *Rationale:* a "false positive" closure often hides "could not attribute", and analysts most
  often miss a planted attack when the agent's benign justification is generic. `nothing-found`
  makes that case visible instead of filing it as a false positive. `wouldFlip` replaces the
  free-text `falsifier` with the reverse hypothesis in its cheapest form.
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
    | ≤40 with `nothing-found` | Likely benign — nothing malicious found | NF |
    | ≤40 without a basis (runs from before Phase 2) | False positive | FP |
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
  - The model cites inline in `tpReason`, `fpReason`, `keyEvidence` and `researchDone` only, and
    by id in `wouldFlip[].cite`. The Case tab shows these as Why/Against, Found, Did and Would
    flip, so the reason an analyst is most likely to challenge links to its queries too. Unknown
    ids are dropped and counted, never rejected.
  - The token pattern lives in `@soc/contracts` from Phase 1, and the console reads it there.
  - The console learns a call's id from the `query_step` event (D4), never by parsing the result
    text.
  - Each result (`InvestigationResult`) records `citations: { resolved, unresolved,
    unresolvedIds }` and a `citedQueries` block. The summary text keeps every token as the model
    wrote it. A reader tells the two kinds of link apart by `unresolvedIds`:
    - a token listed there is not a link;
    - a token not listed there is resolved, even when its query is beyond the 8 kept ("not
      kept").

    An unresolved `cite` is listed the same way. That block holds cited calls only, and no results:
    - up to 8 query entries `{ id, source, purpose, kql, outcome }`, with `kql` ≤2,000
      characters and `outcome` the step's `classifyQueryOutcome` class (D17 reads it on an
      untraced run);
    - up to 8 web entries, each `{ id, query }` or `{ id, url }`.

  ADR 018 amends ADR 008 §1 and §6, and AGENTS.md §10.
- **D12 — The comment is the Case tab, capped.** It keeps the Case order, and it carries no
  percentage and no impact (D6).
  - **The call line** reads `Agent's assessment: <D9 label, lower case>`, for example "Agent's
    assessment: false positive" or "Agent's assessment: likely benign — nothing malicious found".
  - **Would flip** renders each item as `<expect> (not seen)` or `<expect> (not checked)`, joined
    with "; ".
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
  - On the Compromised line, each value is shortened in the middle to 48 characters, and values
    that do not fit end the line with "+k more". An entity value may be 128 characters with no
    word boundary, so the sentence-or-word rule alone would leave only `Compromised: …`.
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
    - open-question presence on inconclusive scenarios;
    - the `benignBasis` split of ≤40 calls, by whether the scenario is malicious or benign;
    - `wouldFlip` items per run, the share `not-checked`, and `not-seen` items without a resolved
      `cite`;
    - the share of runs whose leading reason (Why) resolves no citation, per item from
      `unresolvedIds` (D11);
    - submit rejections per run, counted from `submit_investigation` tool errors in the trace
      where there is one.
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
    - Gate: the provider accepts the schema, `purpose` is present, citations meet A1, and every
      ≤40 run completes with a `benignBasis`.
  - **Discards and hashes:** pilot runs are discarded. The condition is fixed after the pilot. A
    missed gate gets one revision and a re-pilot, and a second miss escalates.
  - **Merging:** if the harm check fails, Phases 2–4 do not merge, and Phase 1 stands.
- **D17 — What was checked: Looked at, outcome words, absence lines, and `uncited`.** The console derives all
  three from query text, outcome classes and citations, never from result rows (AGENTS.md §10).
  - **Looked at, line 1:** the distinct `<window>` values of the query steps that did not fail,
    formatted by the shared window rules in §4.3 and deduplicated after formatting. Widest first,
    because the widest window says how far the agent looked:
    1. `any time`;
    2. `from …` and `until …`;
    3. bounded windows and `last Nd`, by span, longest first, with ties in first-seen order;
    4. `time filter`;
    5. `unparsed`.
    - A failed step's window was not looked at, so it is left out; line 2 counts it.
    - A step the digest cannot read contributes `unparsed` once.
    - The line is cut with "+k more".
    - With a trace, every query step counts. Without one, only `citedQueries` counts, and the line
      starts `cited only: `.
    - With neither, line 1 is omitted.
  - **Looked at, line 2:** `N checks · E empty · F failed · T truncated`.
    - `F failed` always shows; `E` and `T` show only when non-zero. Even with three-digit counts
      the line is at most 51 columns.
    - With a trace, the counts come from the trace's steps, classified by the console's data
      layer with the fixed classifier (D4). Without a trace, they come from the artifact's
      `queryOutcomes`.
    - Without either, line 2 is omitted. Empty is `zero_rows` (shown as `empty`, as in D4), and
      failed is `isFailure`.
    - The trace comes first because every artifact written before Phase 1 recorded its counts
      with the old classifier. The srv-dc01 artifact records `{ok: 8, wildcard_argument: 2}`,
      where its trace classifies to one `empty`. Those artifacts keep their recorded counts.
      PRD-13's guarantee that the artifact and `scripts/query-outcomes.ts` count a run the same
      way (`query-outcomes.ts:6-13`) holds for runs written after the fix. ADR 018 records this.
  - **Looked at, line 3:** only with a trace, and only when some entity on the Entities line is
    named by no query. It reads `not queried: <values>`. Each value is shortened in the middle to
    32 columns, so at least one value always fits, and the line is cut at a value with "+k more".
    - Every entity counts except those of kind `app`, `cloud-application` or `other`. Their
      values are product names, never query literals: the captured run's alert entity "Amazon Web
      Services" would otherwise read as not queried on every AWS run.
    - Older runs take Sentinel's entity types from the transcript. The arm-b traces carry
      `account`, `ip`, `cloud-application`, `host`, `file`, `url`, `mailbox`, `mail-message` and
      `filehash`, so the rule is an exclusion and not a list of kinds to keep.
    - A query names an entity when one of the query's string literals (double- or single-quoted,
      anywhere in the raw text, whether or not the digest can read the query) is at least 4
      characters long, and either contains the value or is contained in it, case-insensitively.
      For example, `"bob.jones"` names `bob.jones@corp.com`.
    - Literals come from query text only, never from results.
  - **Outcome words:** wherever an id shows, a step classed `zero_rows` is followed by `empty`,
    and one classed `truncated` by `truncated` (D3). In Would flip the word leads: `empty q4 ▸`.
    This keeps "the query returned nothing" apart from "the query returned data, and the
    observation was not in it" (`not seen`). The two are the typed absence the research asks for.
  - **Absence line:** on a Found or Did row, the ids of empty or truncated steps leave the link
    column for one dim last line that adds the window, for example `q4 empty · 22:45–01:00`,
    with ▸ right-aligned in the link column.
    - It is cut with "+k more" when several such steps are cited.
    - It counts inside the row's clamp, so the first Found item's text drops to 1 line when it
      has one.
    - The class comes from the trace or from `citedQueries[].outcome`, and the window from the
      digest of the step's KQL.
    - A failed step never carries an id (D11), so it cannot be cited. Failures show only in line
      2's count. The research note asked for failed cited steps to be flagged; this is the closest
      the design allows.
  - **`uncited`:** only on a run that records `citations`, so that runs from before Phase 2 are
    not flagged wholesale. A token resolves when it is not in `citations.unresolvedIds` (D11).
    `uncited` marks:
    - a Why, Against, Malicious, Benign or Found row that resolves no citation;
    - a `not-seen` Would flip item whose `cite` does not resolve.

    Did rows are not marked, because some research steps are legitimately not queries.

  *Rationale:* the research's most consistent finding is that an empty or failed query gets read
  as "nothing happened". Scope beyond the alerted entity is a top T2 complaint, and a generic,
  unsupported justification is what misled analysts in the triage trial. Phase 1 builds all
  three: Looked at works on today's traced runs, and the other two wait for Phase 2's citations.

### 4.2 Assumptions (load-bearing)

- **A1** — The model cites real steps once a result starts with its id. The contract pilot and the
  harm check require two things: at least 50% of `keyEvidence` items carry a resolved citation, and
  at least 75% of those are table matches.
- **A2** — A required `purpose`, a conditionally required `benignBasis` and three optional fields
  do not raise turns, tokens or validation failures materially.
  - Through `tool_argument`, the harm check gates a missing `purpose`.
  - D14 reports turns, tokens and submit rejections per arm. They are not gated.
- **A3** — With the D12 caps, the comment fits 1,000 characters in two cases: for every corpus
  summary, including the 58% case in `.data/research/prd14-phase0/`, and at schema maximum.
- **A4** — The D3 first screen fits in the 26 body rows at 120×32 with every field at its D5 cap
  and every clamp full. AC3 measures this in Phase 1.
- **A5** — Each scenario's compromised entities can be read off its `summary`.
- **A6** — The trace already records each successful call's `details` and every call's arguments
  and result text (*checked 2026-12-20*: 13 `tool_execution_end` events on the bob.jones trace).
  A failed call carries `details: {}`, which is why D4 adds a harness `query_step` event, and why
  the console classifies older traces itself.
- **A7** — The D4 digest gives distinct, non-blank "asked" lines on older traces, and a window on
  almost every run. *Checked 2026-12-21*:
  - On the captured bob.jones trace: 11 query steps, 11 distinct digests.
  - Over all 356 stored traces (3,066 successful query steps in 284 runs), with a Python model of
    the §4.3 rules:
    - As first written (no `let`, only `TimeGenerated`/`Timestamp`): 14% of steps unparsed, and
      52 runs (18%) with no window at all. In the avsvmcloud run every query opens
      `let t=datetime(…);`, so its Looked at would have read only `unparsed`.
    - With the scalar-`let` and any-datetime-column rules: 1% unparsed (mostly `union`), and 4 runs
      without a window.
- **A8** — The model picks `nothing-found` when it has no positive benign evidence, rather than
  defaulting to `authorised-activity` or `rule-misfire`. This is not gated. D14 reports the split
  by scenario truth, and Phase 4 records it in §6. If the split shows no use of `nothing-found`,
  that goes to roadmap §5 as input; it does not block the merge.

### 4.3 Design details

**Case tab.** The usable width at 120×32 is 68 columns.

On a Phase-3 run of the srv-dc01 ransomware alert (agent wording illustrative). Looked at, the
outcomes and the not-queried entities come from the real trace. The rows down to the first Found
item are the first screen, 24 rows here. Would flip is selected.

```text
ALERT       Ransomware behavior: vssadmin delete shadows
            rule severity HIGH · 2026-12-11 23:01Z · Impact T1486
ASSET       srv-dc01
ENTITIES    srv-dc01 targeted · jliu unknown
            188.21.237.101 unknown
LOOKED AT   any time, Dec 11–12, 22:45–01:00
            10 checks · 1 empty · 2 failed
            not queried: jliu, 188.21.237.101

AGENT SAYS  Likely benign — nothing malicious found

WHY         Falcon blocked and killed the vssadmin process before it
            ran, and srv-dc01 stayed online and uncontained
            afterwards.                                      q3 q5 ▸
AGAINST     jliu ran vssadmin delete shadows /all /quiet on a domain
            controller, a standard ransomware step.             q3 ▸
WOULD FLIP  · shadow or backup deletes elsewhere         not checked
            · jliu sign-in from 188.21.237.101           not checked
            · srv-dc01 logon or process events            empty q4 ▸
STILL OPEN  asset-owner: Was a shadow-copy cleanup scheduled on
            srv-dc01 that night?

FOUND       · CrowdStrikeDetections: jliu ran vssadmin delete
              shadows /all /quiet at 23:01Z; Blocked and…       q3 ▸
            · CrowdStrikeHosts: srv-dc01 status normal, not
              contained, last seen 23:48Z                       q5 ▸
            · SecurityEvent: no srv-dc01 events around the alert
              q4 empty · 22:45–01:00                               ▸

DID         · checked Falcon alerts and detections for srv-dc01 in
              the alert window                               q1 q3 ▸
            · looked for Windows events on srv-dc01 around the alert
              q4 empty · 22:45–01:00                               ▸

▸ WHAT HAPPENED
▸ WHY THE ALERT FIRED
```

The real run called this 15% "false positive". Its reasons leaned on CrowdStrike's own
`false_positive` status, which D7 counts as context, and on the SecurityEvent check, which the
current classifier calls `ok` (D4's fix makes it `empty`). The frame shows what a T2 would
challenge:
- the two flip conditions nobody checked;
- the two entities no query named;
- the two failed checks.

Rendered mockups of this and ten other frames are kept locally in
`.data/research/prd15-mockups-2026-12-21/`. They cover:
- one alert of each call type;
- today's run with its Phase 1 fallbacks;
- the live state;
- the maximum-length fixture;
- both ⏎ details;
- both Investigation variants.

On today's captured run, the same tab shows:
- Why and Against from `fpReason` and `tpReason`;
- the alert's own entities, without state;
- Looked at from the trace: the windows of its 11 query steps, the classifier's counts, and any
  alert entity no query names;
- Found and Did from `keyEvidence` and `researchDone`, without links, absence lines or `uncited`;
- no Would flip and no Still open.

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
| Parse | Strip comments, then split the query into `;`-separated statements and the last statement on top-level `\|`. Leading statements may only be scalar `let`s: `let x = datetime(…)`, `let x = ago(…)`, or a quoted string or number. Their names are substituted where they are used, including `x ± <timespan>`. The first stage must then be a bare table name. A tabular `let`, `dynamic(…)`, `union`, `search` or anything else makes the query unparseable: the raw text, truncated. |
| Time predicates | The window comes from the first column, in query order, that a `where` stage compares with a datetime. Predicates on any other datetime column stay filters (`<column> filter`). The column's predicates: `between (<dt> .. <dt>)` and `>`/`>=`/`<`/`<=` against `<dt>`, where `<dt>` is `datetime(x)` or a substituted `let` with an optional `± <timespan>`; and `> ago(d)`. The column need not be `TimeGenerated` or `Timestamp`: lab tables use `CreatedDateTime` and others. They are taken out of the filters and rendered as `<window>`. |
| `<window>` | One formatter, shared with Looked at (D17). The rules apply in order: (1) An end of `23:59:59` counts as the next midnight. (2) Whole days: `Mon D`, `Mon D–D`, or `Mon D–Mon D` across months. (3) A span under 24 hours that starts on the alert's UTC day: `HH:MM–HH:MM`. An end at midnight reads `24:00`, and an end past midnight reads as its clock time (`22:45–01:00`). (4) A span under 24 hours on another day: `Mon D HH:MM–HH:MM`. (5) A span of 24 hours or more that is not whole days: the days it touches (`Jul 16–18`); ⏎ shows the exact KQL. (6) `ago(7d)`: `last 7d`. (7) One bound only: `from Mon D HH:MM` or `until Mon D HH:MM`. (8) A time predicate of another form: `time filter`. (9) No time predicate: `any time`. The alert's day is that of `alert.startTimeUtc`, else `alert.timeGenerated`. With no alert time, rule 3 does not apply, and every window carries its date. |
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
- Looked at, absence lines and `uncited` stay in the window. The full form adds a Looked at
  line; the brief form does not, because its 1,000 characters go to the call and its reasons.
  → built in Phase 3, with the comment's other new fields (2026-12-21, §12 A3).
- `defangSummary` covers every published field.
- The forbidden-word test gains "Not malicious".

**`evaluate` and the harm check.**

- `report.ts` prints the D14 columns.
- `condition.ts` learns the new fields.
- `harm-check.ts` is unchanged.

### 4.4 Platform facts

- **F1** — Graph caps an incident comment at 1,000 characters. *Verified* on the live tenant
  (ADR 013 §8).
- **F2** — Defender keeps the comment's paragraphs and item lines. ~~*Unverified* for this layout,
  although it uses only structures already published.~~ *Verified* for paragraphs 2026-12-21 by
  AC17: seven blank-line paragraphs read back through Graph unchanged. Item lines stay unverified,
  and the brief form still does not use them (D12). AC17 depends on it.
- **F3** — Pi validates required parameters and optional nested TypeBox parameters, and returns a
  violation as a correctable tool error. ~~*Unverified* for nested objects.~~ *Verified*
  2026-12-21 by AC10: a nested `openQuestion.who` and `wouldFlip[0].status` outside their enums
  came back as correctable errors. AC10 depends on it.
- **F4** — The model-of-record provider accepts the extended tool schemas. ~~*Unverified*.~~
  *Verified* on Claude Haiku 5.5 2026-12-21 by AC12's pilots; still *unverified* on `gpt-5.6-luna`
  (ADR 018 §7). AC12 depends on it.
- **F5** — OpenTUI's test renderer captures what the terminal draws. *Verified* 2026-12-20 by the
  §1 capture and the existing render tests.

## 5. Phasing

**Phase 1 — The analyst window.** No hash moves. This phase:

- builds the three tabs and the D2 key model, and renames pane [3];
- builds the full D3 Case layout, with its fallbacks, and the run list's short label;
- builds D17: Looked at, outcome words, absence lines and `uncited`;
- fixes `classifyQueryOutcome`'s empty-cell rule and adds the shared window formatter and the
  scalar-`let` digest rules (D4, §4.3);
- widens the console's own run reader (`apps/console/src/data/runs.ts:17-54`) to the result's
  `queryOutcomes`, `citations` and `citedQueries` and the summary's D8 fields, all optional. Zod
  drops unknown keys today, so the Phase 1 fixtures would otherwise render nothing new. This
  touches only the console, so no hash moves;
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
  - one hand-written maximum-length run that carries every Phase 2 field: 8 entities × 128
    characters, a 500-character first evidence item, 600-character reasons, 3 `wouldFlip` items
    at 36 characters, every other field at its cap, and 9 cited queries. One of them is
    `zero_rows`, and the first evidence item cites it.

*Exit:* AC1–AC8 and AC19–AC22 green, and `bun run check` green. `promptHash` and `submissionHash` are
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
- extends the comment with the new fields, and adds the full form's Looked at line (§12 A3).

*Exit:* AC13–AC16 green and `bun run check` green.

**Phase 4 — Measure, publish, record.** This phase runs:

- the D15 harm check;
- one comment published to a fresh Defender test-tenant incident;
- ADR 018, as Accepted.

*Exit:* AC17–AC18 green and §6 filled in. The branch is then ready to merge.

## 6. Success criteria / Metrics

Baselines come from the framing audit and the reviewers' tallies (2026-12-20). Phase 4 filled in
arm B on 2026-12-21: 14 scenario alerts × 3 draws per arm, both arms on Claude Haiku 5.5 at medium
thinking (ADR 018 §7), arm A on `main` at abfb29b, the same corpus and time anchor. Computed by
`bun scripts/harm-check.ts`, `bun scripts/evaluate-runs.ts` and `bun scripts/prd15-pilot-gate.ts`
over `.data/research/prd15-harm-2026-12-21/` (local).

| Measure | Baseline | Expectation | Arm A → arm B |
|---|---|---|---|
| Harm-check members worse after Holm (Brier, query classes) | — | 0 | **0** of 8; Brier 0.122 → 0.085, band accuracy 8/14 → 9/14 |
| Investigation query steps with an agent-written purpose | 0 | ≥95% | 355/355 |
| Empty aggregates shown as a hit (bench-prd13/arm-b) | 68 of 101 empty results, under the fixed classifier (32 of 65 under today's) | 0 on new traces | 0 — every new step carries the harness's class (AC6, AC22) |
| `keyEvidence` items with a resolved citation; table matches | n/a | ≥50%; ≥75% | 161/161; 157/161 (98%) |
| `researchDone` items with a resolved citation | n/a | reported | 0/262 → 202/260 |
| Low-TP `tpReason` arguing against TP | 239 of 248 | reported; expected far lower | not re-measured |
| `keyEvidence` citing documentation | 65 runs | reported; expected near 0 | 0/161 items cite only a web page; 0 use documentation wording (A: 4/165) |
| Wrong compromise on the two false-positive scenarios | n/a | expected 0 | 0 — neither bob.jones nor jane.smith was marked compromised |
| Turns, tokens, validation failures | arm A | reported | turns 7.1 → 12.1 per investigation; cost $0.31 → $0.68; submit rejections 1.3 → 6.0 per run; failed draws 0 → 2; `tool_argument` 0 → 3 (a `purpose` over 58) |
| ≤40 calls by `benignBasis`, split by scenario truth | n/a | reported (A8) | malicious: `nothing-found` 3; benign: `nothing-found` 2 |
| `wouldFlip` items `not-checked`; `not-seen` without a resolved cite | n/a | reported; expected near 0 for the second | 16/28 `not-checked`; **8/12** `not-seen` without a resolved cite |
| Runs whose Why resolves no citation | n/a | reported; expected low | 0/40 |
| Comments missing a never-dropped part, or cut mid-sentence | 93% of narratives cut | 0 | 0 of 1,215 rendered (AC8) |

**The cost of the contract.** The harm clause holds, but arm B pays for the richer submission in
rejections: 252 rejected submissions against 54, and every arm-B run had at least one (median 4,
max 18). The rejected submissions:
- broke a cap 335 times, in 202 of the 252, against 50 times in arm A. The two new caps account
  for 131 of those (`wouldFlip[].expect` ≤36: 108; `openQuestion.ask` ≤85: 23). Reasons and the narrative hit their
  unchanged caps far more often (`tpReason`/`fpReason` 116, against 3).
- left out required fields, mostly Haiku folding later fields into a string (§8 of ADR 018), about
  four times as often as arm A.
- failed the `benignBasis` check 19 times.

That is where the extra turns and the doubled spend go, and the 2 failed draws stopped without
submitting. The filled-field rate is also low: `wouldFlip` averages 0.7 items a draw, and 0 of the 8
inconclusive draws asked an open question.

## 7. Observability

- `citations.{resolved, unresolved}` on the artifact, as fixed counters.
- The D14 columns in `evaluate`.
- An Investigation tab on an untraced run says so, and names `INVESTIGATOR_TRACE`.

## 8. Legacy removal checklist

- [x] The Agent stream and Activity tabs. `streamBody` and `activityBody` merge into the
      Investigation body, and the Stream-only `F` sticky-scroll toggle goes with them.
- [x] The 30–70 `verdictBand` and its stale docstring.
- [x] The TP/FP likelihood bar in `verdictHead`; `TP n%` in the run list (`ui/panes/lists.ts:154`);
      `TP n / FP m` on the submit row (`view/activity.ts:98`).
- [x] The dead `resultRows` (`ui/panes/lists.ts:184-214`), which also shows TP% and impact.
- [x] The help overlay's IMPACT section (`ui/app.ts:301-311`).
- [x] "For / Against" heading the verdict.
- [x] `renderFindings`' percentage opener, `Impact:` line and "Supporting a true/false positive:"
      lines.
- [x] `renderBrief`'s percentage-and-impact opener, its false closing line and its mid-sentence
      clip.
- [x] The docstrings at `publish.ts:28` and `packages/contracts/src/analyst.ts:12`.
- [x] The `verdictHead` docstring, made true.
- [x] The progress text "Activity and Stream follow this live".
- [x] Pane [3]'s "Case" title.

## 9. Acceptance criteria

- [x] **AC1** — Given the captured bob.jones run with its trace, When the console opens it, Then the
      tab strip shows exactly Case · Investigation · Raw, `[`/`]` cycles through all three, and pane
      [3] is titled "Alert". _(test: e2e, OpenTUI test renderer, fixture captured from
      `.data/bench-prd13/arm-b`)_
      _(evidence: apps/console/test/prd15.test.ts:117 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC1 " · 2026-12-21)_
- [x] **AC2** — Given that run at 120×32, When the Case tab renders, Then the first screen shows
      all of these:
      - the alert facts with `rule severity MED`;
      - the asset and the alert's entities;
      - Looked at: the distinct windows of the 11 query steps, and counts equal to the
        classifier's tally over the trace;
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
      - No row reads `uncited` and no absence line appears, because the run records no
        `citations`.

      _(test: e2e, OpenTUI test renderer)_
      _(evidence: apps/console/test/prd15.test.ts:139 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC2 " · 2026-12-21)_
- [x] **AC3** — Given the hand-written maximum-length run, When the Case tab renders at 120×32, Then
      the D3 first-screen block fits in the 26 body rows with no field cut mid-word, and every
      row, the label gutter included, is within 68 columns:
      - Entities stop at 3 lines ending in "+k more".
      - Looked at stops at 2 lines, `cited only: ` leading line 1 and "+k more" ending it.
      - Why and Against stop at 4 and 2 lines ending in "…".
      - The first Found item takes 2 lines: 1 line of text ending in "…", then its absence line.
      - Would flip shows 3 one-line items with their statuses right-aligned, one of them
        `not seen uncited`, and Still open fits in 2 lines without a clamp.

      The fixture holds:
      - 8 entities × 128 characters (the D5 cap), three of them `attacker-controlled`, each
        shortened in the middle to 36;
      - 600-character reasons and a 500-character first evidence item;
      - `openQuestion.who: asset-owner`;
      - every D5 field at its cap.

      It renders twice:
      - at 20% with `benignBasis: nothing-found`, the longest label;
      - at 50%, where the Malicious and Benign rows stop at 3 lines each.

      A third render adds a hand-written trace to the same run. It has 120 checks, with empty,
      failed and truncated all non-zero, and three 128-character entities that no query names, which line 3 shortens to 32 each.
      Looked at then takes 3 lines, and the block fills the 26 rows exactly.

      _(test: e2e, OpenTUI test renderer)_
      _(evidence: apps/console/test/prd15.test.ts:273 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC3" · 2026-12-21)_
- [x] **AC4** — Given the captured run, When the Investigation tab renders, Then:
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
      _(evidence: apps/console/test/prd15.test.ts:412 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC4" · 2026-12-21)_
- [x] **AC5** — Given a new-format trace (carrying `query_step` events) appended live, When it gains a
      running call, then a completed `count()` returning 0, then a failed query, Then the rows read
      `running` → `empty`, and the failed query shows its error class taken from its `query_step`
      event.
      - With the newest step selected, the selection follows each new step.
      - With an earlier step selected, the selection and scroll stay put.
      - No step carries `●` before the run submits.
      - The Case tab reads `INVESTIGATING · 3 steps` with the latest step, on one line, Looked at
        line 2 counts the one empty and the one failed check, and "Why the alert fired" is expanded.

      _(test: e2e, OpenTUI test renderer)_
      _(evidence: apps/console/test/prd15.test.ts:502 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC5" · 2026-12-21)_
- [x] **AC6** — Given a faux-model investigation over FixtureQL, When the model makes four calls:
      - a `count()` that matches nothing;
      - a query that returns rows;
      - a query the engine rejects;
      - a call that fails argument validation;

      Then the trace carries one `query_step` event per call, with outcomes `zero_rows`, `ok`, the
      engine error's class and `tool_argument`. `promptHash` is unchanged.
      _(test: integration, mocks the model)_
      _(evidence: apps/investigator/test/query-step-trace.test.ts:58 · bun test apps/investigator/test/query-step-trace.test.ts · 2026-12-21)_
- [x] **AC7** — Given runs at 35, 40, 41, 59 and 60%, When the console and `evaluate` classify them,
      Then both give the same band for each. _(test: unit)_
      _(evidence: apps/console/test/view.test.ts:50 · bun test apps/console/test/view.test.ts -t AC7 · 2026-12-21)_
- [x] **AC8** — Given every completed summary in the local corpus, When each is rendered for a
      Defender incident, Then every body:
      - is at most 1,000 characters;
      - keeps, within their caps, every never-dropped part the summary can supply (the Compromised
        line is absent, since these summaries carry no `entities`);
      - ends no part mid-sentence;
      - uses only paragraphs separated by blank lines;
      - is byte-identical when `tpPercent`/`fpPercent` change within the band and when `impact`
        changes, and contains no `% true positive` opener and no `Impact:` line;
      - contains no citation token ~~and no forbidden word~~, and keeps the "status and
        classification are unchanged" disclaimer; → the forbidden-word check applies to the text
        the renderer writes, not to the agent's own words it quotes (2026-12-21, §12 A2);
      - makes no claim about queries.

      The command prints the count and zero failures. _(test: integration, the local run corpus)_
      _(evidence: scripts/comment-corpus.ts · bun scripts/comment-corpus.ts → 1156 rendered, 0 failures · 2026-12-21)_
- [x] **AC9** — Given a faux-model investigation, When it runs two successful queries, one failing
      query and one web fetch, Then:
      - the results the model receives begin `[q1]`, `[q2]` and `[w1]`;
      - the failure has no id;
      - a second investigation restarts at `[q1]`;
      - prefixed results classify exactly as unprefixed ones and as a pre-PRD trace.

      _(test: integration, mocks the model)_
      _(evidence: apps/investigator/test/citations.test.ts:106 · bun test apps/investigator/test/citations.test.ts -t "PRD-15 AC9" · 2026-12-21)_
- [x] **AC10** — Given a faux model that omits `purpose`, submits `openQuestion.who: "ceo"`, submits
      `wouldFlip[0].status: "maybe"`, or submits at 20% or 40% without `benignBasis`, When the call is
      validated (by Pi, or by the submit tool for `benignBasis`), Then the model gets a
      correctable error and its corrected call succeeds. Submissions at 41% and 60% without
      `benignBasis` are accepted. _(test: integration, mocks the model)_
      _(evidence: apps/investigator/test/citations.test.ts:153 · bun test apps/investigator/test/citations.test.ts -t "PRD-15 AC10" · 2026-12-21)_
- [x] **AC11** — Given a faux model citing `[q1]`, `[w1]` (a `web_search`) and `[q9]`, When it
      submits, Then:
      - the run completes without another turn;
      - `citedQueries` holds q1's source, purpose, KQL and `outcome`, and w1's query;
      - `citations` is `{ resolved: 2, unresolved: 1, unresolvedIds: ["q9"] }`;
      - a `wouldFlip` item with `cite: "q7"` (unknown) adds `q7` to `unresolvedIds`.

      With 40 cited calls, `citedQueries` holds at most 8+8 entries, no `kql` exceeds 2,000
      characters, and no result appears anywhere. Changing the marker constant changes
      `promptHash`. _(test: integration, mocks the model)_
      _(evidence: apps/investigator/test/citations.test.ts:232 · bun test apps/investigator/test/citations.test.ts -t "PRD-15 AC11" · 2026-12-21)_
- [x] **AC12** — Given the contract pilot, When it completes, Then the provider rejects no request,
      at least 95% of query steps carry a `purpose`, and citations meet A1.
      _(test: live, model of record; smoke test)_
      _(evidence: third pilot after §12 A4, 4 runs on Haiku 5.5 (§7 of ADR 018): 4/4 completed, 0 model errors, purpose 23/23, cited evidence 16/16, table match 16/16 · bun scripts/prd15-pilot-gate.ts .data/research/prd15-pilot-2026-12-21/pilot3/runs (local) · 2026-12-21)_
- [x] **AC13** — Given a Phase-3 run at 20% carrying every new field, an attacker-controlled entity,
      `benignBasis: authorised-activity` and `citedQueries`, but **no trace**, When the Case tab
      renders, Then:
      - it shows `Benign positive — authorised activity`;
      - it shows entities grouped by state, with the attacker-controlled one not under Compromised;
      - it shows Would flip as its items with `not seen qN ▸` or `not checked`, and the open
        question with who can answer it;
      - a Found row citing a `zero_rows` step carries `qN empty · <window>`, read from
        `citedQueries[].outcome` and the digest of its KQL;
      - an Against with no resolved citation reads `uncited`;
      - Looked at line 1 starts `cited only: `, and there is no "not queried" line 3;
      - ⏎ on Why, or on a Found or Did row, opens a detail with the full text and each cited query's
        purpose and KQL;
      - a link to a 9th cited query reads "not kept";
      - `g` does nothing.

      With a trace, `g` on a citing row switches to Investigation with the first cited step selected
      and marked ●.
      _(test: e2e, OpenTUI test renderer)_
      _(evidence: apps/console/test/prd15.test.ts:934 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC13" · 2026-12-21)_
- [x] **AC14** — Given `gen-1…gen-5` and the existing console fixtures, When the console and
      `evaluate` read them, Then they parse, score as before, and render only the sections they can.
      _(test: unit)_
      _(evidence: scripts/evaluate/contract.test.ts:104 · bun test scripts/evaluate/contract.test.ts -t "PRD-15 AC14" · 2026-12-21)_
- [x] **AC15** — Given the stored runs and scenarios with `compromisedEntities`, When
      `bun run evaluate` runs, Then:
      - it prints citation resolution, table match, wrong and missed compromise, open-question
        presence, the `benignBasis` split by scenario truth, the `wouldFlip` counts and the
        uncited-Why share;
      - a bob.jones run marking mirage `compromised` and 203.0.113.77 `attacker-controlled` shows
        no wrong compromise;
      - every verdict and impact score is identical to the pre-PRD output.

      _(test: integration)_
      _(evidence: scripts/evaluate-runs.test.ts:732 · bun test scripts/evaluate-runs.test.ts -t "PRD-15 AC15", and evaluate-runs on 20 stored run sets before and after differs only by added contract lines · 2026-12-21)_
- [x] **AC16** — Given a summary with every field at maximum, URLs in each new published field, and
      compromised and attacker-controlled entities, When it is rendered for a Defender incident,
      Then:
      - it is at most 1,000 characters;
      - the never-dropped parts are within their caps;
      - drops follow D12;
      - each capped part is a prefix ending at a sentence boundary or "…";
      - every URL is defanged;
      - no attacker-controlled entity is on the Compromised line;
      - with no `compromised` entity, there is no Compromised line;
      - with three compromised 128-character values, the Compromised line shows the first value
        shortened in the middle to 48 characters, then "+2 more", within 120 characters;
      - the call line reads `Agent's assessment: benign positive — authorised activity`, and
        with `benignBasis: nothing-found`, `Agent's assessment: likely benign — nothing malicious
        found`;
      - Would flip, when kept, reads `<expect> (not seen)` or `<expect> (not checked)` per item;
      - the body is byte-identical when `tpPercent`/`fpPercent` change within the band and when
        `impact` changes.

      _(test: unit)_
      _(evidence: apps/investigator/test/publish.test.ts:523 · bun test apps/investigator/test/publish.test.ts -t "PRD-15 AC16" · 2026-12-21)_
- [x] **AC17** — Given a Phase-3 summary from a live run and a Defender test-tenant incident with no
      prior marker, When the comment is published and read back through Graph, Then:
      - the outcome is `published`;
      - the text is at most 1,000 characters;
      - paragraphs survive;
      - no citation token or forbidden word appears.

      _(test: live, the Defender test tenant)_
      _(evidence: live Haiku 5.5 run on a fresh test-tenant incident with no prior comment; published, read back at 979 characters, 7 paragraphs intact, no citation token, no forbidden word · .data/research/prd15-ac17-2026-12-21/readback.txt (local) · 2026-12-21)_
- [x] **AC18** — Given the D15 harm check, When arm B is compared with arm A, Then no member is
      worse after Holm. §6 records the rest. _(test: live, model of record)_
      _(evidence: harm clause holds, 0 of 8 members significant after Holm; Brier 0.122 → 0.085, both arms on Haiku 5.5 (ADR 018 §7) · bun scripts/harm-check.ts .data/research/prd15-harm-2026-12-21/arm-a .data/research/prd15-harm-2026-12-21/arm-b (local) · 2026-12-21)_
- [x] **AC19** — Given the hand-written maximum-length run with 9 cited queries and no trace, When
      the Case tab is focused and ⏎ is pressed on the first Found item, Then the detail shows the
      item's full 500 characters, then the cited query's purpose and KQL from `citedQueries`, and
      esc returns. A link to the 9th cited query reads "not kept". With pane [1] focused instead,
      ⏎ and `g` do not act on the Case tab. _(test: e2e, OpenTUI test renderer)_
      _(evidence: apps/console/test/prd15.test.ts:642 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC19" · 2026-12-21)_
- [x] **AC20** — Given the digest function and a case list, When each query is digested, Then each
      line matches its expected text exactly. The case list covers:
      - a within-day window;
      - a whole day with an exclusive `00:00` end;
      - a window ending `23:59:59` mid-span, which reads as the next midnight;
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
      - `let t=datetime(…);` with `between (t-2h .. t+2h)`, and a string `let` used in a filter;
      - a `CreatedDateTime` column compared with datetimes;
      - a within-day window on the alert's day (no date) and on another day (with the date);
      - a window ending past midnight (`22:45–01:00`), and a 48-hour span (`Jul 16–18`);
      - a 24-hour span not on midnight (`t-12h .. t+12h`), which renders as the days it touches;
      - the whole alert day as `00:00–24:00` and as `00:00–23:59:59`, both rendering `Mon D`;
      - a run with no alert time, where every window carries its date;
      - a query comparing `TimeGenerated` and `LastSeen` with datetimes, where the window comes
        from `TimeGenerated` and `LastSeen` stays a filter;
      - a tabular `let`, `dynamic(…)`, `union`, and non-KQL text, each falling back to raw text.

      The 11 query steps of the captured run are in the list too. _(test: unit)_
      _(evidence: apps/console/test/digest.test.ts:18 · bun test apps/console/test/digest.test.ts · 2026-12-21)_
- [x] **AC22** — Given the classifier, When it classifies a successful `summarize` without `by`
      whose one row is `[0, [], [], null]`, Then the class is `zero_rows`. A row `[0, ["a"]]` stays
      `ok`, and a `summarize … by` with one zero row stays `ok`. Re-classifying the stored corpus
      moves only `ok` to `zero_rows`, and the command prints the count. _(test: unit, plus the
      corpus command)_
      _(evidence: packages/contracts/test/query-outcomes.test.ts:16 · bun test packages/contracts/test/query-outcomes.test.ts; bun scripts/query-outcomes.ts --reclassify .data/bench-prd13/arm-b · 2026-12-21)_
- [x] **AC21** — Given a trace whose alert entities include:
      - one value no query literal names;
      - one named only in a different case;
      - `bob.jones@corp.com`, named by the literal `"bob.jones"`;
      - one named only inside a `union` query;

      When the Case tab renders, Then:
      - Looked at line 3 reads `not queried: ` with the first value only;
      - a window whose only query failed is absent from line 1, and line 2 counts the failure;
      - a `union` query contributes `unparsed` to line 1;
      - a `cloud-application` alert entity ("Amazon Web Services") is never listed as not
        queried, and a `mailbox` entity is;
      - an id whose step is `zero_rows` reads `q11 empty` in a Why or Against link column,
        `q11 empty · <window>` on a Found or Did absence line, and `empty q11` in Would flip;
      - ⏎ on Looked at lists every step's window and source and every unqueried entity;
      - the same run without its trace, but with `queryOutcomes`, shows only line 2;
      - a run with none of these sources omits Looked at.

      _(test: e2e, OpenTUI test renderer)_
      _(evidence: apps/console/test/prd15.test.ts:680 · bun test apps/console/test/prd15.test.ts -t "PRD-15 AC21" · 2026-12-21)_

## 10. Open questions

1. **Does Phase 3 wait for the T1/T2 analyst study?** *Recommendation:* no. Phase 1 gives the study
   the window, and its layout can change after the study without moving a hash, because the caps
   are settled in Phase 1. This needs your word at build approval.
   *Resolved 2026-12-21:* no — the maintainer ordered the build end to end.
2. **Credits.** The pilot takes 4 investigations. The harm check takes up to 84:
   - arm B: 42;
   - arm A: 42, none if arm A can reuse existing runs.

   All on `gpt-5.6-luna`. Without credits, AC12 and AC18 are carried and Phases 2–4 wait, while
   Phase 1 still ships.
   *Resolved 2026-12-21:* OpenAI credits were exhausted; the pilot and both harm-check arms ran on
   Claude Haiku 5.5, like for like (ADR 018 §7).
3. **Defender test-tenant access for AC17.** Credentials and a fresh incident are needed at Phase
   4. Without them, AC17 is carried.
   *Resolved 2026-12-21:* the test tenant's credentials were in place; AC17 ran on an incident
   with no prior comment.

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
- [`research-soc-operating-model.md`](./research-soc-operating-model.md) (2026-12-21): T1→T2
  handover, how triage calls go wrong, and the future reviewer agent. Its full reports are local
  in `.data/research/soc-operating-model-2026-12-21/`.
- External sources from framing:
  - Dropzone docs;
  - Microsoft Security Copilot Triage Agent;
  - Google SecOps triage agent;
  - Prophet, "How to evaluate AI SOC analysts";
  - CrowdStrike on calibration;
  - arXiv 2503.02065;
  - arXiv 2511.13860.

## 12. Amendments

- **A1 — 2026-12-21 — the rule under the tab strip takes the call's colour.** Asked for at build
  approval: "the line, the green line at the top that does between the case and the thing, maybe
  be red or green or yellow based on true or false positive."
  - The rule under pane [4]'s tab strip is drawn in the call's colour on every tab: True positive
    red, False positive and Benign positive green, Undetermined amber.
  - Likely benign — nothing malicious found keeps the neutral colour, as its label does (D3).
  - A live run, or a run without a submission, keeps today's rule colour.
  - The label still carries the meaning, so colour never stands alone (PRD-3 §9.8).
  - This adds to D3. It falsifies no existing promise.
- **A2 — 2026-12-21 — AC8's forbidden-word check reads only the renderer's own text.** Asked for
  after Phase 1 found two stored summaries in which the agent itself wrote "determination" ("…has
  no threat name, determination, or remediation result"): "yes, only check renderer text".
  - The words the renderer writes — the call line, the labels, the closing line — must contain no
    forbidden word. Agent text quoted in the comment is not rewritten.
  - The fence this protects is PRD-10 §3: the comment never states a Defender classification,
    status or determination. Quoting the agent's sentence does neither.
  - Falsifies AC8's "no forbidden word" bullet, struck through in place.
- **A3 — 2026-12-21 — the full comment form's Looked at line moves to Phase 3.** Asked for at the
  same time: "do Looked at in Phase 3". The comment code receives only the summary in Phase 1;
  Phase 3 extends it with the new fields and this line together. §4.3 "Comment" and Phase 3's list
  say so.
- **A4 — 2026-12-21 — a second revision and a third contract pilot.** The pilot missed its gate
  twice on one criterion: evidence naming the table its cited query reads (≥75%; 62%, then 35%
  after the first revision made citations resolve 17/17). D16 escalates a second miss; asked, the
  maintainer chose "Revise prompt, re-pilot". The revision asks for evidence written
  `<Table>: <fact> [qN]` and keeps web pages out of evidence (D7), in the field description and the
  instructions. Adds one revision and one pilot to D16; falsifies nothing else.
  *Result:* the third pilot passed, 16/16. Measuring it found the gate itself undercounting: it
  passed `citedQueries[].source`, the leading table, which a `union` has none of, where it meant
  the KQL, and `tablesRead` read no table from a parenthesised `union (T | …), (…)` leg. Both are
  fixed; re-measured, the second pilot reads 47%, not 35%, so the revision, not the fix, cleared
  the gate.
- **A5 — 2026-12-21 — reasoning wraps to three lines a turn.** From the live test: on a narrow
  pane the one dim reasoning line per turn (D4) ran out at the pane edge after a few words. It now
  wraps inside the pane, hanging under the first word, and is cut with `…` after three lines.
  Wrapping it in full would bury the steps — across the live-test runs the median thought is 450
  characters and the longest 2,855 — and the Raw tab keeps every word.
- **A6 — 2026-12-21 — entities carry a role, not a verdict.** From the live test: "Can we really say
  this as a level 1 agent?" Asked, the maintainer chose roles. A triage of a dozen queries does not
  establish compromise, and the label outran the call it sat under: "COMPROMISED" in red on a run
  at 60%, and a Compromised line in the Defender comment, where nobody sees the percentage. D8's
  `entities[].state` becomes `entities[].role`: `affected` (the activity happened on or as it),
  `source` (it came from there), `involved`, `unknown` (`@soc/contracts` `ENTITY_ROLES`). The Case
  tab sets the role in label colour, never red (D3); the brief comment's Compromised line becomes
  an Affected line under the same caps (D12); D14's wrong-and-missed compromise becomes victims not
  named `affected` — a role claims no compromise, so there is nothing to be wrong. Artifacts
  written before A6 read through `entityRole`: `compromised` and `targeted-only` as `affected`,
  `attacker-controlled` as `source`, `clean` as `involved`. The prompt and submission hashes move,
  so new runs are a new condition; the harm check (AC18) has not been re-run on it.
- **A7 — 2026-12-22 — Looked at is grouped by source.** From the live test: "the looked at looks
  kind of useless". D17's first line listed the distinct time windows with no source beside them
  ("any time, from Dec 19 15:21, 10:00–15:09, …" of what?), and its second line's "2 failed"
  floated free of the table it failed on. Asked, the maintainer chose one line per source. Looked
  at now gives each table the checks read (`T1 + T2` for a union, `search` for a search) one
  line: its checks, the time they covered merged into one span, and its empty, failed and
  truncated counts (`@soc/contracts` `lookedAtBySource`). Most checks come first, at most three
  lines with "not queried" included, then "+k more". A failed check still counts and still leaves
  the span. When a line is too wide, the span goes first, whole, then `truncated`, then `empty`,
  and only then is the name cut; `failed` stays. An untraced run's lines are its cited queries',
  closed by the run's totals "in all". The detail lists every source. The comment's full form
  writes the same lines, each `cited: `. D17's "not queried" line is unchanged.
- **A8 — 2026-12-22 — thin rules between the Case tab's sections.** From the live test: Why,
  Against, Would flip and Still open ran together as one block of text. Each now has a thin rule
  above it, and the blank lines that already separated the alert facts, the call, the reasoning
  and the evidence are rules too, at no cost in rows (the `rule` colour, quieter than any text).
  The three new rules cost a row each, which amends D5's first-screen budget and AC3: the
  maximum-length run's block is 28 rows at 120×32, not 26, so its first Found item sits just below
  the first screen. Typical runs are far shorter than that worst case. Rendering the taller tab
  also showed that leaving a detail view with ⏎/esc did not scroll the selected row back into
  view once the tab outgrew the pane; it now does.
