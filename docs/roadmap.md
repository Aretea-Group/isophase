## Roadmap

**Priorities toward 2.0** (set 2026-12-12). The items imported from the maintainer's idea backlog
on 2026-12-12 are the priority work, each marked *Priority* where it lands. The order below comes
from a code-and-sources review of every open item on 2026-12-12. Four findings drive it:

* **No baseline exists, and the prompt is not what perishes.** `promptHash` is derived from source,
  so a tagged commit can be re-run later into the same cells. What cannot be re-bought is the
  hosted model snapshot and the Pi version, which are both in the key. So buy the baseline once, on
  a prompt worth keeping, from a tag.
* **§4 was a live risk on deployed installs.** The agent holds tenant-wide hunting data, reads
  attacker-influenced text, and `web_fetch` would GET any https URL and follow redirects. That was
  an exfiltration path, and since PRD-10 nobody reviews a run before it publishes. The Training Lab
  has no hostile pages, so it cannot score §4's benefit, and waiting for a baseline bought nothing.
  PRD-12 closed it in 1.0.1 (ADR 015).
* **§5 is mostly not semver-major.** The package exposes only the `isophase` bin, with no importable
  types. The console and the run record parse the summary leniently. `evaluate` reads two fields.
  The Defender comment is capped at 1,000 characters. Only a change to verdict semantics breaks
  anything: Benign True Positive, with relabelled fixtures and rescoring. But every edit to the
  submit schema splits the condition key, additive or not, so the schema should change once.
* **Feedback does not wait for §5; it feeds it.** Graph `alerts_v2` already returns the analyst's
  classification under the existing permission, and it maps 1:1 onto `AnalystClassification`. How
  often analysts close as Benign Positive is the evidence §5's verdict change should be judged on.

**Next, set 2026-12-21** after the PRD-15 live test: **§1 case memory, the case graph and knowledge
of the system** come next, ahead of the remaining items in step 3 and step 5's order below. The
reasons are in §1. Alongside them, **§15** holds the entity-tagging and information-display work
the live test left open.

The order:

1. **Close the live risk (1.0.x patch).** *Done in 1.0.1 (PRD-12, ADR 015); the two parallel items
   at the end are still open.* §4 structural hardening: fetch only URLs this run's
   `web_search` returned, check every redirect hop and block private ranges, escape the envelope,
   extend the untrusted-data framing to alert and telemetry text, defang URLs in the published
   comment, and add a switch that removes the web tools. Needs an ADR amending ADR 005 §3. In
   parallel: §12's Track B walk (it is the path the sweep needs) and a unit test that fires the
   investigation timeout.
2. **Measure (spend, not code).** §7: tag the hardened prompt, then run 14 scenarios × 3 draws on two
   hosted tiers, plus one single-draw 154-alert sweep. Only the 14 are scored, so 154 × 3 adds
   nothing. Then the self-hosted tier (config-only) and the 12-run analyst-context experiment.
   Alongside: §1 run analytics as a file-based reader of what the sweep produces. Start recruiting
   analysts for the §5 study now, because it has the longest lead time.
3. **Quality and tenant evidence (1.x minors).** In this order:
   1. ~~§3 KQL skill: the cheapest quality hypothesis, a hash-only change.~~ *Delivered by PRD-13
      (ADR 016), 2026-12-17.*
   2. ~~§3 schema discovery v0, ADR first.~~ *Delivered by PRD-13 (ADR 016), 2026-12-17, behind a
      flag that stays off by default.*
   3. §1 verdict read-back from Defender, which gives an agreement rate on unscored live runs and the
      Benign Positive rate.
   4. ~~§5's renderer-only layout rework, informed by the study.~~ *Delivered by PRD-15 (ADR 018),
      2026-12-22, in 1.2.0, ahead of the study; the study is still open (§5).*
   5. The §14 ADR and licence check, so the pilot is ready when 2.0 lands.
4. **2.0: one schema change.** §5's timeline, enumerated hypotheses and classification, and §14's
   linked-alerts field if wanted, all in one release with one re-baseline. Evidence references
   shipped additively as a 1.x minor (PRD-15, 1.2.0).
   If the study and the Benign Positive rate do not support a verdict change, the fields can ship as
   a 1.x minor instead and 2.0 has no technical trigger.
5. **After 2.0.**
   1. The §14 link-scoring pilot.
   2. §8's cheap slice: one comment per Defender incident.
   3. §1 reviewable memory, which needs read-back as its input and §4 done, because memory is a
      persistent injection channel.
   4. §9's benchmark tab, once an ADR settles how a ground-truth-blind console shows scores.
   5. §13 last, gated on a recorded investigation that advanced hunting could not settle.

   §11 is independent and can go anywhere. Resumable execution, full §8 grouping and
   discriminating-evidence coverage scoring are not scheduled.

### 1. Durable State — Case Memory, Human Feedback, Resumable Execution

Three capabilities that were deliberately cut, consolidated because they share one obstacle: all
three need state that outlives a single investigation, and none of them is worth that state yet.
PRD-10 §3 fences all three out and sends them here.

**What was removed, and what remains.** PRD-10 Phase 0 deleted the console's analyst-feedback
capture — `apps/console/src/drive/` and the `feedback/` root — because it collected records nothing
ever read. The vocabulary it carried survived: `AnalystClassification` and the 30,000-character
Sentinel comment bound now live in `@soc/contracts` (PRD-10 §4.1 D7), so the four-value taxonomy does
not have to be re-derived from Microsoft's documentation when this is picked up. Removing `drive/`
also returned the console to having no filesystem write primitive at all.

**Case memory and tenant context.** Durable, tenant-specific context improving future
investigations without replaying previous agent conversations: curated tenant knowledge, searchable
previous investigations, human-confirmed outcomes. `scripts/evaluate/condition.ts` is already built
for it — the comparison key is derived from `config`, hashed whole, so a memory field becomes a
scoreable axis with no change there. The prompt-hash provenance in
`apps/investigator/src/provenance.ts` exists partly for the same reason.

**Case graph and knowledge of the system.** *Next, 2026-12-21.* Each investigation today starts
from zero: it does not know that `mirage` was investigated an hour ago, who owns `pocaas-prod-01`,
or what normal looks like for this tenant. Three layers, in build order:

* **Case memory.** Past investigations stay searchable by alert and entity: what was asked, what
  the call was, and what an analyst later confirmed (the read-back below). The input is what PRD-15
  already records: entities with their role (§12 A6), cited queries and the call.
* **Case graph.** Entities linked across cases: the accounts, hosts, addresses and apps that keep
  recurring, the roles they played, and the cases they share. This gives investigations a way into
  §8's correlation without grouping alerts up front. Two alerts touching the same affected host
  within a window are a lead, not a verdict.
* **Knowledge of the system.** Durable facts about the tenant that do not come from one alert:
  asset owners and criticality, service accounts and their expected behaviour, maintenance windows,
  known-benign patterns. These are curated and reviewable, never inferred silently. This is what
  "Still open (asset-owner): …" questions should eventually be answered from.

The constraints below still apply. Memory is a persistent prompt-injection channel, and §4 is now
done (PRD-12). It lifts two `AGENTS.md` §2 non-goals, so it needs an ADR. It must be proven worth
having through the condition key, with and without memory on the same scenarios, before it runs by
default. The first PRD should settle where the graph lives. Files beside `runs/` keep Track A's
no-Docker promise; a database waits for a question files cannot answer (as for run analytics).

**Human feedback.** The analyst's final verdict and corrections, fed into case memory and into
evaluation. This is the input side of the above and has no value without it — which is why PRD-10
removed the half that shipped alone.

**Reviewable, tenant-scoped memory.** *Priority, 2026-12-12.* Capture the analyst's corrections,
final verdict and rationale as memory that a human can review before any investigation uses it,
scoped to the tenant it came from. Prove it is worth having through the condition key above:
the same scenarios, with and without memory, before it runs by default.

**Run analytics.** *Priority, 2026-12-12.* This is separate from memory. Log redacted, alert-linked
conversations and run metadata to a queryable store (PostgreSQL or ClickHouse are the candidates)
to see where the agent repeatedly gets stuck or gets corrected. Analytics come first. Fine-tuning
comes later, if at all, and only on curated, approved examples with a separate evaluation holdout.
Today that material exists only as files: run artifacts in `runs/`, and traces that are opt-in
behind `INVESTIGATOR_TRACE`. Redaction is not optional. ADR 012 took the run corpus out of version
control so that investigation output is never published, and a store must not reopen that.

Analytics need no store to start. Tier 0 aggregates the fixed-size counters every artifact already
carries: status, error name, turns, tool calls, cost, duration, publication. Tier 1 reads traces
with the streaming parser in `apps/console/src/data/trace-index.ts`. Ship both as an `isophase`
subcommand, because `scripts/` is clone-only (ADR 014). A database waits until a question appears
that files cannot answer. A store also sits against `AGENTS.md` §5 and Track A's no-Docker promise.

**Verdict read-back from Defender.** This is the cheapest feedback path, and it needs no capture
UI. Graph `alerts_v2` already returns `classification` and `determination` under the existing
`SecurityAlert.Read.All` (`research-defender-api.md`). The values map 1:1 onto
`AnalystClassification`: `informationalExpectedActivity` is Benign Positive. A subcommand
re-fetches alerts that have a run and writes a sidecar beside `runs/`, never into a run artifact.
The rationale text (`resolvingComment`) lives on the incident. One hazard: turn 0 serialises the
alert's `native` payload, so an alert triaged before the agent ran carries the analyst's verdict
into the prompt. Agreement must count only runs where the classification was `unknown` at
investigation time. **Unverified:** whether incident-level classification propagates to each
alert.

Memory lifts two `AGENTS.md` §2 non-goals (cross-investigation memory and human-feedback retrieval)
and needs its own ADR. Read-back touches the second of them and ADR 013's incident fence, so it
needs a small one. A verdict store is ground truth and needs the same one-way guard as
`fixtures/scenarios/`. Memory is also a persistent prompt-injection channel, so it waits for §4.

**Resumable execution.** PRD-10 §4.1 D3 rejected a durable-execution runtime (Temporal-style
workflows, crash-resumable mid-run state) and the reason should be read before anyone adds one: the
run artifacts already provide crash recovery. *True since PRD-16* (ADR 013 §12), 2026-12-29. Before
it, the early artifact made the loop count a crashed alert as seen and drop it; now the loop starts it
again, up to four times across restarts. What a durable runtime would add is resumption
*within* a run — not restarting an investigation that died at turn 30 — which only becomes worth a
server when a single run is expensive enough that repeating it hurts.

**Before building any of it**, note that `@earendil-works/pi-agent-core` already ships the
distillation machinery: `compact`, `shouldCompact`, `generateSummary`, `DEFAULT_COMPACTION_SETTINGS`
and a `harness/session/` module. `apps/investigator/src/harness.ts` imports none of them. Whoever
picks this up should start there rather than hand-rolling compaction.

### 2. Human Feedback

**Merged into §1.** Kept as a heading because other documents cite `roadmap §N` by number and
renumbering would silently break them.

### 3. Security Schema & Context Optimization

Improve how the agent discovers and consumes large security-data schemas as environments grow.

Potential capabilities:

* Schema caching
* Schema search
* Automatic relevant-schema selection
* Context budgeting

PRD-8 raised the pressure here without triggering it. With two sources active, startup context
lists both the Sentinel workspace tables and the Defender advanced hunting table set. **PRD-8 §7 Q2
is answered: about 4,751 tokens for both table-name blocks** (37 Defender + 833 live workspace
tables), so `AGENTS.md` §15's oversized-startup-schema stop-and-ask did not fire and PRD-8 Phase 2
proceeded.

That figure supersedes the ~274 tokens first recorded in `research-defender-api.md` §9.9, which was
measured against Mock Sentinel's 23 tables where the question asks about a Sentinel *workspace*. The
correction does not change the verdict — 4,751 tokens is under half what one query result may spend,
and the live two-source run showed no ill effect — but it removes the "two small tenants" reasoning
this section previously rested on.

What it exposes instead is a signal-quality problem rather than a budget one: of those 833 workspace
tables, roughly ten held any data, so the agent is invited to query hundreds of empty ones. PRD-13
solved that half behind a flag (below). What `get_security_schema` costs once the agent pulls
column lists is the half this section still exists to solve.

**Schema discovery v0 and the KQL skill: delivered by PRD-13** (ADR 016), 2026-12-17:
* Query guidance is three bundled agentskills.io `SKILL.md` files under
  `apps/investigator/skills/`, force-loaded by the harness as named Pi sections on a source's first
  use. `query-instructions.ts` is gone.
* Tool repairs: a failed query's error gains the table's real columns, closest first; a mistyped
  table name gets the five closest; `source` is offered only when several sources are active.
* Behind `INVESTIGATOR_SCHEMA_COVERAGE`, off by default because it is a developer aid, turn 0 lists
  only the tables holding data and names those the tenant cannot query, for Mock Sentinel, Defender
  and Azure. The cache, the 20-second budget and the opt-in age threshold are in ADR 016 §7–§8.
* Every run records per-class query outcomes. Every coverage text is hashed and both settings are
  in `config`, which settles the hash hazard this section used to describe.
* Of the four states the agent confused, *missing*, *inaccessible* (Defender only; Azure's metadata
  carries no permissions list) and *empty* are told apart. *Stale*, a table with data but none near
  the alert, was rejected: it hides tables that ingest rarely (ADR 016 §5). Candidate correlation
  keys stay out under `AGENTS.md` §10.

Still open:
* **Skill rules held back for evidence.** Join and key cardinality, stable identifiers over display
  names or IP coincidence, case-sensitivity, and `has` against `contains`. Each is added when traces
  show the agent failing on it in at least two scenarios or alerts, or a published source supports
  it (PRD-13 G2). Worked examples must never come from scored scenarios, and any change moves the
  prompt hash.
* **Azure error wording.** The query-outcome classifier was tuned on Defender and lab errors.
  Unrecognised Azure messages fall to `other`; tune it on ordinary live Azure traces.
* **A no-guidance arm.** Running the lab with no skills at all would show what the guidance itself
  buys. It did not change PRD-13's decision, so it was never run.
* **Sample values and distinct-value hints.** Deferred until coverage shows value live, and these are
  attacker-writable text in turn 0. The pilot found no zero-row result caused by a mismatched value,
  so the case for them is weak.
* **Text search over table and column names** (a `match` parameter on `get_security_schema`).
* **Moving the table list ahead of the alert,** so a sweep can reuse a cached prompt. It touches
  PRD-2 §8 and needs its own decision.
* **Basic and Auxiliary plan tables** through Azure's `/search` endpoint. Coverage confirms Analytics
  tables only.

### 4. Safe Web Search Harness

Strengthen the boundary between the investigation agent and untrusted public internet content.

Potential capabilities:

* Prompt-injection protection
* Explicit treatment of web content as untrusted data
* Sanitization or isolation of retrieved content
* Controlled result size and context usage
* Safe handling of malicious or adversarial web content
* Maintain a constrained search interface without exposing arbitrary network access

**Structural half delivered by PRD-12** (ADR 015), 2026-12-12:
* `web_fetch` opens only URLs this investigation's search returned.
* Every redirect hop is checked for https and a public address.
* Web envelopes and the turn-0 alert JSON are escaped.
* Every connector refuses egress-capable KQL.
* The published comment is defanged.

Still open:
* the refusal-rate check PRD-12 A1 requires before the baseline is bought
* a quarantined second model, if adaptive injection is ever observed in practice
* replace PRD-12's text-matching KQL egress check with Microsoft's KQL parser
  (`@kusto/language-service-next`, the JavaScript build of Kusto.Language), resolving function
  symbols instead of spellings. Three review rounds each found a new spelling the text match
  missed, and the parser also removes the false positives on string literals (ADR 015 residuals)
* once the parser is in, check a query's column references against the cached schema before
  sending it (PRD-13 §3). It saves an engine call per made-up column, though the model still sees a
  rejection, so failed calls per investigation do not fall

### 5. Assessment Contract — What the Console Cannot Show

PRD-3's console pass surfaced four gaps that no amount of rendering can close, because the data is
not in the submission. Each needs a change to `InvestigationSummarySchema`
(`apps/investigator/src/contracts/summary.ts`) and therefore its own PRD.

Potential capabilities:

* **Evidence citations.** `keyEvidence` is `string[]`. An analyst reading "one matching event in
  `solarigate_beacon_umbrella_CL`" cannot get from that claim to the query that produced it — the
  KQL is two levels away in the Activity tab with nothing linking them. Carrying the `toolCallId`
  per evidence item would make the link real. This is the capability competing products lead with.
  **Delivered by PRD-15** (ADR 018 §3–§4), 2026-12-22: results lead with `[qN]`/`[wN]`, evidence
  cites them, and the artifact keeps up to eight cited queries' text, so untraced runs link too.
* **An incident timeline.** Every ground-truth scenario is a sequence — `session.start →
  privilege.grant → api_token.create → mfa.factor.deactivate`, four minutes — and `whatHappened` is
  prose that happens to contain the times. Reconstructing a timeline is a core T2 artefact, and the
  console cannot derive one without interpreting query results, which AGENTS.md §10 forbids.
* **Benign True Positive.** The TP/FP split cannot express "the detection is correct and the
  activity was authorised", which is one of the most common real classifications. Microsoft Sentinel
  closes incidents on five classifications (`True Positive – suspicious activity`, `Benign Positive
  – suspicious but expected`, two `False Positive` variants, `Undetermined`). ~~Nothing in the
  current contract maps onto them, which also blocks any future write-back.~~ **Corrected
  2026-09-16 (PRD-10 §4.1 D7):** four of the five now live in `@soc/contracts` as
  `AnalystClassification`, lifted out of the console's feedback capture before it was deleted. What
  is still missing is the *agent's* ability to reach one — `InvestigationSummarySchema` remains
  TP/FP — and that is what this item is about. Write-back itself is no longer blocked: PRD-10 §4.1
  D5 publishes findings as an additive comment and deliberately sets no classification.
  **Expressible since PRD-15** (ADR 018 §2): a benign call carries a `benignBasis`, and
  `authorised-activity` reads "Benign positive — authorised activity" in the window and the
  comment (`rule-misfire` reads False positive, `nothing-found` Likely benign). Scoring it as a
  class is still the 2.0 change.
* **Alternative hypotheses, enumerated.** `fpReason` is a strong partial — it is already more than
  the shipping AI-SOC products expose — but the published evaluation checklists ask for hypotheses
  listed individually with the evidence that rejected each.
* **Impact you can trust.** On the two read-only AWS false-positive scenarios 23 of 24 draws report
  impact other than `none`. PRD-15 stopped showing `impact` in the window and the comment but left
  the field, its prompt text and its scoring as they were. Fixing it is open.
* **Retire `tpReason`/`fpReason`, merge `keyEvidence` and `researchDone`.** PRD-15 only reworded
  them (its D9) and added Why, Against and Would flip beside them. Folding the old fields in is
  the second stage of the contract, and moves the hashes again.

**Rework the analyst-facing output.** *Priority, 2026-12-12.* This comes before any schema change.
Review the current console screen and the published comment with Tier 1 and Tier 2 analysts on a
few representative cases. Prototype a summary that makes the verdict, impact, supporting evidence,
uncertainty and next action easy to find, with the full timeline and query detail available on
demand. Commit to a layout only if analysts make the right decision faster than with the current
output. This is the user evidence the four items above should be judged against.
**Built by PRD-15** (ADR 018), 2026-12-22, without the study: the Case, Investigation and Raw tabs
and a comment that states the call in words. The analyst study is still open, and its result can
reshape the layout without moving a hash.

One tension for its PRD to settle: "next action" was a field once. ADR 005 §1 replaced `nextAction`
with `researchDone` because nothing scored it, it sat next to the remediation plan PRD-2 excludes,
and it overran its length limit in a live run. PRD-10 §3 also fences recommended actions out of the
published comment. Bringing it back means answering all four. *Settled by PRD-15* (ADR 018 §2):
`openQuestion { ask, who }` asks for a fact, never a remediation, and its presence is reported, not
scored.

Two constraints for the redesign. The Defender comment is capped at 1,000 characters, so the comment
is always the brief rendering, and new fields can only reach the console. Most of this section can
ship additively: the npm package exposes only its bin, and the console and run record parse the
summary leniently. The one breaking change is verdict semantics. Benign True Positive conflicts with
the two false-positive scenarios (`bob.jones`, `jane.smith`, target 0), so it means relabelling,
rescoring and an ADR amending ADR 008. Evidence citations by `toolCallId` are also larger than they
look. The ids exist only in traces, which are off by default, and ADR 008 §1 forbids per-call
content in the artifact. So citations need either a bounded "cited queries" block or traces on by
default.

### 6. Console as an Operator Surface

**Delivered by PRD-5 — Console as an Operator Surface** (ADR 007), 2026-08-20. The console gained a
write path: it lists the alerts that have never been investigated, starts an investigation for the
selected alert, re-runs one with analyst-supplied context or a different model, and returns alerts
to the queue. That knowingly reversed PRD-3 §4.1 ("the console reads files; it never drives the
agent"), and PRD-5 answered the four questions the reversal owed: the run executes in the console
process behind a supervisor (§5.1); the read-only guarantee became an absence-of-primitive claim
plus named seams (§14); two consoles are a non-problem because no artifact is ever written by anyone
but its own run (§4.3); and `apps/console/src` joined the ground-truth isolation `ROOTS`, since
in-process execution makes console source agent-side source. The follow-ups in **§10** shipped with
it.

Not delivered here, and still open: **promoting analyst context to memory**, so the next
investigation of a related alert starts with it. That is **§1 Case Memory**, and the durable half of
**§2 Human Feedback**. This item was the surface; those two remain the substance.

Also open: **queue sorting and routing.** The Phishing Triage Agent trial (arXiv 2511.13860)
credits most of its speed gain to routing alerts, not to the verdict. PRD-15 §3 left it here.

### 7. Evaluation at Scale

Exercise the investigator beyond the ~~six~~ fourteen alerts that have ground truth (PRD-4 raised
the count, 2026-08-19), and close the verification gaps PRD-2 left open.

Potential capabilities:

* Run the full 154-alert sweep — aggregate failure rate, cost and step-limit behaviour at scale are
  currently unknown, since every run to date has covered a single alert
* Exercise the investigation timeout, which is implemented and wired but has never fired
* ~~Expand ground-truth coverage beyond six scenarios — **owned by PRD-4**~~ **Delivered by
  PRD-4**, 2026-08-19: 14 scenarios, each with its verdict, discriminating evidence and trap
* ~~Fix the overlapping scoring bands.~~ **Moved to PRD-6** (§4.4, §6.10; ADR 008 §7). The claim
  that "none of the 21 scored runs to date changes verdict under it" was measured and is false once
  `runs/.archive/` is scored — one draw flips, `app-credential-added` at `tp=60`, and it read as
  true only because that run had been archived out of the set. PRD-4 §9's rule is intact: what it
  forbids is scoring changes landing with *corpus authoring*, and the partition landed with the
  other scoring changes while the corpus items below stayed here. **Delivered by PRD-6**, 2026-08-21
* Score whether an investigation covered the ground its scenario says settles it. Every fixture
  carries `discriminatingEvidence` — the queries a correct investigation cannot skip — and nothing
  reads it; `scenarios.test.ts` only asserts the array is non-empty. Trace-level coverage would
  measure this, and would require eval runs to set `INVESTIGATOR_TRACE=true`. Weigh against PRD-2
  §23's rule that the trajectory must not be graded
* Widen false-positive coverage. PRD-4 found three verified benign identities — `bob.jones` and
  `jane.smith`, both now false-positive scenarios, and `deploy-svc` / `deploy-pipeline`, which is
  still unused. That is the whole supply: every rule and connector filters for adverse conditions,
  and the tables that look like baseline are the Adele compromise (PRD-4 §3). Going beyond three
  identities needs telemetry from outside the Training Lab, which amends ADR 001 and needs its own
  decision record
* Spot-check alerts that have no ground truth, to catch reasoning failures the six scenarios
  structurally cannot see
* Model-tier comparison as a product question. **Unverified** — the claim that terra-class reasoning
  cleared a calibration control luna failed, at roughly ten times the token price, rests on an
  unmatched comparison. Matched under PRD-6's condition key it has given three answers in one
  afternoon and currently reads a 3–3 tie at `p = 1.000` across 8 shared scenarios (PRD-6 §3.2,
  §3.3). PRD-6 §11 step 5 settles it; running terra by default is not supported either way until
  then. **Still unverified, 2026-09-22:** no condition ever reached the three-draw floor, and the
  runs that comparison was read from are no longer in the repository (PRD-9, ADR 012), so settling
  it means buying the draws again
* **A self-hosted model as a tier.** *Priority, 2026-12-12.* Benchmark a private Qwen model served
  from a local OpenAI-compatible endpoint, through the existing `LLAMA_SERVER_*` configuration in
  `apps/investigator/src/model.ts`. Start with Training Lab scenarios only. Check that each run
  reached the local server with no hosted-model fallback; the run artifact records the endpoint
  configuration. Compare verdict accuracy, evidence quality and latency with the hosted baseline
  before real alert data goes anywhere near it. It is config-only (`INVESTIGATOR_PROVIDER=llamacpp`
  plus the `LLAMA_SERVER_*` values), and one such run exists from 2026-08-22. Caveats:
  * cost is hard-coded to $0, so compare tokens and latency
  * the weights and quantisation are not recorded
  * the default reasoning profile `off` is not matched against hosted `medium`
  * a 65k context with no compaction may overflow on long runs (**unverified**)

### 8. Alert Grouping and Incident Correlation

The system investigates each alert in isolation and never learns that several of them are one
incident. AGENTS.md §2 lists `alert grouping` under **Do not implement**; PRD-4's trace analysis is
the first concrete evidence for why it eventually matters.

Upstream documents the corpus's 2026 telemetry as a single ten-stage attack chain — phishing,
endpoint execution, credential dumping, Okta takeover, exfiltration, then AWS and GCP escalation.
The agent does not traverse it. Measured by PRD-4 (2026-08-19) across twenty investigation
transcripts — local files that were never committed, so the figures below are the record:

* zero of four `ransomware-srv-dc01` runs queried `OktaV2_CL`, `AWSCloudTrail`, `GCPAuditLogs` or
  MailGuard — the identity compromise that led to the ransomware was never looked at
* one of three `mirage-account-takeover` runs touched any CrowdStrike table
* each run scopes to the entity named in its own alert and stops there

Every one of those investigations is defensible on its own, and triage does work one alert at a
time — so this is not a defect in PRD-2. It is the ceiling of per-alert investigation: roughly
ninety alerts drawn from one intrusion produce ninety unrelated verdicts, and none of them says an
intrusion occurred.

Potential capabilities:

* Group alerts into incidents by shared entity, time proximity or attack chain
* Carry findings from one investigation into related ones without re-querying the same evidence
* An incident-level verdict, distinct from the per-alert verdicts that compose it
* Fold correlated duplicates rather than paying for each separately — 107 of the 154 alerts are two
  vendor views of the same 54 endpoint events, which the system currently investigates twice
* Evaluation that scores an incident rather than an alert, which needs ground truth expressed at
  incident level and therefore builds on the cluster structure PRD-4 introduces

Depends on **§1 Case Memory** for anything that carries findings between investigations, and is the
main consumer of **§7 Evaluation at Scale** — grouping is hard to justify until a sweep has shown
what the duplicate-investigation cost actually is.

### 9. Benchmarking Surface

Turn "run this scenario again" into "compare these runs", on a stable key, in the console.

PRD-5 builds the loop — a queue that marks the fourteen alerts with ground truth behind them, a key
to start one, `bun run queue:reset` to put it back, and a re-run that can carry analyst context and a
chosen model. It deliberately builds none of the comparison, and records three things so that this
work can: the scenario id, `derivedFrom`, and `config.analystContext`.

~~The gap it leaves is concrete. `evaluate-runs.ts` keys `latestPerScenario` on
`${model}::${scenario}` last-wins, so a scenario has exactly one row per model and every earlier run
of it is invisible — which is the wrong shape for a tool whose purpose is repetition. PRD-5 papers
over the immediate hazard with a three-line skip of runs carrying analyst context, so a steered
re-run cannot silently displace an honest one. That guard hides information rather than showing it,
and it is the first thing this work should delete.~~ **Corrected 2026-09-22:** PRD-6 deleted both.
`latestPerScenario` no longer exists; every draw is kept in its `(condition, scenario)` cell (ADR
008 §8), and analyst context is not skipped but hashed into the condition key
(`scripts/evaluate/condition.ts`), so a steered run lands beside its baseline rather than in place
of it.

Potential capabilities:

* ~~Key on `${model}::${scenario}::${baseline|steered}` rather than dropping rows, so a steered run
  appears **beside** its baseline instead of in place of it, and the headline `direction N/M` is
  computed over baselines only~~ **Delivered by PRD-6**, 2026-08-21, as the condition key: the
  analyst premise is hashed with every other setting, so a steered run is its own condition
* ~~Variance across repeats of the same scenario and model. PRD-4 measured one scenario swinging
  80/15/90 on the same alert and model; with one row per key, that is currently unobservable~~
  **Delivered by PRD-6**, 2026-08-21: a cell holds every draw, and `evaluate --gaps` counts the
  shortfall to the three-draw floor
* A benchmark tab in the console — scenarios down, models across, a cell per pair showing direction,
  impact, spread across repeats and cost. Read-only over the same artifacts `evaluate` reads
* Lineage rendering: a derived run shown under its parent with the premise that was added and the
  delta it produced, in both the console and the report
* Cost and latency as first-class columns. Model-tier comparison is a product question — terra-class
  reasoning cleared a calibration control that luna failed, at roughly ten times the token price
  (**Unverified**; §7's last item has the matched result) — and it is currently answered by reading
  two reports side by side. Cost already prints as a column in `evaluate`; latency does not
* Whether analyst context helps. The one experiment nobody can run today: same scenario, same model,
  with and without a stated premise, scored against the same key

Depends on **PRD-5** for the queue, the reset loop and the recorded fields. Overlaps **§7 Evaluation
at Scale**, which owned the scoring-band fix (delivered by PRD-6) and ground-truth expansion
(delivered by PRD-4) — this item is about the comparison surface on top of them, and the four
capabilities above that are not struck remain open.

### 10. Completed PRD-5 Follow-Ups

**Delivered by PRD-5**, 2026-08-20. These items shipped with it rather than moving to a later
console PRD: analyst-facing
classification terminology, one exported Tab traversal exception list, the
duplicate-spend warning, `queue:reset --include-feedback`, and a queue-focused `[3] Case` pane that
follows the active alert. `console --fresh` adds a non-destructive session view that hides existing
runs but shows newly launched ones. Cancellation was also exercised against a real in-flight
`openai/gpt-5.6-luna` investigation; the persisted run was `interrupted` and its active result
failed with `InvestigationAbortedError`. See PRD-5 §19 for the dated live evidence.

### 11. Track A Distribution — Container Image and Release Binary

Added by PRD-9 §4.1.12; **narrowed by PRD-11** (2026-10-05). Track A — pointing the agent at a real
Defender or Sentinel tenant — needs no Docker, no emulator and no fixtures. ~~It still asks an
operator to clone a repository and install a language runtime, which is the wrong shape for someone
whose job is responding to alerts rather than building software.~~ Since PRD-11 it asks for Bun and
one command: `bunx @aretea-group/isophase init` writes the `.env`, and the same bin runs the loop,
the console and the Defender probe. The npm package is published by release-please and
`release.yml` (ADR 014). What remains here is the two packagings that need *no* runtime at all.

Two things PRD-11 §3 deliberately left out, and the reasons, so they are not re-opened by accident:

* **Running on Node without Bun.** Twenty-five source files use Bun-only APIs (`Bun.file`,
  `Bun.serve`, `Bun.spawn`, …) and OpenTUI needs Bun 1.3 or Node 26.4 with `--experimental-ffi`.
  The bin's shebang hands execution to Bun; `npx` works when Bun is on the path, Node alone does not
* **A configuration file beside `.env`.** Both apps already validate exactly that file; a second
  format would be a fourth reader of the environment and a second place every variable is
  documented. `isophase init` writes the `.env` instead

Two packagings would remove the runtime requirement, and the ordering is the opposite of the
intuition. Against Track
B they are both useless: the Kusto emulator is amd64-only and needs a Rosetta-backed VM, which is
host configuration no artifact can carry. Against Track A:

* **A release binary** built with `bun build --compile` and attached to GitHub Releases is the best
  fit — no Docker, no Bun, no clone, one file. **Unverified:** whether `bun build --compile`
  handles OpenTUI's native dependencies. That spike gates the whole item and nobody has run it
* **A container image** on GHCR — `docker run -it --env-file .env … console:live defender` — is
  viable, and the objection that would have killed it does not hold: the console copies through
  OSC 52, an escape sequence the terminal interprets, not a host clipboard binary, so copy keeps
  working inside a container and over SSH. The trade is that it reintroduces Docker as a
  requirement for the track whose whole point is not needing it, which may still be the right call
  in an environment where Docker is approved and a new runtime is not

Both need a build and publish pipeline, and a binary needs one per platform — which is why PRD-9
shipped clone-and-run and left this here. Neither is a commitment; the spike above decides whether
the first is even available.

### 12. Release Verification Debt

Carried from PRD-9 §11 A2 on 2026-09-30. Three acceptance criteria of the open-source release were
never proven, because each needs something the build did not have. They are verification, not
features: nothing here changes code, and each closes by someone doing the walk and recording the
result.

* **Track B on a clean machine** (PRD-9 AC13). Given a clean machine with Bun, Docker and a model
  key, when a reader follows the README's Track B from the top, then they reach a scored run against
  the scenario corpus in 30 minutes or less. PRD-9 §6 named this the row that decides whether Goal 2
  was met — a stranger can benchmark their own agent — and it is measured by walking the README on
  a machine that has never seen the repository, not by reading it
* **Track A on a clean machine** (PRD-9 AC28). Given a clean machine with Bun, a model key and a
  consented Defender app registration, when a reader follows Track A only, then they reach a
  completed investigation against their tenant without installing Docker, starting the emulator or
  running `data:bootstrap`. Needs a tenant whose administrator has granted the two read
  permissions in `docs/defender-setup.md`
* **A pull request from a fork** (PRD-9 AC19). Given a pull request opened from a fork by someone
  with no write access, when CI runs, then the `check` reports on the pull request and the
  contributor cannot merge it themselves. Needs a second GitHub account. The ruleset that makes
  this true — required check, zero approvals, no bypass — was proven for the maintainer on
  2026-09-30 (PRD-9 AC17, AC18); what is unproven is the fork path specifically, where Actions
  runs with read-only permissions and no secrets

Also parked here, from PRD-9 §3: **a CLA or a formal governance model**. Premature with one
maintainer and one named contributor; it becomes a question the day a second outside contributor
appears, and not before.

### 13. Approval-Gated Access for Deeper Investigations

*Priority, 2026-12-12.* When the telemetry the agent can query is not enough to settle a case, let
it ask for more, without giving it more by default.

The investigation agent keeps ownership of the case. It asks a separate reviewer, running a stronger
model, for one specific capability, and states what evidence it needs, why, and for which case and
endpoint. The reviewer approves, narrows or denies the request. An access broker enforces policy
and, on approval, issues a short-lived, auditable grant limited to the requested read-only
diagnostics. The original investigator gathers the evidence and continues the case.

Start with one approved diagnostic on a test endpoint. Leave the choice of endpoint integration
open. Unrestricted shell access and remediation stay out of scope.

This is the largest boundary change on the roadmap. ADR 010 approved one investigation capability:
alert-oriented, tabular, read-only queries. `AGENTS.md` §15 makes a second capability a stop-and-ask.
The design also adds a second model to a run, a new tool, and a request/decision/grant record that
the run artifact has no place for. Without that record the investigation is not auditable. It needs
an ADR before a PRD.

What Defender for Endpoint actually offers makes "read-only" an Isophase-enforced fence, not a
platform property:

* The live response API accepts only `PutFile`, `RunScript` and `GetFile`. The read-only commands
  (processes, connections, persistence) exist in the portal console only.
* `RunScript` is code execution and `GetFile` reads any path, both under one coarse
  `Machine.LiveResponse` permission.
* It is a second API host (`api.security.microsoft.com`), which amends ADR 011 §1's single Graph data
  plane.
* Calls are asynchronous and can outlive the investigation timeout.
* No native short-lived grant exists; a broker holding a separate credential can only emulate one.

The safest first diagnostic is the investigation package (`Machine.CollectForensics`, no
caller-supplied code), approved by a human over the existing control socket rather than a
reviewer model. The model never composes script arguments or file paths. `AGENTS.md` §10 also asks
for a recorded investigation that the advanced-hunting `Device*` tables could not settle before a
tool is added. None exists yet.

### 14. Cross-Source Correlation Benchmark

*Priority, 2026-12-12.* Starting from one alert and a mixed pool of candidate alerts, can Isophase
link the right alerts across sources, leave out plausible but unrelated activity, and support each
link with the right records? The Training Lab and its 14 scenarios stay as the regression suite.

The research is in [`research-correlation-benchmarks.md`](./research-correlation-benchmarks.md):
five candidate datasets checked 2026-12-11, with Microsoft ExCyTIn-Bench first, and a smallest
useful pilot. The pilot uses one incident with related alerts and benign lookalikes. It scores
missed links and wrong links separately from supporting evidence and the final verdict, and compares
latency and cost with the existing baseline. If one incident proves too little, the follow-on is a
seeded, timeline-first generator for synthetic variants, with consistent cross-table IDs and a
separate answer key.

This is the incident-level evaluation that §8 says grouping needs. It is also §7's "telemetry from
outside the Training Lab", which amends ADR 001 and needs its own decision record. Two constraints
come from the existing design. First, answer data (incident membership, outcomes, answer paths)
stays on the scoring side under the same one-way rule as `fixtures/scenarios/`. Second, the agent
takes alerts from the primary source only (ADR 011 §4). So the pilot represents candidate alerts in
the mock feed with their source preserved, rather than adding multi-source alert ingestion.

Three things block the pilot as described:

* **Scoring needs a schema field.** Alert-link precision and recall cannot be scored without a
  linked-alerts field in `InvestigationSummarySchema`. That belongs in the single 2.0 schema change.
* **It is alert grouping.** Asking the agent to link alerts is an `AGENTS.md` §2 non-goal, so it
  needs a stop-and-ask.
* **The licence is ambiguous.** The Hugging Face card says CDLA-Permissive-2.0, while the
  transparency document says MIT and "research purposes only".

The adapter is L: MySQL/CSV to Kusto, a separate Kusto database so the Training Lab's table list
and alert set stay untouched, download-and-hash rather than vendoring, and new needles in the
ground-truth isolation test. A Q&A-only pilot using the dataset's own questions avoids the first two
blockers, but it is not the correlation test this section describes.

### 15. Entity Tagging and Information Display

Two threads the PRD-15 live test (2026-12-21) opened and did not close.

**Entity tagging.** PRD-15 §12 A6 took the verdict out of entity labels: a first-line triage gives
each entity a role (`affected`, `source`, `involved`, `unknown`) and claims no compromise. That is
the floor, not the end. Stronger tags, such as *compromised*, *attacker infrastructure* or *known
benign service account*, are judgements someone has to earn. Open questions for a PRD:

* **Who may set a stronger tag.** An analyst confirming it, a second-tier reviewer agent (the
  research note in `research-soc-operating-model.md`), or §1's read-back from Defender. Not the
  first-pass agent on its own.
* **What a tag must carry.** At least one cited query that shows it, the confidence of the call it
  sits under, and who set it, so a reader of the comment can tell a fact from an inference.
* **Where tags live.** On the case, in §1's case graph so the next investigation sees them, and
  possibly as Defender incident tags. That last one is a write to Defender beyond the additive
  comment, which PRD-10 §3 fences and an ADR would have to reopen.

**Information display.** The console is readable at full width, but on a small terminal the Case tab
is still a lot of text. PRD-15's follow-ups (PR #99) added a light palette, colour only for the
call and failures, hid the duplicate pane [3] and fixed the narrow layouts. Still open:

* **Density on small screens.** Pick what the first screen at about 30 rows must show, with the
  rest one key away, rather than shrinking everything. The Case block's labels, Looked at and Would
  flip are the candidates to collapse.
* **Display caps belong to the view.** The tight length caps that exist only so text fits the Case
  tab (`wouldFlip[].expect` ≤36, `openQuestion.ask` ≤85) cause most of PRD-15's extra submit
  rejections (ADR 018, Consequences: 6.0 a run against 1.3). Loosen them in the contract and
  clamp in the view, then re-run the harm check (it also covers A6, which has not been
  re-measured).
* **Empty sections.** Would flip and Still open are often empty on real runs (0.7 items a draw,
  and no open question on any of the 8 inconclusive draws). Decide whether that is a prompt problem
  or a display one: hide a section with nothing to say, or ask the agent harder.

### 16. Unattended Loop Follow-Ups

Left open by PRD-16 (2026-12-29), which made the loop repeat unfinished alerts.

* **Failed attempts do not count towards the spend ceiling.** `WATCH_SPEND_CEILING_USD` adds up
  completed investigations only, because `run_failed` carries no cost. An alert that times out every
  time can now cost four full budgets instead of two. The number is already in each failed result's
  `usage`; the event has to carry it, also over the control socket.
* **A sweep started while the loop runs is not noticed.** The loop reads the artifacts at its start
  and to settle a run that may still be going, so both investigate the same alerts. The README warns.
* **Hold the queue while the model endpoint is away.** An outage longer than about seven hours ends in
  alerts given up, each repeated by hand. A health check of the model before a round would wait
  instead. Worth it if given-up alerts turn out to come in groups.
