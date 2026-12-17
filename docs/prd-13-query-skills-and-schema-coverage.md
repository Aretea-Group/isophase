# PRD-13 — Query skills and schema coverage

**Status:** Complete — 2026-12-17: every criterion ticked with evidence, build review findings fixed. Approved 2026-12-15, design reviewed 2026-12-15 (three rounds; r3 findings applied) and rebuilt on the maintainer's 64-trace pilot; build approved ("yes approve it, fix AC22 and run prd-build"). The test environment (F7) was provisioned during the build.
**Depth:** Deep — two platform facts the design leans on (the Azure `Usage` table and workspace
metadata permissions) could not be measured during framing, and the build touches a live tenant
**Produces:** ADR 016 — Query skills and schema coverage
**Amends:** `AGENTS.md` §10 (query errors may gain appended schema facts), ADR 005 §4 (coverage facts join table names in turn-0 context), ADR 010 §1 (one optional
operation joins the source capability); delivers roadmap §3's "A KQL skill" and "Schema discovery
at investigation start" v0

## 1. Purpose

The agent reads three different situations as the same negative evidence:
- a table the workspace does not have;
- a table this tenant may not query;
- a table that exists but holds no rows.

On the one live workspace measured, 833 tables were listed and about ten held data. So the agent is
invited to query hundreds of empty tables, and a zero-row answer from one of them reads like an
exonerating fact. `get_security_schema` returns column names and types and says nothing about
coverage. Part of the answer is already computed and thrown away: the Defender client probes its
candidate tables with `union isfuzzy=true` and silently drops the unlicensed ones.

The query guidance has a matching gap and a structural one. The per-source overlays in
`apps/investigator/src/query-instructions.ts` cover row limits, aggregation and aggregate naming.
They say nothing about joins, key cardinality, stable identifiers or partial results. Kusto's default
`innerunique` join silently drops duplicate left rows, so that gap produces wrong counts that look
right. The guidance is also a TypeScript string with no route to the procedural knowledge and
per-tenant memory the roadmap expects later. In 2026 the
[agentskills.io](https://agentskills.io) `SKILL.md` format is the standard container for that kind
of knowledge. The evidence is just as consistent that letting the model decide when to load a skill
fails: in 40–56% of measured cases, a relevant skill was never opened.

**What the agent's own traces show.** On 2026-12-15 the maintainer classified 64 traces from runs on
their machine (63 contained queries), dated 2026-08-19 to 11-23. They ran almost all on
`gpt-5.6-luna` and `gpt-5.6-terra`, against Mock Sentinel and the live Defender tenant. The traces
and the captured error texts stay on that machine, outside version control. Only aggregates
appear here.
- **The totals.** 741 `query_security_data` calls, of which 106 failed (14%). The model recovered
  on its very next call in 75 of the 106.
- **What the current overlay fixed.** It removed two failure kinds almost entirely: `TimeGenerated`
  on a lab table that has no such column (39 → 1), and searching every column with a wildcard
  such as `tostring(*)` (27 → 0).
- **What failed after the overlay (20 of 167 calls):**

  | Kind | Count | What happens |
  |---|---|---|
  | **Made-up column** | 13, all on Defender | In 12, the correct schema and "Only listed columns exist." were already in context; the model used a column from its memory of Defender's public schema. |
  | **Table name passed as `source`** | 4 | All after the multi-source change. |
  | **`first` used as an alias** | 2 | It is a KQL keyword. |
  | **No schema lookup before a query** | 1 | |

- **Failed queries per investigation after the overlay:** 1.33 (15 investigations, SD 1.23,
  median 1). 20% of investigations had no failure. Before the overlay the figure was 1.79.
- **The larger waste is zero-row queries.** 73 of the 147 successful post-overlay queries returned
  zero rows, and 12 more were cut to fit the size budget. Every one of the 73 was classified:

  | Cause | Count |
  |---|---|
  | The alert was older than Defender's 30-day retention when the run started | 40 |
  | The table holds no data in this tenant (two Defender device tables, never a row in 16 runs) | 19, 9 of them also expired |
  | Undetermined (live Sentinel workspace) | 8 |
  | Wrong table for the entity | 4 |
  | Genuinely clean | 2 |
  | Wrong time window | **0** |
  | Value does not match (case, format, invented) | **0** |

  On alerts still inside retention, 10 of 12 zero-row results came from the two empty tables.
  Another 18 aggregate queries without `by` returned one row of zeros: an empty answer that the
  zero-row count misses.

**What published evidence adds** (`research-*.md` in §11):
- *Written rules fix the form of a query, not its content.* In NL2KQL, a KQL guide raised valid
  syntax from 65% to 96%, while access to the right schema was the larger gain for correctness.
- *A "never invent columns" rule does not stop invented columns.* In a 2025–2026 Defender study,
  column errors persisted and became more frequent under that rule.
- *Checks inside the tool beat rules.* An edit linter in SWE-agent took solves from 15% to 18%.
- *Treating zero rows as "benign" is the best-measured investigation failure.* With no rows
  retrieved, an agent dismissed 98.6% of attacks, against 30.3% when it had records (arXiv
  2610.10608).
- *Skills can hurt.* Elastic's 2026 ES|QL skill cost the strongest model 10 points while lifting
  the others.
- *Rules derived from observed failures beat expert-written ones.* MAGIC found exactly that, and
  the expert guideline was worse than none.

So most of the gain is expected from the tools, and the skill text is kept to the rules the evidence
supports. The zero-row breakdown is direct evidence for the coverage half: expired data and empty
tables explain 59 of 73 zero-row results, and invented values explain none.

**The outcome this PRD is judged on** is better queries, measured three ways, with no failure class
getting worse and no loss of verdict accuracy:
- **Column repair (G7):** the call after a wrong column succeeds more often.
- **Bug fixes (`source` enum, `first`):** their failure classes disappear.
- **Coverage and retention (G8):** fewer queries are wasted on empty tables and expired data.

The run budget and the decision rules are committed in §6 before any comparison runs. No
effect-size threshold is set.

## 2. Goals

1. **G1 — Skills as files, loaded deterministically.** Query guidance lives in `SKILL.md` files in
   the agentskills.io format. They ship inside the `isophase` bundle. The harness loads them, not
   the model, on a source's first schema or query use, as named Pi system-message sections. The
   prompt hash covers their exact rendered text.
2. **G2 — Skill content from evidence only.**
   - **What a rule needs.** Every rule either answers a failure kind observed in this agent's
     traces in at least two scenarios or alerts, or carries a published source. Appendix A records
     which, per rule.
   - **What the content is.** Today's rules (they fixed two failure kinds) and three additions
     with support: the `first` keyword, cut results and the context budget, and reading empty
     results. That rule points the agent at coverage, meaning "does this table hold anything for
     this entity and window?", and counts a row of zeros from an aggregate as empty.
   - **What is held back.** Rules with no supporting evidence, such as join cardinality, stable
     identifiers, case-sensitivity and `has`/`contains`, are candidates only. They are added when
     the benchmark's traces show them.
   - **No answer-key leaks.** No example is drawn from, or shaped like, a scored scenario.
3. **G3 — Coverage at investigation start.** Behind a recorded flag, turn 0 lists for each source
   only the tables that hold data. It names the tables this tenant cannot query, and counts the
   empty tables without listing them. A table that holds data stays listed whatever its ingestion
   rhythm.
   - **What counts as empty is configurable.** By default it is only a table with no rows at all.
     An operator can set an age instead, so that a table with no rows newer than it also counts as
     empty.
   - **Coverage shows up in the schema tool too.** `get_security_schema` states the coverage of any
     table it describes that is not available.
4. **G4 — Cheap, cached and never blocking.** Coverage costs one cached inventory and one cached
   empty check per source, and adds no query of its own to a typical investigation. Any failure
   falls back to today's behaviour for that source and is recorded. Coverage never hides a table it
   could not prove empty.
5. **G5 — Comparable runs.** The flag is part of the run's recorded `config`, so `evaluate` keeps
   flag-on and flag-off runs in different conditions. Every coverage text and constant is in the
   prompt hash. Each alert's result carries per-source coverage counters, never table names.
6. **G6 — Tools repair the failures that rules cannot** (D20):
   - **`source` becomes an enum** of the active source ids. It removes the table-name-as-`source`
     failures: 0.27 per investigation in the pilot. This is a bug fix, and per the user it ships
     without benchmark proof. → 2026-12-16, §12 A4: offered only when more than one source is
     active.
   - **The `first` rule** (skill, Appendix A): 0.13 per investigation. Also a bug fix, ungated.
   - **A column the engine cannot resolve:** the error gets the table's real columns appended,
     closest to the unresolved name first. Made-up columns are worth up to 0.87 per investigation.
     **This is the change G7 judges.** The other three changes are checked by their classes
     falling to zero, or near it, in arm B.
   - **A mistyped table name:** the error returns the five closest names, not all 833.
7. **G7 — The column repair is judged by the next call.**
   - **What it can change.** The repair only acts *after* a wrong column: the real columns arrive
     with the error, so the model's next attempt can use them. It cannot change the first attempt,
     because in 12 of 13 pilot cases the right schema was already in context.
   - **The event** is a failing turn: an assistant turn in which at least one `query_security_data`
     call failed with `unknown_column`. Calls fired in parallel within that turn were written before
     any error was seen, so they are part of the event and not its follow-up.
   - **The follow-up** is the first `query_security_data` call in a *later* turn to the same source
     with the same leading table. The outcome is whether that call succeeded. A failing turn with no
     such follow-up is counted as "abandoned" and reported separately.
   - **The test.** Per alert, B's success share is compared with A's in a one-sided sign-flip test,
     α = 0.05, over the alerts that have a failing turn in both arms ("informative alerts").
     - That test cannot reach significance with fewer than 5 informative alerts (2⁻⁴ > 0.05). §6
       pre-registers the minimum as 8.
     - Fewer than 8 is a shortfall, not a failure: the arms are extended once, by the same number of
       draws for every alert, before anyone looks at the outcome. If the minimum is still missed,
       the result is "inconclusive".
   - **What each result means** (fixed before arm B runs; confirmed by the user on 2026-12-15):
     - *Significant improvement and no harm:* ship.
     - *Inconclusive, or not significant, and no harm:* ship. The repair only appends facts the
       source reported, so it is judged as low-risk. AC22's replay is then the evidence that the
       appended list offers the right column.
     - *Any significant harm:* do not ship the repair.
   - ~~**The comparison.** Arm A (`bench/pre-skills`) and arm B (Phase 2 head) run interleaved, in
     the same session, on the same Defender alerts younger than 30 days. That bench is where 13 of
     the 20 failures happened.~~ → 2026-12-15, §12 A2: no Defender bench; the column repair ships
     as low-risk.
   - **Harm checks,** with Holm correction across all harm tests: no failure class rises, and lab
     per-scenario verdict accuracy does not fall. The 14 scored lab scenarios are run for this.
   - **Reported, not gated:** failed queries per investigation, against the pilot baseline of 1.33.
8. **G8 — Coverage measurably reduces wasted queries live.**
   - ~~**The comparison.** The same live alerts run with coverage off and on: ten Azure alerts and
     ten Defender alerts.~~ → dropped 2026-12-15, §12 A3. → Reinstated for Defender 2026-12-16,
     §12 A4: the tenant's 14 alerts from the last year, off and on.
   - **What must hold.** With coverage on, there are fewer failed or zero-row queries per
     investigation against tables coverage calls empty or not queryable. This is tested by D19's
     procedure, with the alert as the unit. (Dropped 2026-12-15 by §12 A3; reinstated for Defender
     2026-12-16 by §12 A4.)
   - **No hidden evidence.** No table Phase 0b proved to hold data is missing from turn 0.
   - **Expired data is flagged before the first query (D21).** In the pilot, 40 of 73 zero-row
     results came from alerts past retention. AC24 measures it on expired alerts (dropped
     2026-12-15 by §12 A3; reinstated 2026-12-16 by §12 A4). AC23 proves the notice appears.
9. **G9 — Every run records its query outcomes.** Each run artifact carries per-class counts of
   query outcomes, in classes taken from the pilot. A script derives the same counts from traces,
   including traces written before this PRD.

## 3. Non-Goals

- **Memory of any kind.** Cross-investigation memory is an `AGENTS.md` §2 non-goal. This PRD only
  reserves the `memory:` section-name prefix (D4). A memory PRD comes first.
- **A `load_skill` tool or model-chosen skill loading.** That would be a sixth tool (ADR 005 §3),
  and loading would vary from run to run, which hurts comparability. It can be revisited only when
  there are too many skills to force-load and an eval shows a missed load causing a failure.
- **Sample values, distinct-value hints and column statistics.** These are attacker-writable text
  in turn 0. The roadmap defers sampling until v0 shows value live → roadmap §3.
- **Text search over table and column names** (a `match` parameter on `get_security_schema`) →
  roadmap §3.
- **Candidate correlation keys,** or any harness-computed interpretation of a column. They are
  ruled out by `AGENTS.md` §10 and roadmap §3.
- **Moving the table list ahead of the alert so a sweep can reuse a cached prompt.** That touches
  PRD-2 §8 → roadmap §3, as its own decision.
- **A stale or alert-window state.** A table with data but nothing near the alert stays listed and
  searchable, because some tables ingest weekly or less. The user's call at design review,
  2026-12-15. The age threshold in D10 is the operator's own instrument for this.
- **Empty distractor tables in the Training Lab.** Adding them changes the benchmark corpus →
  §10 Q1.
- **A "no guidance at all" arm.** The decision this PRD makes is whether arm B beats today. A
  baseline with no guidance would need a build without the overlay → §10 Q4.
- **A value-lookup aid** (sample values, distinct values). It was raised as §10 Q5. The pilot
  answered it: 0 of 73 zero-row results came from a value that did not match.
- **Checking column references before sending the query.** It would save an engine call, but it
  does not prevent a failure: the model sees a rejection either way, so failed calls per
  investigation stay the same. Doing it reliably also needs Microsoft's KQL parser → roadmap §4,
  where that parser is already wanted for the egress check.
- **Showing coverage in the console.** The console reads the artifact leniently and needs no change
  to open new runs.
- **Querying Basic and Auxiliary plan tables** (`/search` endpoint), the ARM tables API (a second
  token audience, which ADR 009 rejected), and turning the flag on by default (§10 Q2).

## 4. Design

### 4.1 Decisions (locked)

- **D1 — One PRD, one hash move.** Both halves change what the agent sees, so they ship in one
  release and the prompt hash splits the corpus once. *Rationale:* the user's call at framing. Two
  releases would cost two re-baselines.
- **D2 — Skill files in the open format, bundled.**
  - *Location:* each skill is `apps/investigator/skills/<name>/SKILL.md`, with `name` and
    `description` frontmatter per agentskills.io (`name` matches the directory). An optional
    `metadata` block is allowed.
  - *Loading:* a manifest imports each file with `with { type: "text" }`, so Bun bundles it into
    `dist/cli.js`. The frontmatter is parsed with `Bun.YAML` and validated when the module is
    imported, so a malformed skill stops the process at start.
  - *No runtime discovery:* skills are never found on disk at runtime.

  *Rationale:* ADR 014 ships one bundle. The prompt hash must also be derivable by reading source
  (`source-profile.ts:165`). Pi's own skill loader lives in `pi-coding-agent`, finds skills at
  runtime and assumes a file-read tool.
- **D3 — The harness force-loads skills; the model does not choose.** The trigger is today's: the
  first `get_security_schema` or `query_security_data` use of a source, through `onUse`
  (`source-routing.ts:30`).

  *Rationale:* measured non-activation of 40–56% for skills the model is meant to pick up itself.
  Comparability. ADR 005 §3's five tools.
- **D4 — Named sections, not appended text.** Each loaded skill is one Pi system-message section
  named `skill:<name>`, holding `<skill name="<name>">…</skill>`.
  - A skill two sources share is sent once.
  - Whether a skill is already loaded is read from the transcript, which retires the
    `pendingGuidance`/`injectedGuidance` sets at `harness.ts:187-188`.
  - The `memory:` prefix is reserved for later and not built.

  *Rationale:* sections can be replaced or withdrawn by name (`null`). Appended `content` can never
  be withdrawn. Memory will need exactly that seam.
- **D5 — Three skills, composed by the source profile.**
  - `kql-investigation` is shared and holds the rules G2 adds, plus today's shared rules: the
    decision axes, schema-first and aggregate naming.
  - `sentinel-query` and `defender-query` hold the source facts: time column, row cap, lookback,
    the error contract, and the `AlertInfo`/`AlertEvidence` shape.

  The profile's `queryGuidance: string` becomes `skills: readonly SkillRef[]`. Parameters use
  `{{name}}` placeholders, filled from the profile (Defender's `{{maxRows}}`). An unfilled or
  unknown placeholder fails at start.
- **D6 — The hash covers rendered text.** `computePromptHash` hashes, per source, the trigger tools and
  each skill's rendered section text, wrapper included. This replaces `queryGuidance`. It also
  hashes, unconditionally, every coverage template and constant:
  - the `<table_coverage>` lines;
  - the `get_security_schema` state lines;
  - Defender's 30-day retention constant.

  A later edit to any of them therefore moves the key. The operator's settings are covered by
  `config` (D14).
  `INSTRUCTIONS_LABEL` is bumped. Pi's own wrapper around a mid-conversation section (`Updated
  system prompt section …`) is Pi's text. Only the Pi version in the key covers it, and AC2 asserts
  it in the provider payload.
- **D7 — Coverage is an optional connector operation.**
  - The signature is `getCoverage(pruneAfter?): Promise<SourceCoverage>`, on `SecurityDataSource`.
  - Each connector writes its own fixed KQL or calls its own metadata endpoint.
  - The harness never assembles KQL and never branches on source kind.
  - A source without the operation, such as ADR 010 §6's non-KQL fixture, reports `unsupported`
    and behaves as today.
  - Like Defender's `getSchema` (`defender.ts:437`), coverage calls are not the agent's `query()`,
    so ADR 015's refusal list does not apply to them. Their KQL is a connector template. The only
    values interpolated into it are table and column names from the source's own metadata, and each
    is checked against a Kusto identifier pattern first. A name that fails the check is left out of
    the query and stays `available` (D9).
- **D8 — Three states, defined per source.**
  - `available`: anything not proven `empty` or `inaccessible`.
  - `empty`: by default, no rows at all anywhere the agent could reach. With D10's threshold set,
    no rows newer than the threshold. Per source:
    - **Defender:** one leg per table that reports `count` of `take 1`, ~~filtered to
      `min(threshold, 30 d)`. Retention is a hard 30 days, so "no rows at all" means none in
      30 days.~~ → 2026-12-15, §12 A1: unfiltered by default; filtered to `min(threshold, 30 d)`
      only when a threshold is set, and only on tables with a `Timestamp` column.
    - **Azure:** a table is a *candidate* when `Usage` has no record of it newer than the cutoff.
      The cutoff is the threshold when one is set, and otherwise the whole span `Usage` covers.
      **`Usage` alone never prunes a table.** Every candidate is confirmed directly:
      - with no threshold, by a time-unbounded `take 1` leg;
      - with a threshold, by a `take 1` leg filtered to rows newer than the cutoff on the table's
        `timespanColumn`.

      A candidate with no `timespanColumn` can still be confirmed as holding no rows at all, but is
      never pruned by age. If Phase 0b finds per-table retention in `/metadata`, confirmation may be
      skipped where `Usage`'s span covers it; otherwise it is unconditional. The agent's queries
      carry no time bound, so an unconfirmed candidate may still hold rows the agent can read.
    - **Mock Sentinel:** a count inside the Kusto Emulator.

    **Every leg returns a row whether or not the table has data.** The shape is
    `T | … | take 1 | count | extend Table = "T"`. A table is `empty` only when its own leg reports
    0. A leg that is missing, because `isfuzzy` dropped it or its batch failed, leaves the table
    `available` (D9).
  - `inaccessible`:
    - Defender: a candidate table that did not resolve. Missing and unlicensed tables are
      indistinguishable there and are reported as one state, "not queryable in this tenant".
    - Azure: ~~a table the metadata response's permissions deny.~~ → §12 A5: none; `/metadata`
      carries no deny list.

  A table absent from the source's inventory stays as today: unlisted, with the unknown-table error
  from G6. With the flag on, an `inaccessible` name is the exception: `get_security_schema` returns
  "not queryable in this tenant" for it, without columns and without the unknown-table error. Turn 0
  has just printed that name.
- **D9 — Uncertainty errs toward showing.** Any state coverage could not establish is `available`.
  A false "empty" hides evidence. A false "available" only costs a query.
- **D10 — The empty threshold is configurable.** `INVESTIGATOR_SCHEMA_PRUNE_AFTER` takes an ISO
  8601 duration, such as `P90D`.
  - *Unset (default):* only tables with no rows at all are pruned.
  - *Set:* a table whose newest row is older than the duration is also pruned.

  Guards on a set threshold:
  - A table with no usable time column is never pruned by age: Azure without `timespanColumn`,
    Defender without `Timestamp`, Mock without a `datetime` column.
  - The age prune is skipped for an investigation when the alert's time is older than the
    threshold, as with a re-run or `--alert`. The alert's time is `startTimeUtc ?? timeGenerated`.
    It is also skipped when neither field is present.
  - Each skip is recorded (D15: `agePrune`).

  The threshold is measured from now, not from the alert. In the unattended watch loop, alerts are
  minutes old, so the two agree. For an old alert the guard turns the age prune off rather than
  approximating it.
- **D11 — Turn-0 shape when the flag is on.** `<available_tables source>` lists only the
  `available` tables, as today one name per line. It is followed by
  `<table_coverage source="…">` with up to two lines, each omitted when empty. When both are
  omitted, the block is omitted too:

  ```text
  Not queryable in this tenant: C, D
  N further tables hold no rows; get_security_schema still describes them.
  ```

  With D10's threshold set, the second line reads "hold no rows newer than <duration>".

  `get_security_schema` appends one line per requested table that is not `available`, stating its
  state. With the flag off, turn 0 and the successful tool output are byte-identical to today's.
  `sanitiseAnalystContext` strips `<table_coverage>` as it strips `<available_tables>` today
  (`context.ts:95`).
- **D12 — The cache lives in the connector instance, with one lifetime per underlying call.** A
  fact is always derived from the same cached response as the facts it pairs with.

  | Call | Facts derived from it | Lifetime |
  |---|---|---|
  | Inventory (Azure `/metadata`, Defender `getschema` union) | tables, columns, inaccessible | 6 h |
  | Empty check (Azure `Usage` plus confirmation, Defender `take 1` union, Mock `/coverage`) | empty | 1 h |

  An investigation inside both lifetimes makes no coverage call.

  Concurrent requests share one in-flight call, and failures are never cached. This also ends the
  Azure metadata cache that never expires (`azure.ts:352`) and the Defender schema re-fetch on
  every alert (`harness.ts:172`).
- **D13 — Failure never blocks.** Any coverage error, 429 or timeout gives today's full name list
  for that source and records `failed`.
  - **The budget bounds the wait, not the work.** It is 20 seconds per source. When it elapses,
    the investigation proceeds without coverage, while the shared in-flight call runs on and fills
    the cache for the next investigation.
  - **A failure backs off.** A failed call is not cached, and it is not re-issued for 5 minutes, so
    a 429 is never answered with a full re-confirmation.
- **D14 — Settings.** `INVESTIGATOR_SCHEMA_COVERAGE` defaults to off, and
  `INVESTIGATOR_SCHEMA_PRUNE_AFTER` defaults to unset.
  - Both are read in `apps/investigator/src/env.ts` and `apps/console/src/env.ts`, and both are
    written into `init`'s template.
  - They are recorded as `config.schemaCoverage: boolean` and `config.schemaPruneAfter?: string`.
    ADR 008 hashes `config` whole, so both become condition axes without further code.
- **D15 — Counters, not content, on the per-alert result.** `InvestigationResult` gains
  `schemaCoverage: { [sourceId]: { outcome: "applied" | "failed" | "off" | "unsupported", agePrune?: "applied" | "skipped", available, empty, inaccessible } }`.
  - **Not on `config`.** The condition key hashes `config` whole (`scripts/evaluate/condition.ts`),
    so per-alert counters there would fragment every cell.
  - **`ConditionFields` gains `schemaCoverage`** (`off`, `on`, or `on/<duration>`), so `--compare`
    shows the axis.
  - **`agePrune` says whether the threshold was used.** On `failed` or `unsupported` no prune
    happened, so a set threshold records `skipped` there whatever the alert's age; `outcome` says
    why. (Clarified 2026-12-17 after the build review: it had recorded `applied`.)
  - **Failed draws are reported, not mixed in.** A flag-on draw whose coverage `failed` saw
    flag-off context. `evaluate` counts such draws per cell and leaves them out of the cell's
    scores.
- **D16 — One hash move, one condition, and the benchmark runs on the release candidate.**
  - **Phase 1 lands everything that changes the agent's view:**
    - D20's repairs;
    - the skills;
    - D6's hash change, including the coverage templates;
    - the D20 repair constants (the `Columns of` template and its ordering) in `computePromptHash`;
    - the `config.schemaCoverage` and `config.schemaPruneAfter` fields, recorded from Phase 1 on.
  - **Phase 2 adds behaviour only behind the flag.** Its exit checks that `computePromptHash()` and
    a flag-off `conditionOf` equal Phase 1's (AC10). If they do not, the hash change is re-done and
    re-recorded before any benchmark run.
  - **The benchmark (Phase 3) runs at Phase 2's head,** so arm B is the release candidate. The
    release is tagged after it.
- **D17 — ADR 016** records D2–D4 (skills mechanism), D7–D9 (coverage boundary) and D20 (tool repairs).
- **D18 — Query outcomes are classified and counted.**
  - **What is classified.** The classifier reads the engine's message *before* D20's appended text
    (in traces, it strips the `Columns of` suffix), plus the query text. It extracts the name from
    `named '…'`.
  - **The classes.** Pilot counts were checked against the 46 captured cases (106 occurrences):

    | Class | Rule | Pilot |
    |---|---|---|
    | `ok` | rows returned | |
    | `zero_rows` | zero rows, or an aggregate without `by` returning one row of zeros | 73 + 18 post-overlay |
    | `truncated` | connector truncation or the result-size budget fired | 12 post-overlay |
    | `no_time_column` | "Failed to resolve (scalar / column or scalar / table or column) expression named 'X'" with X = `TimeGenerated` or `Timestamp` | 41 |
    | `unknown_column` | the same message, with any other identifier X that is not the query's leading table | 29 |
    | `unknown_table` | the same message, with X equal to the query's leading table | 1 |
    | `wildcard_argument` | `SEM0206`, or "Missing expression", where the query uses `*` as an argument (`tostring(*)`, `where * …`, `project …, *`) | 27 |
    | `reserved_word` | "needs to be bracketed", or "could not be parsed at '<keyword>'" | 4 |
    | `syntax` | any other parse error, or a resolve message whose X is not an identifier (e.g. `count()`) | 0 |
    | `tool_argument` | today's source-routing rejection, or Pi's "Validation failed for tool" | 4 |
    | `refused` | an ADR 015 or control-command refusal | 0 |
    | `timeout` | aborted or timed out (`unreachable` with status 0) | 0 |
    | `throttled` | `rate_limited` or 429 | 0 |
    | `other` | anything else, including unrecognised Azure wording (§10 Q7) | 0 |

    The failure classes sum to 106. `zero_rows` and `truncated` are tracked but not failures.
  - **Old traces.** The trace reader accepts the pre-`574f66c` argument name `kql` as well as
    `query`.
  - **Where it is recorded.** Counts go on `InvestigationResult.queryOutcomes`. These are counters,
    not content (ADR 008), and they sit outside `config`. The agent never sees the classification.
  - **Traces.** `scripts/query-outcomes.ts` applies the same classifier to traces, and computes G7's
    failing-turn and follow-up outcome.
- **D19 — The benchmark protocol, set before the comparison runs.**
  - **Arms.** Arm A is the commit tagged `bench/pre-skills`, which is today's `main`. Arm B is
    Phase 2's head (D16). Coverage is off in both. The arms run **interleaved**: alert by alert,
    draw by draw, A then B, in one session, so neither arm sees a different calendar or quota
    state.
  - **Held fixed.** The provider, model, thinking level, limits, corpus and
    `INVESTIGATOR_TRACE=true`.
  - **Two benches:**
    - the lab: the 14 scored scenarios' starting alerts;
    - Defender: a fixed list of live alerts younger than 30 days, replayed with `--alert`. The pilot
      alerts have all aged out, so the list is new. It is chosen before either arm runs.
  - **Unit and outcome.** The unit is the alert or scenario, and repeated draws only reduce noise
    within one.
    - **Primary,** for the column repair: G7's per-alert success share after a failing turn.
    - **Reported:** failed queries per investigation (pilot baseline 1.33, SD 1.23), the
      failed-query rate, and every class.
  - **Run count: a budget, not a computed requirement.** No effect size has been chosen, so no
    power calculation sets the count.
    - Before either arm runs, the user fixes K draws per alert, and both arms use it.
    - The list size and K are chosen so the expected number of informative alerts reaches G7's
      minimum of 8. The pilot rate is about 13 failing calls per 15 investigations; the pilot
      traces give the failing-turn rate in Phase 0a.
    - The script also reports the smallest effect that K could detect, using the follow-up
      variance measured on the pilot traces in Phase 0a, so a null result is read correctly.
    - **Alerts must be younger than 30 days in both arms.** Otherwise about half of the zero-row
      results are expired data, and the arms differ by calendar rather than by code.
  - **The test.** An exact one-sided sign-flip permutation test on the per-alert differences, at
    α = 0.05. Harm uses the same procedure per failure class, plus lab per-scenario accuracy, with
    Holm correction across all harm tests on both benches.
  - **Pre-registration.** The alert list, K, and the outcome definitions are committed into §6
    before either arm runs. No draws are added after results are seen.
  - **Content revisions after the benchmark** are written from the failure classes and never answer
    one scenario (AC4). A revised arm B is re-run in full on fresh draws, interleaved with arm A,
    before it counts.
- **D20 — Tool-level repairs, appended and never rewritten.**
  - **Unknown columns.** When the classifier says `unknown_column` or `no_time_column`,
    `query_security_data` throws the connector's message unchanged, then appends
    `Columns of <table>: …`.
    - **The list.** Every real column from the cached schema, closest to the unresolved name first
      by edit distance. There is no cap: Defender's widest tables are about 100 columns, a few
      hundred tokens.
    - **The table** is the query's leading table, found by a statement-aware rule in
      `packages/sentinel-client/src/query-text.ts`. It skips `let …;` statements and comments. The
      console's line-based rule in `apps/console/src/view/activity.ts` may adopt it later; nothing
      here depends on the console.
    - **No list** when no table can be identified, or when the name is not an identifier (such as
      `count()`).
  - **Unknown table names in `get_security_schema`:** the five closest names (G6).
  - **`source` on both security tools:** a TypeBox enum of the active source ids. → 2026-12-16,
    §12 A4: only when more than one source is active; with one, neither tool has `source`.
    - The parameter's description also lists the ids. Pi 1.1's validation error ("must be equal to
      one of the allowed values") does not name them.
    - The description is part of the tool schema, so it is hashed.
  - **Hashed.** The repair template, its ordering rule and the five-name limit are hashed by
    `computePromptHash` (D16).
  - **How this squares with `AGENTS.md` §10.** §10's "errors propagate untouched" still holds: the
    native diagnostic is never edited. Schema names are facts the source reported, not
    interpretation. Phase 1 amends §10's paragraph and the comment at
    `query-security-data.ts:94-101` to say so, and ADR 016 §6 records it.

- **D21 — A retention notice when the alert predates the data.**
  - **When it fires.** With coverage on, a source whose retention is known gets one line in its
    `<table_coverage>` block if the alert's time (`startTimeUtc ?? timeGenerated`) is older than
    that retention when the investigation starts.
  - **The wording:** "This alert is older than this source's <N>-day retention; its telemetry may
    already have expired."
  - **Where retention is known.** Defender's is a hard 30 days. Azure's is known only if Phase 0b
    finds per-table retention in `/metadata`. Otherwise Azure gets no notice.
  - **What it does not do.** It never blocks the investigation and never removes a table: an
    analyst can still have a reason to look.
  - **It needs no coverage call.** It renders with the flag on even when coverage `failed`.
  - **Recorded.** The notice is counted in D15 as `retentionNotice: true`, and its template is
    hashed under D6.

### 4.2 Assumptions (load-bearing)

- **A1** — Removing about 820 empty table names from turn 0 reduces queries against empty tables
  and does not hide evidence the agent needed. *Tested by AC6 and §6.*
- **A2** — The pilot's failure mix carries over to arm A at a fixed model. The pilot mixes
  overlay versions, models and dates. *Checked when arm A's classes come in; a different mix is
  recorded, and the pre-registered rules stand unchanged.*
- **A4** — Appending real columns to an unknown-column error makes the next call succeed more often
  than arm A, with the follow-up defined in G7. ~~*Measured in Phase 3.*~~ → Not measured: §12 A2
  dropped the Defender bench. AC22's replay is the evidence that the appended list holds the
  meant column.
- **A3** — In the Training Lab, every table holds data. With the default threshold, flag-on turn 0
  is therefore identical to flag-off, and the lab cannot measure coverage at all. Its value is
  shown live only.
  - **A threshold does change lab turn 0.** Lab eras span 2019 to 2026, so any realistic threshold
    prunes tables that hold scored evidence. Scored runs must not set one.
  - **Rendering is proven another way:** by AC15 against a scripted source.

### 4.3 Design details

**Skill content (G2).** The drafts are in Appendix A, each rule tagged with its evidence.
- **The content barely changes.** It is today's overlay text, split across three files, plus three
  additions:
  - the `first` keyword, observed in the pilot in two units;
  - cut results: a result over the size budget keeps only its first rows, so aggregate or project
    first, and re-ask more narrowly instead of reading on. This keeps context from bloating. It
    rests on the pilot's 12 cut results and the early token-limit failures;
  - reading empty results, supported by the pilot's zero-row breakdown (§1) and arXiv
    2610.10608.

  So arm B's difference from arm A is mainly D20's tool repairs, and the benchmark measures them
  together.
- **Not added:** a "never invent columns, Defender differs from your memory" rule. The pilot shows
  the existing rule did not hold in 12 of 13 cases, and a published study saw such a rule make
  column errors more frequent. D20 answers this instead.
- **Held-back candidates,** added only when arm A or arm B traces show the kind in at least two
  units:
  - join kind and cardinality;
  - snapshot de-duplication;
  - stable identifiers;
  - case-sensitive operators;
  - `has`/`contains`;
  - dynamic columns.
- **Length:** `kql-investigation` stays under 350 words. The source skills keep today's text: about
  80 words for Sentinel and 310 for Defender.

**Coverage per connector.**

| Connector | Inventory | Inaccessible | Empty |
|---|---|---|---|
| Azure | `/metadata` (already called) | ~~`permissions` deny list (F4)~~ → none (§12 A5) | `Usage` by `DataType` for candidates, confirmed by batched time-unbounded `take 1` legs when F3 requires it; with a threshold, `max(timespanColumn)` per candidate |
| Defender | the existing `getschema` union | candidates minus resolved | one `isfuzzy` union of `take 1` legs ~~over `min(threshold, 30 d)`~~ → unfiltered, or over `min(threshold, 30 d)` with a threshold (§12 A1) |
| Mock Sentinel | `/schema` | none | new `GET /coverage[?pruneAfter=]` |

Mock Sentinel computes coverage inside the Kusto Emulator. Its route joins the public contract in
`packages/contracts`, and the internal-table block is preserved: no wildcard union.

**Legacy removal.** These go:
- `query-instructions.ts` and its test;
- `SecuritySourceProfile.queryGuidance`;
- the two guidance sets in the harness;
- the `content` injection at `harness.ts:249`.

`harness.test.ts:105-108` and `:259-262` assert the old strings and are rewritten for sections.

### 4.4 Platform facts

- **F7 — The test environment is provided outside this PRD.** It is a NixOS environment with a
  Docker daemon for the x86_64 Kusto Emulator, a model provider key, and read-only Azure workspace
  and Defender credentials. Write permissions for publishing must be absent and `PUBLISH_FINDINGS`
  off. Secrets are delivered there and never enter the repository, and run data stays in ignored
  paths (`.data/`, `/runs/`). ~~*Unverified until provisioned.*~~ *Verified 2026-12-17:* every
  `integration` and `live` criterion ran in it. The Azure identity is the Defender app
  registration, holding `Log Analytics Reader` on the workspace (§12 A5).

- **F1 — Bun text import, bundling and YAML.** *Verified 2026-12-15.*
  - Bun 1.3.13 imports a `.md` file with `with { type: "text" }`.
  - `bun build --target bun` inlines it, and the bundle runs from another directory.
  - `Bun.YAML.parse` reads the frontmatter.

  Probe: the scratchpad `bunprobe/`. The `tsc` side needs a `*.md` module declaration.
- **F2 — Pi 1.1 named sections.** *Verified 2026-12-15* at the type and documentation level:
  `pi-ai@1.1.0` `dist/types.d.ts:343-368`. Later messages replace sections by name, `null` removes
  one, and providers without mid-conversation system messages rebuild the leading one. Runtime
  replay is proven by AC1.
- **F3 — The Azure `Usage` table names every table that ingested data within the span `Usage`
  covers,** including non-billable tables, keyed by table name in `DataType`. That span can be
  shorter than a table's retention, which is why D8 confirms candidates. *Unverified* — AC6 and
  AC12 depend on it. Phase 0b.
  **Measured 2026-12-17, Phase 0b's Azure half, one workspace — `Verified`, with one exception:**
  - `/metadata` listed 859 tables. `Usage` spanned 90 days, the retention every table has here, and
    named 19 of them, each of which holds rows.
  - **`Usage` does not name itself,** though it holds rows. Pruned on `Usage` alone, it would have
    been hidden; D8's confirmation kept it.
  - **Confirmation, cold:** the other 840 candidates as time-unbounded `take 1` legs took 1.1 s in
    one query, 2.2 s in batches of 200 four at a time, and 3.7 s in batches of 100. Every leg
    answered and none failed. No candidate other than `Usage` held a row.
  - **With a threshold:** all 859 tables as legs filtered on `timespanColumn` took 4.4 s at `P30D`
    and 4.9 s at `P14D`, batches of 200 run one after another. Both inside D13's 20-second bar.
  - **Basic plan:** every table here is on the Analytics plan, so a Basic-plan leg was not
    measured. A batch it failed would leave only that batch's tables `available` (D9).
- **F4 — The Azure `/metadata` response carries a per-table `timespanColumn` and a `permissions`
- **F4 — The Azure `/metadata` response carries a per-table `timespanColumn` and a `permissions`
  deny list,** today discarded at `azure.ts:41-55`. *Unverified* — AC6 depends on it. Phase 0b.
  **Measured 2026-12-17, Phase 0b's Azure half, one workspace — half falsified:**
  - **`timespanColumn` is there:** on all 859 tables, `TimeGenerated` on every one.
  - **No `permissions` member and no per-table retention.** The response has `tables`,
    `tableGroups` and `workspaces` only, for an identity holding `Log Analytics Reader` on the whole
    workspace.
  - **The replacement (§12 A5):** Azure reports no `inaccessible` table, since a table the identity
    may not read is one `/metadata` does not list. As D21 already provides, Azure gets no retention
    notice.
- **F5 — Defender silently drops unresolvable legs inside `union isfuzzy=true`.** *Verified*
  through PRD-8's live probe and `getSchema` in production since then. Measured again 2026-12-15:
  the 41-leg union resolved 35 tables and dropped 6 without failing.
- **F6 — Defender coverage fits the quota.** A union of up to 41 legs (`ADVANCED_HUNTING_TABLES`,
  `defender.ts:83-125`), once per hour, fits the tenant CPU quota without throttling a watch
  loop. *Unverified* — AC7 depends on it. Phase 0b.
  **Measured 2026-12-15, Phase 0b's Defender half, one tenant:** the 41-leg `getschema` union
  answered in 4.6 s and 3.6 s, the 41-leg `take 1 | count` union in 8.9 s and 6.7 s, all HTTP 200
  with no throttling; Graph returned no quota headers, so the remaining allowance cannot be read
  from a response. Inside D13's 20-second budget on this tenant; whether an hourly cadence
  throttles a busy tenant's watch loop is still unmeasured (AC7).
  `docs/research-defender-api.md` (45 calls/min, 3 min, 50 MB) and Microsoft's current pages
  (10 min, 64 MB) disagree on the limits.

## 5. Phasing

**Phase 0a — Classifier, pilot and pre-registration.**
- D18's classifier, `queryOutcomes`, the statement-aware leading-table rule, and
  `scripts/query-outcomes.ts`, tested on the captured cases in `.data/` (AC17);
- classify the pilot traces in the test environment, and confirm the totals match §1;
- measure from the pilot: the failing-turn rate per investigation, and the follow-up success and
  its variance;
- choose the Defender alert list (all under 30 days old), the lab draws and K;
- commit the pre-registration into §6, and tag `bench/pre-skills` at today's `main`.

*Exit:* AC17 green, and §6's pre-registration committed.

**Phase 0b — Live probe.** Against the live Azure workspace and the Defender tenant
`probe:defender` already uses:
- compare the `Usage`-derived empty set with a direct **time-unbounded** `take 1` on every table
  `Usage` calls empty (F3);
- measure the span `Usage` covers against each table's retention;
- time and cost the batched confirmation over the roughly 820 candidates, cold, at the chosen batch
  size and concurrency;
- check whether `/metadata` carries per-table retention;
- run one Basic-plan table as a leg, to see whether it fails its batch or is dropped;
- dump the metadata fields F4 needs;
- time the Defender 41-leg unions twice in a row and record quota headers (F6).

Results go into §4.4.

*Exit:* F3, F4 and F6 are `Verified`, or the falsified one is escalated with a replacement.
**The bar: cold Azure confirmation completes inside D13's 20-second budget.** Otherwise a one-shot
`investigate` never applies coverage. Missing the bar is an escalation, not a quiet redesign,
because D8 forbids pruning on `Usage` alone.

**Phase 1 — Skills, tool repairs and the one hash move.**
- the three `SKILL.md` files, the manifest and frontmatter validation;
- profile `skills` lists, section injection, and the hash change (D6, D16);
- D20's repairs, the `source` enum with its description, and the `AGENTS.md` §10 amendment;
- the `config.schemaCoverage` and `config.schemaPruneAfter` fields;
- legacy removal;
- the leak guard (AC4, a test under `scripts/`) and the engine-claim test (AC14).

*Exit:* AC1–AC4, AC11, AC14 and AC20–AC22 green, `bun run check` green, and the new prompt hash
recorded here.

**Phase 2 — Coverage.**
- the contract;
- the three connector implementations with their caches;
- the Mock Sentinel `/coverage` route;
- the flag through both env files and `init`'s template;
- the turn-0 and tool-output rendering;
- the result counters and `evaluate`'s condition field;
- `failed`-draw handling.

*Exit:* AC5, AC8–AC10, AC13, AC15, AC16 and AC23 green, `bun run check` green, and the prompt hash
and flag-off condition key unchanged from Phase 1 (AC10).

**Phase 3 — Benchmark.** Arms A and B interleaved on both benches per D19, in the test
environment.

*Exit:* AC18 recorded in §6 with the G7 verdict: ship, ship as low-risk, or do not ship the column
repair. Bug-fix classes are at or near zero in arm B.

**Phase 4 — Live coverage proof.** Flag-on investigations against the live workspace and the
Defender tenant, with the live criteria proven on their output.

*Exit:* AC6, AC7 and AC12 green, AC19 (Defender, per §12 A4) and AC24 green, plus the §6 live
numbers. AC19's Azure half stays dropped (§12 A3).

## 6. Success criteria / Metrics

**Pilot (maintainer, 2026-12-15, 64 traces, mixed models and overlay versions).**

| | All | After the current overlay |
|---|---|---|
| `query_security_data` calls | 741 | 167 |
| Failed | 106 (14%) | 20 (12%) |
| Failed per investigation | 1.79 before the overlay (48 investigations) | 1.33, SD 1.23 (15 investigations) |
| Zero-row successes | not recorded | 73 of 147: 40 expired, 19 empty table, 8 undetermined, 4 wrong table, 2 clean |
| Truncated successes | not recorded | 12 |
| Aggregate rows of zeros | not recorded | 18 |
| Next-call recovery after a failure | 75 of 106, pooled over classes | G7's follow-up measured in Phase 0a |

**Pre-registration.** Completed in Phase 0a and committed before either arm runs.

| Item | Defender bench (primary) | Lab bench (harm only) |
|---|---|---|
| Units | ~~*alert list pending: alerts under 30 days old*~~ not run (§12 A2) | the 14 scored scenarios |
| Baseline (failed per investigation) | 1.33, SD 1.23 (pilot, mixed sources) | arm A's own: 1.90 in the re-run |
| Primary outcome | G7: follow-up success after a failing turn, per alert | none |
| Minimum informative alerts | **8**; one extension on shortfall, then "inconclusive" | n/a |
| K draws per alert (user's budget) | ~~*pending*~~ not run (§12 A2) | 3 |
| Smallest effect K can detect (reported, not a bar) | ~~*pending*~~ not run (§12 A2) | n/a |
| Harm correction | Holm, across all harm tests on both benches | same |
| Primary test | one-sided sign-flip permutation, α = 0.05; no effect-size threshold | none |
| Harm tests | per class | per class; per-scenario accuracy |

The Defender column is not run: §12 A2 replaced its comparison with "ship as low-risk".

**Lab harm check — pre-registered 2026-12-15, before either arm ran.** The user's instruction was
"Run it", with K = 3 as proposed in chat.
- **Arms.**
  - **A** is `bench/pre-skills`, a local tag on `main` at `fbcacac`.
  - **B** is this branch, run with `INVESTIGATOR_SCHEMA_COVERAGE=false`.
  - Each arm runs from its own checkout through `bun run investigate --alert <id>`, with its own
    runs and trace directories under `.data/bench-prd13/`.
- **Units.** The 14 scenarios in `fixtures/benchmark-map.generated.json`, each by its starting
  alert, in that file's order.
- **K = 3** draws per scenario per arm, so 84 investigations. No draws are added after results are
  seen.
- **Interleaving.**
  - The draw is the outer loop and the scenario the inner one; A runs, then B, for each pair.
  - Two lanes run at once: scenarios 1–7 and 8–14.
  - Both arms hit one Mock Sentinel at `localhost:8787`, over the corpus as bootstrapped.
- **Held fixed** in both arms:
  - `openai/gpt-5.6-luna`, thinking `medium`, 50 turns, a 600 s timeout;
  - `INVESTIGATOR_TRACE=true`, and the `.env` web-search setting.
- **Harm tests.** Each test is one-sided: it asks whether B is worse. Each uses the exact sign-flip
  permutation test (`signFlipPValue`) on the 14 per-scenario differences, B − A.
  - **Accuracy.** The per-scenario cell score from `bun run evaluate --runs <arm dir>`: the Brier
    score, with failed draws at the base rate as `evaluate` scores them.
  - **Per failure class.** Mean count per investigation, per scenario, for every failure class
    observed at least once in either arm. A class seen in neither arm is reported and not tested.
  - **Holm correction** runs across this whole family at α = 0.05. AC18's harm clause holds when no
    corrected test is significant.
- **"Lower in B".** The `tool_argument` and `reserved_word` clause is read on totals over all draws:
  B's total must be strictly below A's. The sign-flip p is reported, not gated. If A's total is 0,
  the clause is reported as untestable rather than passed.
- **Reported only:**
  - failed queries per investigation and the failed-query rate;
  - `zero_rows` and `truncated` per investigation;
  - turns, query calls and cost per investigation;
  - band accuracy;
  - failed or timed-out draws.

**Lab harm check — result, 2026-12-16.** All 84 investigations completed, none failed, at a cost
of $0.67. A first attempt on 2026-12-15 stopped after 7 runs when the OpenAI account ran out of
credits. Its runs are kept in `.data/bench-prd13-aborted-no-credits/` and are not counted; the
whole plan was re-run from the start. Command:
`bun scripts/harm-check.ts .data/bench-prd13-run1/arm-a .data/bench-prd13-run1/arm-b` (moved there from `.data/bench-prd13/` when §12 A4 re-ran the check).

| | Arm A (`main`) | Arm B (this branch) |
|---|---|---|
| Brier, mean cell score (lower is better) | 0.119 | 0.108 |
| Band accuracy | 9/14 | 9/14 |
| Query calls per investigation | 11.52 | 13.02 |
| Failed per investigation (rate) | 1.88 (16.3%) | 2.48 (19.0%) |
| `zero_rows` / `truncated` per investigation | 1.21 / 0.07 | 1.26 / 0.10 |
| Turns per investigation; total cost | 5.81; $0.33 | 5.60; $0.34 |
| `tool_argument` | 8 | **33** |
| `reserved_word` | 8 | 0 |
| `unknown_column` / `unknown_table` | 9 / 1 | 16 / 3 |
| `no_time_column` / `wildcard_argument` / `syntax` / `refused` | 22 / 17 / 13 / 1 | 23 / 15 / 14 / 0 |

- **Harm family:** 9 tests, Holm-corrected. **One is significant:** `tool_argument` per
  investigation, mean B − A +0.60, p 0.0015, Holm 0.013. The other eight tests have Holm-adjusted
  p of 0.89 or more. That includes accuracy (mean B − A −0.011, p 0.62) and `unknown_column`
  (+0.17, p 0.11, Holm 0.89).
- **AC18's harm clause therefore fails.**
- **"Lower in B":**
  - `reserved_word` is lower (8 → 0, p 0.06);
  - `tool_argument` is not (8 → 33).
- **What the `tool_argument` calls are** (all `query_security_data`):

  | Call | A | B |
  |---|---|---|
  | The whole query passed as `source`, with `query` left empty | 7 | 19 |
  | A table name passed as `source` | 1, which reached the resolver's "Unknown or inactive" error | 13, rejected by Pi's enum |
  | An extra `parameters` property | 0 | 2 |

  Every call with `source: "sentinel"` fails at the same rate in both arms: 71 engine errors each.
  The skill files never mention `source`. What changed for that argument is D20's StringEnum and its
  description, so the rise points there. That is an inference, not an ablation.
- **Per scenario.** Brier moved by more than 0.1 in three scenarios:
  - `ransomware-srv-dc01` got worse, 0.009 → 0.442;
  - `aws-jane-smith-readonly` improved, 0.578 → 0.216;
  - `aws-bob-jones-readonly` improved, 0.460 → 0.311.

  At K = 3, none of these differences is significant.

**Results.** From the lab re-run on the fixed build (§12 A4, below), the run AC18 is ticked on.
The Defender rows are not run: §12 A2 replaced that bench with "ship as low-risk".

| Measure | Arm A | Arm B | Verdict |
|---|---|---|---|
| ~~Next-call success after `unknown_column` (primary)~~ | | | not run (§12 A2) |
| Failed queries per investigation | 1.90 | 1.76 | reported only |
| Failed-query rate | 16.8% | 13.1% | reported only |
| Per class | `tool_argument` 10, `reserved_word` 14, `no_time_column` 20, `unknown_column` 12, `syntax` 7 | 0, 0, 30, 11, 14 | no class worse after Holm; both "lower in B" classes lower |
| `zero_rows` per investigation | 1.31 | 1.55 | reported only |
| `truncated` per investigation | 0.10 | 0.07 | reported only; result characters not computed |
| ~~Next-call recovery after `unknown_column` (A4)~~ | | | not run (§12 A2); AC22's replay instead |
| Lab verdict accuracy (Brier, lower is better) | 0.147 | 0.140 | not worse after Holm |
| Query calls, turns and cost | 11.31 calls, 5.50 turns, $0.31 | 13.45, 5.55, $0.34 | reported only |

**Live coverage (G8)** uses the same procedure, with alerts as units and coverage off vs on (on
Defender only: §12 A3 dropped the Azure half, §12 A4 reinstated Defender):
- turn-0 table-block tokens, against a baseline of 4,751 for both sources;
- failed and zero-row queries against `empty` or `inaccessible` tables, per investigation.

**Lab harm check — re-run on the fixed build (§12 A4), 2026-12-16.**
- **Run.** Arm B is `ef947ff`: one source, so no `source` argument. Prompt hash `9b3097c77036`,
  against arm A's `ce2165917d47`. Fresh draws under the pre-registration above, unchanged: all 84
  investigations completed, none failed, for $0.65.
- **Command:** `bun scripts/harm-check.ts .data/bench-prd13/arm-a .data/bench-prd13/arm-b`.

| | Arm A (`main`) | Arm B (`ef947ff`) |
|---|---|---|
| Brier, mean cell score (lower is better) | 0.147 | 0.140 |
| Band accuracy | 9/14 | 8/14 |
| Query calls per investigation | 11.31 | 13.45 |
| Failed per investigation (rate) | 1.90 (16.8%) | 1.76 (13.1%) |
| `zero_rows` / `truncated` per investigation | 1.31 / 0.10 | 1.55 / 0.07 |
| Turns per investigation; total cost | 5.50; $0.31 | 5.55; $0.34 |
| `tool_argument` | 10 | **0** |
| `reserved_word` | 14 | **0** |
| `no_time_column` / `unknown_column` / `unknown_table` | 20 / 12 / 2 | 30 / 11 / 1 |
| `wildcard_argument` / `syntax` | 15 / 7 | 18 / 14 |

- **Harm family:** 8 tests, Holm-corrected; **none is significant.** The smallest Holm-adjusted p
  values are:
  - `no_time_column`: mean B − A +0.24, p 0.10, Holm 0.81;
  - `syntax`: +0.17, p 0.13, Holm 0.88;
  - accuracy: mean B − A −0.007, p 0.67.

  **AC18's harm clause holds.**
- **"Lower in B" holds for both classes:**
  - `tool_argument` falls from 10 to 0;
  - `reserved_word` falls from 14 to 0;
  - each with p 0.016.
- **Arm A against the first run.** The same build and the same plan as run 1 gave Brier 0.147
  here and 0.119 there, and per-scenario cells moved by up to 0.76. At K = 3 that is the noise
  floor against which any single scenario must be read.

**Defender coverage comparison — pre-registered 2026-12-16, before either arm ran (§12 A4).** It
proves AC19 for Defender and reports AC24.
- **Build.** This branch at `ef947ff`, one checkout. The arms differ only in
  `INVESTIGATOR_SCHEMA_COVERAGE`: **OFF** is `false`, **ON** is `true`.
- **Units.** The 14 alerts that `alerts_v2` returned for the last year on 2026-12-16. They are
  frozen, together with the coverage check's table states, in
  `.data/bench-prd13-defender/snapshot.json`, which is live tenant data and is not committed.
  - The tables were 17 available, 18 empty and 6 inaccessible, the same as Phase 0b.
  - 13 alerts are older than 30 days. They cover 4 situations: 6 service-principal failures,
    6 ShiftBrowser alerts from one incident, a later ShiftBrowser alert, and an EICAR test.
- **K = 3** draws per alert per arm, so 84 investigations, in one lane because of advanced hunting's
  rate limits. The draw is the outer loop and the snapshot's alert order the inner one; OFF runs,
  then ON, for each pair. No draws are added after results are seen.
- **Held fixed** as in the lab check: `openai/gpt-5.6-luna`, thinking `medium`, 50 turns, a 600 s
  timeout, and `INVESTIGATOR_TRACE=true`.
- **AC19's measure.** Per investigation, the calls that failed or returned zero rows whose leading
  table is `empty` or `inaccessible` in the snapshot. The leading table comes from the
  statement-aware rule in `query-text.ts`.
  - **The test.** The alert is the unit; the exact one-sided sign-flip test asks whether ON is lower
    than OFF, at α = 0.05.
  - **Also gated:** no table the snapshot calls available is missing from any ON turn 0.
- **AC24's measure.** Zero-row calls per investigation over the 13 aged alerts, with the same test.
  Reported, not gated.
- **Reported only:**
  - the AC19 measure with the situation as the unit. Four units cannot reach p < 0.0625, so it
    is never a gate;
  - calls, failed calls and zero-row calls per investigation;
  - ON draws whose coverage did not apply, which are counted and left out.
- **Command:** `bun scripts/coverage-bench.ts --compare .data/bench-prd13-defender`.

**Defender coverage comparison — result, 2026-12-16.**
- **Run.** All 84 investigations completed, for $0.88. One ON draw's coverage did not answer
  within D13's 20-second budget, so it fell back to every table. That is 1 of 42, and it is left
  out as pre-registered.
- **Command:** `bun scripts/coverage-bench.ts --compare .data/bench-prd13-defender`.

| Per investigation | OFF | ON |
|---|---|---|
| Query calls | 14.26 | 12.51 |
| Zero-row calls | 6.50 | 4.90 |
| Failed calls | 0.55 | 1.32 |
| **Failed or zero-row calls on `empty` or `inaccessible` tables** | **3.12** | **0.00** |

- **AC19 (Defender) holds.**
  - Waste on empty or inaccessible tables falls from 3.12 to 0.00 per investigation, alert as
    unit, 14 alerts: one-sided p 0.0001.
  - No table the snapshot calls available is missing from any of the 41 scored ON turn 0s.
  - With the situation as the unit, all 4 fall: 2.51 → 0.00, p 0.0625, the smallest 4 units
    allow.
- **AC24.** Over the 13 aged alerts, zero-row calls fall from 6.69 to 4.90 per investigation,
  one-sided p 0.010. Reported, not gated.
  - **The drop is the hidden tables, not D21's notice** (corrected 2026-12-17 after the build
    review; it was first reported as the notice working). Split by the snapshot's table states:

    | Zero-row calls per investigation, 13 aged alerts | OFF | ON |
    |---|---|---|
    | On `empty` or `inaccessible` tables | 2.85 | 0.00 |
    | On tables that hold data | 3.69 | 4.90 (one-sided p 0.037, higher) |
    | No leading table resolved | 0.15 | 0.00 |

  - The notice was meant to cut zero-row calls into expired data on tables that hold it, and those
    rose. The design cannot isolate the notice: no arm had coverage on with the notice off.
  - Per §12 A6, this needs no further measurement. Aged alerts were a testing convenience, and the
    notice is the guard for the real world, where an alert past retention is the exception.
  - **Caveat on every p in this result:** the 14 alerts are 4 distinct situations repeated, so
    the alert-level p values overstate the evidence. The directions hold at the situation level.
- **Side effect, not gated.** Failed calls rise because `unknown_column` rises from 16 to 51.
  - Every one of the 51 is on a table that holds data. The biggest are `AlertInfo.IncidentId` (9)
    and `IdentityInfo.UserType` (6).
  - With the empty tables gone from the list, the model queries the tables that hold data more,
    and guesses columns there.
  - All 31 failing turns were followed by a successful call on the same table (G7's follow-up,
    31/31), with D20's column list appended.
  - So each of those failures costs one extra call. Waste overall still falls: failed plus
    zero-row calls go from 7.05 to 6.22 per investigation.

**Recorded in Phase 0a (2026-12-15)** — `scripts/query-outcomes.ts` over 60 of the 64 pilot traces
found on the maintainer's machine (`runs/traces/` and `.data/`; 4 are missing):
- **Totals:** 687 `query_security_data` calls, 100 failed (14.6%), 1.67 failed per investigation.
  By class: `no_time_column` 35, `unknown_column` 29, `wildcard_argument` 27, `reserved_word` 4,
  `tool_argument` 4, `unknown_table` 1, `syntax` 0, `other` 0 — §1's counts except 6 time-column
  failures, consistent with the missing traces. On the 46 captured cases
  (`.data/fixtures/query-errors.json`, 106 occurrences) the classifier reproduces D18's pilot
  column exactly.
- **G7 baseline:** 22 failing turns (0.37 per investigation), 4 abandoned; the follow-up succeeded
  in 17 of 18 (94%). Per alert over 13 alerts with a follow-up: SD 0.139. At the minimum of 8
  informative alerts the smallest detectable mean difference is about 0.17 (normal approximation,
  α 0.05 one-sided, 80% power) — larger than the 0.06 left below 100%, so G7's test is expected
  to read *inconclusive* on a pilot-like bench, which G7's pre-registered rules treat as "ship as
  low-risk".
- **AC22 on the pilot traces:** the same 9 replayable cases as Phase 1's local run (no lab case has
  a later successful query on the same table with its schema in the same trace).

**Recorded at Phase 1 exit (2026-12-15).**
- **Prompt hash** (`computePromptHash()`, keyed by the real source ids, as an artifact records it):
  Sentinel alone `5dfa16de57e6`, Defender alone `ce5d4ed35655`, Sentinel with Defender
  `6d3eeb3a9deb`. `INSTRUCTIONS_LABEL` is `soc-triage-v12-query-skills`. The profile-only form the
  tests pin moved from `1c005cb9a081` to `6c1ad4c4a457`. AC10's Phase 2 check compares against
  these.
- **AC22 replay**, over the 14 traces on the maintainer's machine under `.data/` (11 Defender, 3
  lab; not the 64-trace pilot): 9 unknown-column cases with a later successful query on the same
  table and a schema captured in the same run. The engine message was preserved and every column
  appended in all 9. A meant column could be paired in 2 of 9 (22%), at ranks 6 and 14; in the other
  7 the model's next query dropped the column rather than replacing it. To be re-run on the pilot
  traces when they are under `.data/`.

**Recorded at Phase 2 exit (2026-12-15).**
- **Unchanged from Phase 1, as AC10 requires:** prompt hash `5dfa16de57e6` (Sentinel alone) and
  the flag-off condition key `a34536` of a scripted Mock Sentinel run.
- **Built for Mock Sentinel and Defender. Azure reports `unsupported`** — today's behaviour — until
  Phase 0b's Azure half verifies F3 and F4, which its design rests on. None of Phase 2's criteria
  needs it; AC6 and AC12 do. → 2026-12-17: Phase 0b's Azure half ran (§4.4 F3, F4) and Azure
  coverage is built (§12 A5).

## 7. Observability

- **Trace.** With `INVESTIGATOR_TRACE=true`, the trace records each coverage call's duration,
  outcome and cache hit or miss per fact.
  - *Built 2026-12-17, after the build review found it missing.* With the flag on, each source
    gets one `schema_coverage` record:
    - D15's counters;
    - `durationMs`, how long the investigation waited;
    - `cache.inventory` and `cache.emptyCheck`, each `hit` or `miss` as the connector reports it;
    - `error` on a failure.

    The record is also narrated as one line. Callers of `executeRun`'s `onEvent` still receive
    only Pi's events.
- **Artifact.** The D15 counters let `evaluate` and the console tell `failed` from `off` without a
  trace.

## 8. Legacy removal checklist

- [x] `apps/investigator/src/query-instructions.ts` and `test/query-instructions.test.ts` deleted
- [x] `SecuritySourceProfile.queryGuidance` removed; no reader left
- [x] `pendingGuidance`/`injectedGuidance` gone from `harness.ts`
- [x] Azure metadata cache has a lifetime; no other never-expiring schema cache remains (AC13)

## 9. Acceptance criteria

- [x] **AC1** — Given an investigation over the fixture source with a scripted model, When the
      model first calls `get_security_schema`, Then the next provider request carries the sections
      `skill:kql-investigation` and `skill:sentinel-query` once each and no later request repeats
      them; and Given a run that uses only web tools, Then no `skill:` section is ever sent.
      _(test: integration, real Pi `Agent`, mocks the model stream)_
      _(evidence: apps/investigator/test/harness.test.ts:86, :139, :354 · bun test apps/investigator/test/harness.test.ts · 2026-12-15)_
- [x] **AC2** — Given `bun run build` output copied outside the repository, When it investigates one
      Mock Sentinel alert with a real model, Then the run artifact's `promptHash` equals the
      source tree's `computePromptHash()`. The provider payload, captured through pi-ai's
      `onPayload`, carries each skill's rendered section text exactly once.
      _(test: e2e, opt-in live model)_
      _(evidence: apps/investigator/test/integration/skills-e2e.test.ts:68, :120 · bun test apps/investigator/test/integration/skills-e2e.test.ts, lab up, openai/gpt-5.6-luna · 2026-12-15)_
- [x] **AC3** — Given any one-byte change to a skill file, a changed placeholder value or a changed
      trigger tool, When the prompt hash is computed, Then it changes; and Given a malformed
      frontmatter or an unfilled `{{placeholder}}`, When the investigator module loads, Then the
      process stops with an error naming the skill. _(test: unit)_
      _(evidence: apps/investigator/test/skills.test.ts:68–151 · bun test apps/investigator/test/skills.test.ts · 2026-12-15)_
- [x] **AC4** — Given every scored scenario in `fixtures/scenarios/`, When the skill texts are
      scanned, Then:
      - none contains a `keyEntities` value or a table named in any
        `discriminatingEvidence[].kql`;
      - no KQL line in a skill matches any scenario query line once string, number and
        identifier literals are replaced by placeholders.

      _(test: unit)_
      _(evidence: scripts/skill-leak.test.ts:84–136 · bun test scripts/skill-leak.test.ts · 2026-12-15)_
- [x] **AC5** — Given the Kusto Emulator loaded with lab data plus one empty table created by the
      test, When Mock Sentinel's coverage is requested with no threshold, Then the empty table is
      `empty`, every lab table is `available`, and `_CorpusManifest` appears nowhere. And Given a
      threshold shorter than a lab table's age, Then that table is `empty`. A lab table with no
      `datetime` column stays `available`. _(test: integration, Kusto Emulator)_
      _(evidence: apps/mock-sentinel/test/integration/coverage.test.ts:54–89 · bun test apps/mock-sentinel/test/integration/coverage.test.ts, Kusto Emulator · 2026-12-15)_
- [x] **AC6** — Given the live Azure workspace with the flag on, When one alert is investigated,
      Then:
      - turn 0's `<available_tables>` holds every table Phase 0b proved to hold rows, at any age;
      - no table is pruned that a time-unbounded `take 1` finds rows in;
      - the coverage block counts the rest;
      - `get_security_schema` on an empty table returns its columns plus the empty-state line;
      - the artifact records `outcome: "applied"` with counts matching the turn-0 block.

      _(test: live, Azure workspace)_
      _(evidence: apps/investigator/test/integration/coverage-azure.live.test.ts — one alert 27.9 days old, default run: 859 tables, the 20 a direct time-unbounded take 1 finds rows in all listed, 839 counted on the empty line, `applied` with available 20, empty 839, inaccessible 0; get_security_schema on an empty table gave its columns then the holds-no-rows line · AZURE_SENTINEL_LIVE_TEST=true INVESTIGATOR_LIVE_RUN_TEST=true bun test apps/investigator/test/integration/coverage-azure.live.test.ts, live Azure workspace, openai/gpt-5.6-luna · 2026-12-17)_
- [x] **AC7** — Given the live Defender tenant with the flag on, When one alert is investigated,
      Then:
      - every candidate table that did not resolve is named as not queryable;
      - no resolved table is named so;
      - the artifact records `applied`;
      - two investigations inside an hour issue one inventory call between them.

      _(test: live, Defender tenant)_
      _(evidence: apps/investigator/test/integration/coverage-defender.live.test.ts — the tenant's two oldest alerts past retention per §12 A3, one process: 35 resolved, 6 named not queryable, `applied` with `retentionNotice: true` on both, 1 inventory call · DEFENDER_LIVE_TEST=true INVESTIGATOR_LIVE_RUN_TEST=true bun test apps/investigator/test/integration/coverage-defender.live.test.ts, live Defender tenant, openai/gpt-5.6-luna · 2026-12-15)_
- [x] **AC8** — Given Mock Sentinel answering `/coverage` with 503 or timing out past the budget,
      When an investigation starts with the flag on, Then it proceeds with today's full table list,
      completes, and the artifact records `outcome: "failed"`.
      _(test: integration, real Mock Sentinel with the route forced to fail)_
      _(evidence: scripts/coverage-lab.test.ts:170 · bun test scripts/coverage-lab.test.ts, Kusto Emulator · 2026-12-15)_
- [x] **AC9** — Given a watch loop over Mock Sentinel investigating two alerts within an hour, When
      the second investigation starts, Then no coverage or schema request reaches Mock Sentinel.
      _(test: integration, Kusto Emulator)_ Expiry is AC13's job.
      _(evidence: scripts/coverage-lab.test.ts:203 · bun test scripts/coverage-lab.test.ts, Kusto Emulator · 2026-12-15)_
- [x] **AC10** — Given the flag off, When an investigation runs, Then:
      - turn 0 and successful `get_security_schema` output are byte-identical to a golden captured
        from the pre-PRD commit;
      - at Phase 2 exit, `computePromptHash()` and a flag-off `conditionOf` equal the values
        recorded at Phase 1 exit.

      And Given runs with the flag on and off, When `evaluate` groups them, Then:
      - they fall in different conditions;
      - `--compare` names `schemaCoverage` as the difference;
      - a flag-on draw with outcome `failed` is counted but left out of its cell's scores.

      _(test: unit)_
      _(evidence: scripts/coverage-condition.test.ts:133–258, golden captured from main fbcacac · bun test scripts/coverage-condition.test.ts · 2026-12-15)_
- [x] **AC11** — Given an unknown table name, When `get_security_schema` is called, Then the error
      lists at most five names, closest first, and never the full inventory. _(test: unit)_
      _(evidence: apps/investigator/test/repairs.test.ts:63–77 · bun test apps/investigator/test/repairs.test.ts · 2026-12-15)_
- [x] **AC12** — Given the live Azure workspace with `INVESTIGATOR_SCHEMA_PRUNE_AFTER=P30D`, When
      one alert is investigated, Then a table whose newest row is older than 30 days is counted on
      the "no rows newer than P30D" line, though the default run lists it. ~~And Given an alert older
      than 30 days, Then the age prune is skipped and that table is listed.~~ → §12 A5: And Given
      a threshold shorter than the alert's age, Then the age prune is skipped and that table is
      listed.
      _(test: live, Azure workspace)_
      _(evidence: apps/investigator/test/integration/coverage-azure.live.test.ts — same alert and process: at P30D `agePrune: applied`, Anomalies, whose newest row is older than 30 days, counted among 840 on the newer-than-P30D line while the default run listed it, every table with a recent row listed; at PT334H, shorter than the alert's age per §12 A5, `agePrune: skipped` and turn 0 identical to the default run, Anomalies listed · AZURE_SENTINEL_LIVE_TEST=true INVESTIGATOR_LIVE_RUN_TEST=true bun test apps/investigator/test/integration/coverage-azure.live.test.ts, live Azure workspace, openai/gpt-5.6-luna · 2026-12-17)_
- [x] **AC13** — Given a connector with cached coverage, When the clock (bun:test `setSystemTime`)
      passes each lifetime, Then:
      - the next request refetches;
      - a failed fetch is served neither from cache nor re-issued until its 5-minute backoff ends;
      - concurrent callers share one request;
      - on Defender, inventory and inaccessible always come from the same response;
      - a union response missing a table's leg leaves that table `available`, while a leg
        reporting 0 makes it `empty`.

      _(test: unit)_
      _(evidence: packages/sentinel-client/test/coverage.test.ts:82–241 · bun test packages/sentinel-client/test/coverage.test.ts · 2026-12-15)_
- [x] **AC14** — Given the Kusto Emulator, When each engine claim the skills or D8 rely on is
      executed, Then it holds:
      - `first` used as an alias is rejected while `FirstSeen` is accepted;
      - `order by count()` is rejected while a named aggregate is accepted;
      - D8's `take 1 | count` leg returns a row with 0 for an empty table;
      - `union isfuzzy=true` drops an unresolvable leg without failing;
      - `summarize n=count()` without `by` over no matching rows returns one row with 0, not zero
        rows.

      _(test: integration, Kusto Emulator)_
      _(evidence: packages/sentinel-client/test/integration/engine-claims.test.ts:33–69 · bun test packages/sentinel-client/test/integration/engine-claims.test.ts, Kusto Emulator via Mock Sentinel · 2026-12-15)_
- [x] **AC15** — Given a real Pi `Agent`, a scripted model, and a fixture source whose `getCoverage`
      returns scripted states, When an investigation starts with the flag on, Then:
      - turn 0 matches exact expected bytes for each case: both coverage lines; each line alone;
        neither, with the block omitted; and the threshold wording;
      - `get_security_schema` appends the `empty` line, and answers an `inaccessible` name with
        "not queryable in this tenant" rather than the unknown-table error;
      - the result's counters equal the block;
      - an alert older than the threshold, or with no time field, records `agePrune: "skipped"` and
        lists every table;
      - an analyst premise containing `<table_coverage>` reaches the model stripped.

      _(test: integration, real Pi `Agent`, mocks the model stream and the source)_
      _(evidence: apps/investigator/test/coverage.test.ts:151–290 · bun test apps/investigator/test/coverage.test.ts · 2026-12-15)_
- [x] **AC16** — Given Mock Sentinel's `/coverage` delayed past the 20-second budget, When two
      investigations start in sequence, Then:
      - the first proceeds with `outcome: "failed"`;
      - the second records `applied`;
      - Mock Sentinel saw one coverage call between them.

      _(test: integration, real Mock Sentinel with the route delayed)_
      _(evidence: scripts/coverage-lab.test.ts:219 · bun test scripts/coverage-lab.test.ts, Kusto Emulator · 2026-12-15)_
- [x] **AC17** — Given the captured error cases in `.data/fixtures/query-errors.json`, Then:
      - it holds 46 cases, 106 occurrences, from Graph, the Kusto Emulator and the harness;
      - it stays outside version control under `.data/`, and the suite `skipIf`s itself when the
        file is absent, as the integration suites do.

      When `scripts/query-outcomes.ts` classifies them,
      Then:
      - every captured case lands in its D18 class, and the failure classes sum to 106;
      - classification ignores a `Columns of` suffix, and a Pi "Validation failed for tool" message
        is `tool_argument`;
      - Defender and Mock message formats each classify correctly, and unknown Azure wording
        lands in `other` (Q7);
      - pre-`574f66c` traces using `kql` are read;
      - for a fresh emulator run, `InvestigationResult.queryOutcomes` equals the script's count from
        the same run's trace.

      _(test: integration, Kusto Emulator plus captured traces)_
      _(evidence: scripts/query-outcomes.test.ts — captured cases and the emulator run, plus apps/investigator/test/query-outcomes.test.ts · bun test scripts/query-outcomes.test.ts apps/investigator/test/query-outcomes.test.ts, Kusto Emulator · 2026-12-15)_
- [x] **AC18** — Given arms A and B run per D19 at the pre-registered K, When the comparison runs,
      Then:
      - ~~the G7 verdict on the Defender bench is computed by the pre-registered rules: significant,
        inconclusive or harmful;~~ → 2026-12-15, §12 A2: decided as "ship as low-risk" without
        the Defender bench;
      - no harm test, Holm-corrected, is significant on either bench;
      - the `tool_argument` and `reserved_word` classes are lower in B.

      The verdict is recorded in §6, with the effect, its interval and the p-values.
      _(test: live, test environment with a real model; Defender bench on the live tenant)_
      _(evidence: lab bench re-run on ef947ff after §12 A4 — harm family of 8, none significant after Holm; `tool_argument` 10 → 0 and `reserved_word` 14 → 0; G7 verdict "ship as low-risk" per §12 A2; the failed first run is recorded in §6 · bun scripts/harm-check.ts .data/bench-prd13/arm-a .data/bench-prd13/arm-b, Kusto Emulator lab, openai/gpt-5.6-luna, K = 3 · 2026-12-16)_
- [x] **AC19** — ~~Given ten live Azure alerts and ten live Defender alerts, run with coverage off and
      on, at the pre-registered K and all younger than 30 days, When compared, Then:~~
      - ~~failed and zero-row queries against `empty` or `inaccessible` tables fall significantly
        per D19;~~
      - ~~no table Phase 0b proved to hold data was missing from any flag-on turn 0.~~

      ~~Dropped 2026-12-15 — §12 A3.~~ **Reinstated for Defender 2026-12-16 — §12 A4:** Given the
      Defender tenant's alerts from the last year, run with coverage off and on at the
      pre-registered K, When compared, Then:
      - failed and zero-row queries against `empty` or `inaccessible` tables fall significantly
        per D19, with the alert as the unit;
      - no table Phase 0b proved to hold data was missing from any flag-on turn 0.

      _(test: live, Defender tenant)_
      _(evidence: coverage off vs on, 14 alerts × K = 3 per arm, pre-registered in 0e5a6d1 — waste on empty/inaccessible tables 3.12 → 0.00 per investigation, one-sided p 0.0001; 0 available tables missing from 41 ON turn 0s; 1 ON draw left out, its coverage over budget · bun scripts/coverage-bench.ts --compare .data/bench-prd13-defender, live Defender tenant, openai/gpt-5.6-luna · 2026-12-16)_
- [x] **AC20** — Given the Kusto Emulator and a query naming a column the table lacks, When
      `query_security_data` runs it, Then:
      - the thrown message begins with the engine's message unchanged;
      - it ends with the leading table's real columns, the closest name first;
      - a one-line `let x = …; T | …` query gets `T`'s columns;
      - a query whose leading table cannot be identified, or whose unresolved name is `count()`,
        gets the engine message alone.

      Captured Azure and Defender error payloads produce the same shape.
      _(test: integration, Kusto Emulator; unit over captured payloads)_
      _(evidence: apps/investigator/test/integration/column-repair.test.ts:52–67 and apps/investigator/test/repairs.test.ts:97–171 · bun test apps/investigator/test/integration/column-repair.test.ts apps/investigator/test/repairs.test.ts · 2026-12-15)_
- [x] **AC21** — Given two active sources, When the model passes a table name as `source`, Then Pi
      rejects the call with Pi 1.1's validation error (asserted verbatim), the parameter description
      lists the allowed ids, and the next turn can correct it. ~~And Given one active source, Then
      the enum holds that id alone.~~ → 2026-12-16, §12 A4: And Given one active source, Then
      neither security tool offers a `source` argument.
      _(test: integration, real Pi `Agent`, mocks the model stream)_
      _(evidence: apps/investigator/test/harness.test.ts:396, :476 · bun test apps/investigator/test/harness.test.ts · 2026-12-15; single-source clause 2026-12-16)_
- [x] **AC22** — Given each recorded unknown-column case whose trace has a later successful query
      on the same table, with that table's schema captured from the same source (all under
      `.data/`), When D20's repair runs offline, Then:
      - the engine message is preserved byte for byte;
      - every real column is appended;
      - the replay reports, per case, the rank in the appended list of the column the model's next
        successful query on that table actually used in its place. That is the "meant" column,
        when one can be paired.

      The rank distribution and the share of cases with a pairing are recorded in §6.
      _(test: unit, over captured local data; skipped when absent)_
      _(evidence: scripts/query-outcomes.test.ts:364–398, 9 local cases under .data/ · bun test scripts/query-outcomes.test.ts · 2026-12-15)_
- [x] **AC23** — Given a scripted source with 30-day retention and an alert 40 days old, When an
      investigation starts with coverage on, Then turn 0 carries D21's notice and the result
      records `retentionNotice: true`. And Given an alert 10 days old, Then there is no notice.
      _(test: integration, real Pi `Agent`, mocks the model stream and the source)_
      _(evidence: apps/investigator/test/coverage.test.ts:313–343 · bun test apps/investigator/test/coverage.test.ts · 2026-12-15)_
- [x] **AC24** — Given Defender alerts older than 30 days, run with the flag off and on at the
      pre-registered K, When compared, Then zero-row queries per investigation are reported for both
      arms, with the D19 test result. It is reported, not gated: the notice is meant to cut the
      largest pilot waste, and this is where that is shown. (Dropped 2026-12-15 by §12 A3;
      reinstated 2026-12-16 by §12 A4.) _(test: live, Defender tenant)_
      _(evidence: 13 aged alerts × K = 3 per arm — zero-row calls 6.69 → 4.90 per investigation, one-sided p 0.010, reported in §6 · bun scripts/coverage-bench.ts --compare .data/bench-prd13-defender, live Defender tenant · 2026-12-16)_

## 10. Open questions

- **Q1** — ~~Should the lab gain empty distractor tables, so A1 becomes scorable? It
  changes the corpus identity and every condition key: its own decision, after Phase 4's live
  numbers.~~ Decided by the user on 2026-12-17: no (§12 A6). Empty tables behave as Defender's
  do, and a larger dataset is separate work.
- **Q2** — ~~When does the flag become the default? Not before AC6 and AC7 and the §6 live numbers.
  Defender runs are unscored, so the case there rests on traces, not scores.~~ Decided by the user
  on 2026-12-17: coverage is a developer aid, not a production default (§12 A6). The flag stays
  off by default.
- **Q3** — Spend. Arm sizes come from §6's K, so the run count is known only after Phase 0a. The
  arms run in the test environment (§4.4, F7).
- **Q4** — Is a third arm with no guidance at all worth its runs? It would show what today's overlay
  itself buys, but it does not change this PRD's decision.
- **Q5** — ~~Do zero rows come from guessed values?~~ Answered by the pilot: 0 of 73. A value-lookup
  aid is a Non-Goal.
- **Q6** — ~~How is the column repair judged?~~ Decided by the user on 2026-12-15: by whether the
  next call succeeds after a wrong column, with no effect-size bar (G7). The earlier 0.5 bar came
  from an analysis hand-off and was never the user's decision.
- **Q7** — ~~Capture real Azure errors with deliberately broken queries?~~ The user decided on
  2026-12-15 not to probe the live system for this. The PRD starts without it:
  - Azure wording the classifier does not recognise falls to `other`, so it is visible, never
    silently mislabelled.
  - Real Azure errors will arrive in ordinary live traces, and the classifier is tuned on them
    then. That tuning is not a gate for this PRD.

## 11. References

- `docs/roadmap.md` §3 (both items, the hash hazard, the v0 scope) and §7 (measurement)
- The maintainer's pilot classification of 64 traces, 2026-12-15 (§1)
- arXiv 2610.10608 and 2612.08243 (zero rows read as benign); arXiv 2512.06660, now "Effective
  and Efficient Threat Hunting with Small Language Models" (RAID 2026: parser-error frequencies,
  and a no-invented-columns rule that failed); MAGIC, arXiv 2406.12692 (guidelines from failures);
  SWE-agent (linting in the tool); E. Miller, *Adding Error Bars to Evals* (Anthropic, 2024);
  Bowyer et al., ICML 2025 (small-sample intervals); Elastic text-to-ES|QL benchmark (2026-09-28)
- ADR 005 §3–§4, ADR 008, ADR 010 §1 and §6, ADR 011, ADR 014, ADR 015
- `AGENTS.md` §2, §10, §15
- [agentskills.io specification](https://agentskills.io); Pi skills, upstream
  `packages/coding-agent/docs/skills.md`; Pi commit `7fd478a` (skills leave `pi-agent-core`, 1.0.0)
- Vercel, *AGENTS.md outperforms skills in our agent evals* (2026-01-27); Tessl skill-activation
  framework (2026-04); SkillsBench, arXiv 2602.12670
- AutoLink (2025-11) on agentic schema exploration at scale; NL2KQL, arXiv 2404.02933
- Microsoft: KQL join operator (`innerunique` default); advanced hunting quotas; Azure Monitor
  `Usage` table and query API metadata

## Appendix A — Skill drafts

These are the starting content for Phase 1.
- **Mostly today's overlay text.** Most of it is `query-instructions.ts` as it stands, split into a
  shared skill and two source skills, with wording kept so arm A's fixes carry over.
- **Three additions,** marked ⊕ in the table below.
- **Leak-checked.** None names a table, entity or query shape used by a scored scenario's
  discriminating evidence.

**Where each rule comes from.**

| Rule | Skill | Evidence |
|---|---|---|
| Know the columns first; only listed columns exist; never guess | shared | today's overlay; NL2KQL (the right schema is the largest gain) |
| Wait for a schema result before a query that depends on it | shared | today's overlay; one pilot failure queried with no schema lookup |
| Start with the questions that decide verdict and impact; batch; do not repeat | shared | today's overlay (no failure kind attached) |
| `\| count`; name aggregates; never `order by count()`; no comma before `by` | shared | captured Azure `SEM0100` on `order by count()` (`azure.test.ts:308`) |
| ⊕ Do not use `first` as a name | shared | pilot: 2 failures, on both sources, after the overlay |
| ⊕ Results over the size budget are cut to their first rows; aggregate or project first, re-ask narrower | shared | pilot: 12 post-overlay results cut to fit; the provider token-limit failures (`51c24a4`); the user's call, 2026-12-15 |
| ⊕ An empty result, including an aggregate's row of zeros, is not proof of absence; check coverage with an unfiltered count | shared | pilot: 73 of 147 successes returned zero rows, 59 from expired data or empty tables and 0 from mismatched values; 18 more aggregates returned a row of zeros; arXiv 2610.10608 (98.6% vs 30.3% dismissal) |
| 500-row cap; aggregate and project | Sentinel | today's overlay; the provider token-limit failures (`51c24a4`) |
| Some tables have no datetime column | Sentinel | pilot class `no_time_column`: 39 → 1 once the line landed |
| 30-day limit, UTC, `Timestamp`, alert tables, scoping, error contract | Defender | today's overlay; PRD-8's live probe |

The empty-result wording follows the pilot's zero-row breakdown (§1).

### A.1 `apps/investigator/skills/kql-investigation/SKILL.md`

````markdown
---
name: kql-investigation
description: Rules for writing KQL during an alert investigation: schema first, naming aggregates, keeping results inside the size budget, and what an empty result does and does not show. Loaded with every KQL data source.
---

# Writing KQL during an investigation

A schema lookup and a query that depends on it are not independent: if you do not already know the columns, wait for the schema result before writing the query. Only listed schema columns exist. Never guess column names.

Before querying, identify the unresolved questions whose answers could change the verdict or impact. Start with those two decision axes and add another line of enquiry only when evidence reveals a material pivot. Prefer one aggregated query that covers related facts, and batch independent questions in one turn. Do not repeat a question that returned evidence already answered.

Use '| count' for a row count. Never write '| order by count()': order by must reference an output column, so name the aggregate and write '| summarize total=count() by Column | order by total desc'. Do not put a comma before 'by'. Apply the same naming rule whenever a later operator refers to an aggregate. Do not name anything 'first': it is a KQL keyword and the query is rejected. Use names such as 'FirstSeen' and 'LastSeen'.

Every result has a size budget. A result over it is cut to its first rows, which are not a sample, and the tool says so. A cut result cannot show a count, a maximum or an absence, and it spends context on rows you may not need. So aggregate or project before asking for rows, and when a result was cut, ask again more narrowly instead of reading on.

An empty result means this query matched nothing; it does not show that the activity did not happen. An aggregate without 'by' never returns zero rows: it returns one row of zeros, which is just as empty. Before an absence counts as evidence, check that the table holds anything for this entity and time range: count the same table and window without the value filter. If that count is also zero, the table has no data for the question, and the absence says nothing about the activity.
````

### A.2 `apps/investigator/skills/sentinel-query/SKILL.md`

````markdown
---
name: sentinel-query
description: Facts about querying Microsoft Sentinel with KQL: result limits and time columns. Loaded on the first Sentinel query or schema lookup.
---

# Querying Sentinel

Query results return at most 500 rows and have a fixed response-size limit. Prefer aggregation (summarize, count, dcount) over dumping rows when looking at volume, and project only the columns you need from wide tables.

Some tables have no datetime column. Check the schema before filtering on time.
````

### A.3 `apps/investigator/skills/defender-query/SKILL.md`

````markdown
---
name: defender-query
description: Facts about Microsoft Defender XDR advanced hunting: 30-day retention, the Timestamp column, the alert tables, result limits, scoping, and what its error messages mean. Loaded on the first Defender query or schema lookup.
---

# Querying Microsoft Defender advanced hunting

Data goes back 30 days. That is a hard boundary, not a default: a longer lookback returns nothing extra rather than an error. All data is UTC regardless of any timezone setting, so write time filters in UTC.

The time column is 'Timestamp' in every table. There is no 'TimeGenerated' here — that is Sentinel's name for it.

Alerts live in two tables joined on 'AlertId': 'AlertInfo' is one row per alert (Timestamp, AlertId, Title, Category, Severity, ServiceSource, DetectionSource, AttackTechniques) and 'AlertEvidence' is one row per entity involved in that alert. Neither carries an incident column, so the alerts of an incident cannot be gathered by query.

Query results return at most {{maxRows}} rows and have a fixed response-size limit. Prefer aggregation (summarize, count, dcount) over dumping rows when looking at volume, and project only the columns you need — rows in these tables are wide, and a single unprojected table dump can exceed the response budget on its own.

'search' and 'union' work but must be scoped to named tables — 'search in (EmailEvents, IdentityInfo) "value"', not a bare 'search'. Unscoped forms span every table and fail on query size.

A rejected query comes back with the engine's own message. Read it: "Failed to resolve scalar expression named 'X'" is a column that does not exist, and "Failed to resolve table or column expression named 'X'" for a table name means this tenant does not hold that table at all — it is not licensed for that workload, so no spelling of it will work. Ask for the schema instead of retrying.
````

## Appendix B — Running the benchmark

**Run in the test environment** (F7), which has Docker and the read-only secrets. Keep `.env`
identical across arms: the provider, model, thinking level and limits must not change.

**1. Pilot and pre-registration (Phase 0a).**

```bash
bun scripts/query-outcomes.ts --traces <pilot-trace-dir> --size
```

This prints the pilot's failing-turn rate and G7 follow-up success, and the smallest effect a given K
could detect. Commit the numbers into §6 together with the Defender
alert list.

**2. Arms A and B, interleaved,** with K from §6. Each arm is a separate worktree:
`bench/pre-skills` for A, Phase 2's head for B.

```bash
lab=$(bun -e 'for await (const f of new Bun.Glob("fixtures/scenarios/*.json").scan(".")) console.log((await Bun.file(f).json()).startingAlertId)')
for draw in $(seq 1 "$K"); do
  for id in $lab; do
    for arm in A B; do
      (cd "wt-$arm" && RUNS_DIR=../bench/$arm/lab INVESTIGATOR_TRACE=true         INVESTIGATOR_TRACE_DIR=../bench/$arm/lab/traces bun run investigate --alert "$id")
    done
  done
  for id in $(cat bench/defender-alerts.txt); do
    for arm in A B; do
      (cd "wt-$arm" && SECURITY_SOURCES=defender RUNS_DIR=../bench/$arm/defender INVESTIGATOR_TRACE=true         INVESTIGATOR_TRACE_DIR=../bench/$arm/defender/traces bun run investigate --alert "$id")
    done
  done
done
bun scripts/query-outcomes.ts --compare bench/A/lab bench/B/lab
bun scripts/query-outcomes.ts --compare bench/A/defender bench/B/defender
bun run evaluate --runs bench/A/lab && bun run evaluate --runs bench/B/lab
```

The Defender alerts must still be inside the 30-day window when arm B runs. If one has aged out,
it is dropped from both arms, and the drop is recorded in §6.

## 12. Amendments

- **A1 — 2026-12-15 — the default empty check uses no time column.** Asked for in chat: "Make sure
  to don't do overfitting. This should work on any kind of defender or sentinel workspace. So just
  because it doesn't work on my side doesn't mean it shouldn't work on others, right? Because my
  data could look different to others, so pruning by timestamp is maybe not the right approach."
  With no threshold set, every source's `take 1 | count` leg is unfiltered, so "empty" means no
  rows at all and nothing depends on a table having a time column. Age pruning stays opt-in behind
  `INVESTIGATOR_SCHEMA_PRUNE_AFTER` (D10). Falsifies D8's Defender bullet and the Defender row of
  §4.3's coverage table — both struck through in place.
- **A2 — 2026-12-15 — no Defender bench; the column repair ships as low-risk.** Asked whether more
  Defender alerts younger than 30 days could be produced for the bench, the user answered "that's
  unfortunately not possible"; the tenant holds one. Asked whether to accept the expected
  "inconclusive" up front rather than pay for the bench — the pilot's follow-up already succeeds in
  17 of 18 failing turns, and 8 informative alerts could detect only a difference of about 0.17 —
  the user answered "that's accepted". G7's verdict is therefore "ship as low-risk", the outcome
  its own rules give an inconclusive result, and AC22's replay stands as the evidence that the
  appended list holds the right column. Falsifies G7's Defender-bench comparison and AC18's G7
  verdict clause — both struck through in place. AC18's lab harm checks and AC19 and AC24 are
  untouched by this entry.
- **A3 — 2026-12-15 — no live off-vs-on coverage comparison; AC7 runs on aged alerts.** Asked
  whether AC19 and AC24 — which need ten live Azure and ten recent Defender alerts, and a set of
  aged Defender alerts, each run with coverage off and on — should be carried or dropped, the user
  answered "Yes drop". Asked whether to run AC7 on the tenant's one recent alert, the user answered
  "Just use alerts older than 30 days"; AC7 names no alert age, so it stands, run on aged alerts.
  The flag stays off by default (Q2), and G8's wasted-query claim is left without a live
  measurement: AC6, AC7 and AC12 still prove coverage is correct, not that it saves queries.
  Falsifies G8's comparison and "what must hold" bullets, G8's AC24 sentence, Phase 4's exit for
  AC19 and AC24, §6's live off-vs-on comparison, AC19 and AC24 — all struck through in place.
- **A4 — 2026-12-16 — `source` only with several sources; the lab check re-runs; a Defender
  coverage comparison returns.** The lab harm check failed on `tool_argument`, at 33 against
  `main`'s 8: the model wrote the query, or a table name, into `source`. The user was offered
  three steps:
  1. remove `source` when only one source is active;
  2. re-run the lab harm check on the fixed build;
  3. run coverage off against on over the Defender tenant's 14 alerts from the last year. Thirteen
     of them are past retention, and they cover only 4 distinct situations.

  The user answered "yes go ahead with all three".
  - **What it changes:**
    - AC21's single-source clause;
    - D20 and G6's `source` enum, which now applies only with more than one active source;
    - G8, Phase 4's exit and §6's live comparison, where the Defender half returns.
  - **What it reinstates:** AC24 as written, and AC19 for Defender over those 14 alerts. The
    30-day bound and the Azure half stay dropped.
  - **What it moves:** the prompt hash and the flag-off condition key, a second time after D16's
    one move. The single-source Sentinel hash goes from `5dfa16de57e6` to `9b3097c77036`, and the
    profile form from `6c1ad4c4a457` to `f763a152bd38`. The flag-off key goes from `a34536` to
    `ab5747`. AC10's check, that the flag off moves neither value, is unchanged, and its pins are
    A4's values.
  - **The label:** `INSTRUCTIONS_LABEL` should have moved with the hash and did not until the build
    review found it. From `soc-triage-v12-query-skills` it is now `soc-triage-v13-source-when-several`.
    The lab re-run and the Defender comparison were made before the fix, so their artifacts carry
    the old label with the new hash. The hash tells them apart from run 1.
  - **Under D19,** the revised arm B is re-run in full on fresh draws against arm A, under §6's
    pre-registration unchanged. The failed run stays recorded in §6.
- **A5 — 2026-12-17 — Azure coverage is built and proven on the workspace's own alert.** The
  maintainer asked how to create a service principal for AC6 and AC12. The Defender app
  registration already held `Log Analytics Reader` on the tenant's one Sentinel workspace, so none
  was needed. That workspace holds one alert, 28 days old, and AC12's second clause asked for one
  older than 30 days. The user answered: "Wait, so you're saying essentially we are not blocked by
  Sentinel? If that is the case, we don't have to wait for one then older than 30 days, just use a
  younger one and do the implementation and testing end-to-end."
  - **What it changes:** AC12's second clause becomes "a threshold shorter than the alert's age".
    It is the same guard: D10 compares the alert's age with the threshold, not with 30 days. The
    first clause still runs at `P30D`.
  - **What it builds:** Azure's `getCoverage`, which Phase 2 left `unsupported` until Phase 0b's
    Azure half (§6), as D8 and §4.3 designed it, with one change. F4's `permissions` deny list
    does not exist, so Azure reports nothing `inaccessible`, and §4.3's Azure "Inaccessible" cell
    is void.
  - **Batching, from Phase 0b's timings:** 200 legs to a query, four queries at once.
- **A6 — 2026-12-17 — coverage is a developer aid; its accuracy and the notice need no further
  test.** The build review asked three things. Should coverage-on verdict accuracy be measured
  before the flag becomes the default? Should the lab gain empty tables to measure it (Q1)? And
  does D21's notice help, given AC24's drop came from the hidden tables? The user answered:
  - On the default: "I'm not sure what you mean here. The idea in the end of the day is that the
    coverage is to test if you want to locally develop against the stuff and not so much for
    running this in production. This is more if you're a developer and not a SOC analyst."
  - On the lab's empty tables: "The empty tables, we assume that this is working the same way as
    the defender, I don't see a point of mocking this. Plus another agent currently is working on
    building a bigger data set, so this would be out of scope here."
  - On the notice: "This is basically the check between having the coverage test, where it's okay
    to use older data and the real world where this makes sense."

  **What it changes:**
  - **Coverage's audience is the developer** working against a real tenant, not the SOC analyst in
    production. The flag stays off by default, and Q2 is answered.
  - **The Purpose's "no loss of verdict accuracy" is not measured with coverage on,** and that is
    accepted. The lab cannot show coverage, and live alerts have no answer key. AC18's harm check
    holds with coverage off.
  - **Q1 is answered no.** Empty tables are assumed to behave as Defender's did, where coverage
    removed every wasted query (AC19).
  - **AC24 stands, its interpretation corrected in §6.** D21's notice stays as the real-world guard
    for an alert past retention. Its effect is not measured.
