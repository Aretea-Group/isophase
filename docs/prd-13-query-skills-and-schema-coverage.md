# PRD-13 — Query skills and schema coverage

**Status:** Draft — design reviewed 2026-12-15 (two rounds); benchmark (G7–G9, D18–D19) and skill drafts (Appendix A) added afterwards at the user's request and not yet reviewed; awaiting build approval
**Depth:** Deep — two platform facts the design leans on (the Azure `Usage` table and workspace
metadata permissions) could not be measured during framing, and the build touches a live tenant
**Produces:** ADR 016 — Query skills and schema coverage
**Amends:** ADR 005 §4 (coverage facts join table names in turn-0 context), ADR 010 §1 (one optional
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

**The outcome this PRD is judged on.** The aim is better queries and a better reading of the
tenant, not a new mechanism. So the PRD closes on two benchmarks:
- **Lab.** The same scored alerts, run several times each with today's guidance and with the new
  skills. Success means fewer failed queries, at no cost in verdict accuracy (G7).
- **Live.** The same live alerts, run with coverage off and on. Success means fewer wasted queries
  (G8).

Until the counters in D18 exist, a failed query is visible only in a trace. Nothing on the run
artifact records it today, so no failed-query rate exists to quote.

## 2. Goals

1. **G1 — Skills as files, loaded deterministically.** Query guidance lives in `SKILL.md` files in
   the agentskills.io format. They ship inside the `isophase` bundle. The harness loads them, not
   the model, on a source's first schema or query use, as named Pi system-message sections. The
   prompt hash covers their exact rendered text.
2. **G2 — The KQL skill.** The guidance gains rules on:
   - bounding queries in time and entity before a join;
   - checking key uniqueness and join cardinality;
   - preferring stable identifiers over names or IP coincidence;
   - bounding time from the alert's own times;
   - treating truncated, failed or timed-out results as gaps rather than as absence.

   No example is drawn from, or shaped like, a scored scenario.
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
6. **G6 — Cheap typo repair.** An unknown table name returns the five closest names instead of all
   of them. That is 833 names, about 4.7K tokens per typo, on the measured workspace.
7. **G7 — The skills measurably reduce failed queries.**
   - **The comparison.** On the 14 scored scenarios, five draws each, the new skills (arm B) are
     compared with today's guidance (arm A) on the same model, settings and corpus.
   - **What must hold.** B has at most two thirds of A's failed-query rate, and a scenario-level
     95% bootstrap interval for the difference lies wholly below zero.
   - **Accuracy.** B's verdict accuracy is no more than 2 of 70 draws below A's.
   - **Definition.** A *failed query* is a `query_security_data` call that returned an error of any
     class in D18.
8. **G8 — Coverage measurably reduces wasted queries live.**
   - **The comparison.** The same live alerts run with coverage off and on: ten Azure alerts and
     ten Defender alerts, two draws each.
   - **What must hold.** With coverage on, fewer queries per investigation fail or return zero rows
     from a table coverage would have called empty or not queryable.
   - **No hidden evidence.** No table Phase 0b proved to hold data is missing from turn 0.
9. **G9 — Every run records its query outcomes.** Each run artifact carries per-class counts of
   query outcomes. A script derives the same counts from traces, so a baseline taken before this
   PRD's code can be scored with it.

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
- **A "no guidance at all" arm.** The decision this PRD makes is whether the new skills beat
  today's guidance. Measuring guidance against none costs another 70 runs and needs a build without
  the overlay → §10 Q4.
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
    - **Defender:** one leg per table that reports `count` of `take 1`, filtered to
      `min(threshold, 30 d)`. Retention is a hard 30 days, so "no rows at all" means none in
      30 days.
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
    - Azure: a table the metadata response's permissions deny.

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
  - **Failed draws are reported, not mixed in.** A flag-on draw whose coverage `failed` saw
    flag-off context. `evaluate` counts such draws per cell and leaves them out of the cell's
    scores.
- **D16 — Typo repair ships unflagged, in Phase 1.** Tool-result text is not hashed, so it lands
  in the same phase as D6's hash move.
  - **The skills benchmark runs at Phase 1 exit,** with coverage off. Phase 2 leaves the flag-off
    agent view byte-identical (AC10), so arm B's numbers stay valid for the release.
  - **No other scored run is taken** between Phase 1 and Phase 2 exit.
  - **The release is tagged only after Phase 2.**
- **D17 — ADR 016** records D2–D4 (skills mechanism) and D7–D9 (coverage boundary).
- **D18 — Query outcomes are classified and counted.** Each `query_security_data` call is
  classified into one closed set:

  | Class | Meaning |
  |---|---|
  | `ok` | rows returned |
  | `empty` | zero rows |
  | `truncated` | the connector's truncation or the result-size budget fired |
  | `syntax` | a Kusto `SYN…` code, or a parse error |
  | `semantic` | a Kusto `SEM…` code, including "Failed to resolve" for a column or table |
  | `refused` | an ADR 015 or control-command refusal |
  | `timeout` | the request was aborted or timed out |
  | `throttled` | `rate_limited`, or 429 |
  | `other` | anything else |

  The classes after `truncated` count as **failed**.
  - **Where it is counted.** The classifier lives in the investigator. It reads the connector's
    error code and the leading engine code of its message.
  - **Where it is recorded.** `InvestigationResult` gains `queryOutcomes: Record<Class, number>`.
    These are counters, not content (ADR 008), recorded on the result and not on `config`, so the
    condition key is unchanged.
  - **The agent never sees the classification.** Tool output is untouched, so the prompt hash does
    not move. That is why D18 can ship ahead of Phase 1.
  - **Traces.** `scripts/query-outcomes.ts` applies the same classifier to trace files, so runs
    taken before D18 count too.
- **D19 — The benchmark protocol.**
  - **Arms.** Arm A is today's guidance, at the commit tagged `bench/pre-skills` before Phase 1.
    Arm B is Phase 1's skills. Coverage is off in both.
  - **Held fixed.** The same provider, model, thinking level, limits and corpus, and
    `INVESTIGATOR_TRACE=true`. Each arm runs all 14 scored scenarios' starting alerts, five draws
    each, into its own `RUNS_DIR`.
  - **The comparison.** `scripts/query-outcomes.ts --compare <dirA> <dirB>` prints, per arm:
    - the failed-query rate (failed ÷ calls);
    - failed queries per investigation;
    - counts per class and per scenario;
    - calls per investigation;
    - cost;
    - the scenario-level bootstrap interval of the rate difference, from 10,000 resamples.

    `bun run evaluate --compare` gives verdict accuracy.
  - **Tuning without overfitting.**
    - Arm A's failure classes set the order and emphasis of the skill draft (Appendix A).
    - At most two content revisions follow, each measured on a separate tuning run of 14 × 2.
    - The gate in G7 then runs on fresh draws, after the content is frozen.
    - A revision may answer a failure class. It may never answer a scenario: AC4 still holds.
  - **If G7 fails after two revisions,** that is an escalation: the user decides whether to ship
    the mechanism with content that at least does not regress.

### 4.2 Assumptions (load-bearing)

- **A1** — Removing about 820 empty table names from turn 0 reduces queries against empty tables
  and does not hide evidence the agent needed. *Tested by AC6 and §6.*
- **A2** — Today's guidance leaves enough failed queries for a one-third cut to be measurable at
  70 draws per arm. If arm A's failed-query rate is already near zero, G7's ratio is
  meaningless. *Checked when arm A's numbers come in; if so, escalate to re-target G7 on a
  different query-quality measure.*
- **A3** — In the Training Lab, every table holds data. With the default threshold, flag-on turn 0
  is therefore identical to flag-off, and the lab cannot measure coverage at all. Its value is
  shown live only.
  - **A threshold does change lab turn 0.** Lab eras span 2019 to 2026, so any realistic threshold
    prunes tables that hold scored evidence. Scored runs must not set one.
  - **Rendering is proven another way:** by AC15 against a scripted source.

### 4.3 Design details

**Skill content (G2).** The drafts are in Appendix A and are the starting content for Phase 1.
- **Length:** `kql-investigation` stays at or under 550 words, and each source skill at or under
  250.
- **Shape:** one instruction per bullet, plus a one-clause reason, highest value first.
- **One rule dropped:** "add `withsource=` to `union isfuzzy=true`". Six scored scenarios'
  discriminating queries are `union withsource=T …` sweeps across tables, so teaching that pattern
  comes too close to the answer key.
- **Revisions:** arm A's failure classes may reorder or reword rules under D19, never add a rule
  aimed at one scenario.

**Coverage per connector.**

| Connector | Inventory | Inaccessible | Empty |
|---|---|---|---|
| Azure | `/metadata` (already called) | `permissions` deny list (F4) | `Usage` by `DataType` for candidates, confirmed by batched time-unbounded `take 1` legs when F3 requires it; with a threshold, `max(timespanColumn)` per candidate |
| Defender | the existing `getschema` union | candidates minus resolved | one `isfuzzy` union of `take 1` legs over `min(threshold, 30 d)` |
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
- **F4 — The Azure `/metadata` response carries a per-table `timespanColumn` and a `permissions`
  deny list,** today discarded at `azure.ts:41-55`. *Unverified* — AC6 depends on it. Phase 0b.
- **F5 — Defender silently drops unresolvable legs inside `union isfuzzy=true`.** *Verified*
  through PRD-8's live probe and `getSchema` in production since then.
- **F6 — Defender coverage fits the quota.** A union of up to 41 legs (`ADVANCED_HUNTING_TABLES`,
  `defender.ts:83-125`), once per hour, fits the tenant CPU quota without throttling a watch
  loop. *Unverified* — AC7 depends on it. Phase 0b.
  `docs/research-defender-api.md` (45 calls/min, 3 min, 50 MB) and Microsoft's current pages
  (10 min, 64 MB) disagree on the limits.

## 5. Phasing

**Phase 0a — Baseline (arm A).**
- D18's classifier, the `queryOutcomes` counter and `scripts/query-outcomes.ts`;
- tag `bench/pre-skills`;
- the user runs arm A on their machine with D19's commands. Arm A can start even before this
  phase's code lands, because the script also reads traces;
- record arm A's failure classes here, and reorder Appendix A's rules by them.

*Exit:* AC17 green. Arm A's numbers are recorded in §6, and A2 is checked.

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

**Phase 1 — Skills.**
- the three `SKILL.md` files, the manifest and frontmatter validation;
- profile `skills` lists, section injection, and the hash change including D6's coverage
  templates;
- typo repair (D16);
- legacy removal;
- the leak guard (AC4) and the engine-claim test (AC14).

*Exit:* AC1–AC4, AC11 and AC14 green, `bun run check` green, and the new prompt hash recorded
here. Then D19's tuning runs and the frozen-content gate. **The phase closes only when AC18,
G7's benchmark, is green** or has been escalated.

**Phase 2 — Coverage.**
- the contract;
- the three connector implementations with their caches;
- the Mock Sentinel `/coverage` route;
- the flag through both env files and `init`'s template;
- the turn-0 and tool-output rendering;
- the result counters and `evaluate`'s condition field;
- `failed`-draw handling.

*Exit:* AC5, AC8–AC10, AC13, AC15 and AC16 green, and `bun run check` green.

**Phase 3 — Live proof.** Flag-on investigations against the live workspace and the Defender
tenant, with the live criteria proven on their output.

*Exit:* AC6, AC7, AC12 and AC19 green, plus the §6 live numbers.

## 6. Success criteria / Metrics

Numbers are recorded here as each run lands.

| Measure | Arm A (today) | Arm B (skills) | Gate |
|---|---|---|---|
| Failed-query rate (failed ÷ calls) | *pending* | *pending* | B ≤ ⅔ A, 95% interval of the difference below zero |
| Failed queries per investigation | *pending* | *pending* | reported |
| `semantic` and `syntax` errors per investigation | *pending* | *pending* | reported: the classes the skills target |
| Query calls per investigation | *pending* | *pending* | reported |
| Verdict accuracy (`evaluate`) | *pending* | *pending* | B ≥ A − 2 of 70 draws |
| Joins without `kind=` per investigation | *pending* | *pending* | reported |
| Cost per investigation | *pending* | *pending* | reported |

**Live coverage (G8).** Same alerts with coverage off and on:
- turn-0 table-block tokens, against a baseline of 4,751 for both sources and a target under 1,000
  for Azure;
- failed queries and zero-row queries against `empty` or `inaccessible` tables, per
  investigation.

The script gets the leading table of each query from its KQL, using the same leading-table
summary the console uses. Live runs are unscored, so no accuracy is reported for them.

## 7. Observability

- **Trace.** With `INVESTIGATOR_TRACE=true`, the trace records each coverage call's duration,
  outcome and cache hit or miss per fact.
- **Artifact.** The D15 counters let `evaluate` and the console tell `failed` from `off` without a
  trace.

## 8. Legacy removal checklist

- [ ] `apps/investigator/src/query-instructions.ts` and `test/query-instructions.test.ts` deleted
- [ ] `SecuritySourceProfile.queryGuidance` removed; no reader left
- [ ] `pendingGuidance`/`injectedGuidance` gone from `harness.ts`
- [ ] Azure metadata cache has a lifetime; no other never-expiring schema cache remains (AC13)

## 9. Acceptance criteria

- [ ] **AC1** — Given an investigation over the fixture source with a scripted model, When the
      model first calls `get_security_schema`, Then the next provider request carries the sections
      `skill:kql-investigation` and `skill:sentinel-query` once each and no later request repeats
      them; and Given a run that uses only web tools, Then no `skill:` section is ever sent.
      _(test: integration, real Pi `Agent`, mocks the model stream)_
- [ ] **AC2** — Given `bun run build` output copied outside the repository, When it investigates one
      Mock Sentinel alert with a real model, Then the run artifact's `promptHash` equals the
      source tree's `computePromptHash()`. The provider payload, captured through pi-ai's
      `onPayload`, carries each skill's rendered section text exactly once.
      _(test: e2e, opt-in live model)_
- [ ] **AC3** — Given any one-byte change to a skill file, a changed placeholder value or a changed
      trigger tool, When the prompt hash is computed, Then it changes; and Given a malformed
      frontmatter or an unfilled `{{placeholder}}`, When the investigator module loads, Then the
      process stops with an error naming the skill. _(test: unit)_
- [ ] **AC4** — Given every scored scenario in `fixtures/scenarios/`, When the skill texts are
      scanned, Then:
      - none contains a `keyEntities` value or a table named in any
        `discriminatingEvidence[].kql`;
      - no KQL line in a skill matches any scenario query line once string, number and
        identifier literals are replaced by placeholders.

      _(test: unit)_
- [ ] **AC5** — Given the Kusto Emulator loaded with lab data plus one empty table created by the
      test, When Mock Sentinel's coverage is requested with no threshold, Then the empty table is
      `empty`, every lab table is `available`, and `_CorpusManifest` appears nowhere. And Given a
      threshold shorter than a lab table's age, Then that table is `empty`. A lab table with no
      `datetime` column stays `available`. _(test: integration, Kusto Emulator)_
- [ ] **AC6** — Given the live Azure workspace with the flag on, When one alert is investigated,
      Then:
      - turn 0's `<available_tables>` holds every table Phase 0b proved to hold rows, at any age;
      - no table is pruned that a time-unbounded `take 1` finds rows in;
      - the coverage block counts the rest;
      - `get_security_schema` on an empty table returns its columns plus the empty-state line;
      - the artifact records `outcome: "applied"` with counts matching the turn-0 block.

      _(test: live, Azure workspace)_
- [ ] **AC7** — Given the live Defender tenant with the flag on, When one alert is investigated,
      Then:
      - every candidate table that did not resolve is named as not queryable;
      - no resolved table is named so;
      - the artifact records `applied`;
      - two investigations inside an hour issue one inventory call between them.

      _(test: live, Defender tenant)_
- [ ] **AC8** — Given Mock Sentinel answering `/coverage` with 503 or timing out past the budget,
      When an investigation starts with the flag on, Then it proceeds with today's full table list,
      completes, and the artifact records `outcome: "failed"`.
      _(test: integration, real Mock Sentinel with the route forced to fail)_
- [ ] **AC9** — Given a watch loop over Mock Sentinel investigating two alerts within an hour, When
      the second investigation starts, Then no coverage or schema request reaches Mock Sentinel.
      _(test: integration, Kusto Emulator)_ Expiry is AC13's job.
- [ ] **AC10** — Given the flag off, When an investigation runs, Then turn 0 and successful
      `get_security_schema` output are byte-identical to a golden captured from the pre-PRD
      commit. And Given runs with the flag on and off, When `evaluate` groups them, Then:
      - they fall in different conditions;
      - `--compare` names `schemaCoverage` as the difference;
      - a flag-on draw with outcome `failed` is counted but left out of its cell's scores.

      _(test: unit)_
- [ ] **AC11** — Given an unknown table name, When `get_security_schema` is called, Then the error
      lists at most five names, closest first, and never the full inventory. _(test: unit)_
- [ ] **AC12** — Given the live Azure workspace with `INVESTIGATOR_SCHEMA_PRUNE_AFTER=P30D`, When
      one alert is investigated, Then a table whose newest row is older than 30 days is counted on
      the "no rows newer than P30D" line, though the default run lists it. And Given an alert older
      than 30 days, Then the age prune is skipped and that table is listed.
      _(test: live, Azure workspace)_
- [ ] **AC13** — Given a connector with cached coverage, When the clock (bun:test `setSystemTime`)
      passes each lifetime, Then:
      - the next request refetches;
      - a failed fetch is served neither from cache nor re-issued until its 5-minute backoff ends;
      - concurrent callers share one request;
      - on Defender, inventory and inaccessible always come from the same response;
      - a union response missing a table's leg leaves that table `available`, while a leg
        reporting 0 makes it `empty`.

      _(test: unit)_
- [ ] **AC14** — Given the Kusto Emulator, When each engine claim the skills state is executed,
      Then it holds:
      - the default join drops duplicate left rows and `kind=inner` does not;
      - `==` is case-sensitive and `=~` is not;
      - `has` misses a substring that `contains` finds;
      - `union isfuzzy=true` with `withsource=` names only the tables that resolved;
      - D8's `take 1 | count` leg returns a row with 0 for an empty table.

      _(test: integration, Kusto Emulator)_
- [ ] **AC15** — Given a real Pi `Agent`, a scripted model, and a fixture source whose `getCoverage`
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
- [ ] **AC16** — Given Mock Sentinel's `/coverage` delayed past the 20-second budget, When two
      investigations start in sequence, Then:
      - the first proceeds with `outcome: "failed"`;
      - the second records `applied`;
      - Mock Sentinel saw one coverage call between them.

      _(test: integration, real Mock Sentinel with the route delayed)_
- [ ] **AC17** — Given the Kusto Emulator and queries that produce each D18 class, When
      `query_security_data` runs them, Then each class is classified correctly. The class set is:
      - a `SYN` error;
      - an unknown column;
      - an unknown table;
      - a refused control command;
      - zero rows;
      - a truncated result;
      - a timeout forced by a short client timeout.

      The result's `queryOutcomes` counts them, and `scripts/query-outcomes.ts` gives the same
      counts from the trace of the same run. _(test: integration, Kusto Emulator)_
- [ ] **AC18** — Given arm A and arm B run per D19, When `scripts/query-outcomes.ts --compare`
      and `bun run evaluate --compare` read them, Then:
      - B's failed-query rate is at most two thirds of A's;
      - the scenario-level 95% bootstrap interval of the difference lies below zero;
      - B's verdict accuracy is no more than 2 of 70 draws below A's.

      _(test: live, lab benchmark on the user's machine, real model)_
- [ ] **AC19** — Given ten live Azure alerts and ten live Defender alerts, two draws each with
      coverage off and on, When the script compares them, Then:
      - flag-on investigations make fewer failed or zero-row queries against tables coverage
        classes as `empty` or `inaccessible`;
      - no table Phase 0b proved to hold data was missing from any flag-on turn 0.

      _(test: live, Azure workspace and Defender tenant)_

## 10. Open questions

- **Q1** — Should the lab gain empty distractor tables, so A1 becomes scorable? It
  changes the corpus identity and every condition key: its own decision, after Phase 3's live
  numbers.
- **Q2** — When does the flag become the default? Not before AC6 and AC7 and the §6 live numbers.
  Defender runs are unscored, so the case there rests on traces, not scores.
- **Q3** — Spend.
  - AC2 is one alert.
  - AC18 needs 140 gated runs plus up to 56 tuning runs.
  - AC19 needs 80 live runs.

  The user runs them on their machine. Cost per run is reported by `evaluate`.
- **Q4** — Is a third arm with no guidance at all worth 70 more runs? It would show what today's
  overlay itself buys, but it does not change this PRD's decision.

## 11. References

- `docs/roadmap.md` §3 (both items, the hash hazard, the v0 scope) and §7 (measurement)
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
- **Already checked:** none names a table, entity or query shape used by a scored scenario's
  discriminating evidence.
- **May change:** Phase 0a's failure classes may reorder or reword rules (D19).
- **The KQL inside them:**
  - placeholders such as `<time column>` and `Key` are deliberate;
  - `{{maxRows}}` is filled from the Defender profile;
  - every engine claim is exercised by AC14.

### A.1 `apps/investigator/skills/kql-investigation/SKILL.md`

````markdown
---
name: kql-investigation
description: How to write correct, bounded KQL while investigating a security alert — schema first, explicit time bounds, join correctness, stable identifiers, and how to read truncated, empty or failed results. Loaded with every KQL data source.
---

# Writing KQL during an investigation

## Before you query
- Know the columns first. If a table's schema is not already in this conversation, request it and wait for the answer before writing a query against it. Only listed columns exist; never guess a column name.
- Decide what would change the verdict or the impact, and query for that first. Follow a new line of enquiry only when evidence opens one. Batch independent questions in one turn, and never re-ask a question already answered.

## Bound every query
- Take time bounds from the alert and write them as literals: `where <time column> between (datetime(<start>) .. datetime(<end>))`. Do not use `ago()`: it counts back from now, not from the alert.
- Filter by time and entity first, then project only the columns you need, then join, union or summarize. Filtering late scans more and returns rows you did not want.

## Joins
- Always write `kind=`. The default, `innerunique`, keeps one left-side row per key and silently drops the rest. Use `kind=inner` for every match, `kind=leftouter` to keep unmatched left rows, `kind=leftanti` to find left rows with no match.
- Before trusting a count that comes out of a join, check the key on each side: `summarize rows=count(), keys=dcount(Key)`. If rows exceed keys, the key repeats and the join multiplies rows.
- Tables that record entity snapshots hold many rows per entity. Reduce them to the latest row per entity before joining: `summarize arg_max(<time column>, *) by <id column>`.
- Join and group on stable identifiers — an object ID or SID for accounts, a device ID for hosts, a message ID for email — not on display names or user names, which change and collide. Two records sharing an IP address are a coincidence until a second identifier in the same time window links them.

## Matching
- `==` and `in` are case-sensitive; `=~` and `in~` are not. Compare user names, host names, file names and command lines case-insensitively.
- `has` matches whole terms; `contains` matches any substring. Use `has` for words and identifiers, `contains` only when you need a fragment.
- Extract dynamic (JSON) columns before comparing or grouping on them: `tostring(Column.Field)`. `mv-expand` creates one row per array element, so recount afterwards.

## Aggregate, don't dump
- Prefer `summarize`, `count()` and `dcount()` over returning raw rows. Use `| count` for a row count.
- Name every aggregate you refer to later: `summarize total=count() by Column | order by total desc`. Never write `order by count()`, and never put a comma before `by`.

## Reading what comes back
- A result marked as truncated holds only the first rows. Never take a count, a maximum or an absence from it; ask again with `summarize`.
- An error or timeout is a gap, not an empty answer. Read the engine's message and fix the query, or narrow it. If it still fails, report that question as unchecked.
- Zero rows is evidence of absence only if the filter was right and the table holds data for that period. When an absence would decide the verdict, check the same table and time range without the entity filter.
````

### A.2 `apps/investigator/skills/sentinel-query/SKILL.md`

````markdown
---
name: sentinel-query
description: Facts about querying Microsoft Sentinel (Azure Monitor Logs) with KQL — time columns, result limits, scoping, and what its error messages mean. Loaded on the first Sentinel query or schema lookup.
---

# Querying Microsoft Sentinel

- Results return at most 500 rows and have a fixed response-size limit. Aggregate rather than paging through rows.
- The usual time column is `TimeGenerated`, but not every table has it, and some tables have no datetime column at all. Check the schema before filtering on time.
- Table and column names are case-sensitive. Custom tables end in `_CL`.
- Never run a bare `search` or `union *`: they span every table in the workspace and are slow or fail.
- A rejected query returns the engine's own message. "Failed to resolve scalar expression named 'X'" means column X does not exist in that table. "Failed to resolve table or column expression named 'X'" for a table means this workspace has no such table. Request the schema instead of retrying spellings.
````

### A.3 `apps/investigator/skills/defender-query/SKILL.md`

````markdown
---
name: defender-query
description: Facts about Microsoft Defender XDR advanced hunting — 30-day retention, the Timestamp column, the alert tables, result limits, and what its error messages mean. Loaded on the first Defender query or schema lookup.
---

# Querying Microsoft Defender advanced hunting

- Data goes back 30 days. That is a hard limit: a longer lookback returns nothing extra and no error. All times are UTC.
- The time column is `Timestamp` in every table. There is no `TimeGenerated` here; that is Sentinel's name for it.
- Alerts live in two tables joined on `AlertId`. `AlertInfo` has one row per alert (Timestamp, AlertId, Title, Category, Severity, ServiceSource, DetectionSource, AttackTechniques). `AlertEvidence` has one row per entity in that alert. Neither has an incident column, so the alerts of an incident cannot be gathered by query.
- Results return at most {{maxRows}} rows and have a fixed response-size limit. Rows are wide: project only the columns you need, because one unprojected table can exceed the limit on its own.
- Scope `search` and `union` to named tables, for example `search in (EmailEvents, IdentityInfo) "value"`. Unscoped forms span every table and fail on query size.
- A rejected query returns the engine's own message. "Failed to resolve scalar expression named 'X'" means column X does not exist. "Failed to resolve table or column expression named 'X'" for a table means this tenant does not hold it, because the workload is not licensed, so no spelling will work. Request the schema instead of retrying.
````

## Appendix B — Running the benchmark

**Run on the user's machine,** which has Docker and a `.env` with a provider key. Keep `.env`
identical between arms: the provider, model, thinking level and limits must not change.

**Arm A can run today.** It needs no PRD-13 code: the counting script reads traces. Run it at the
commit that will be tagged `bench/pre-skills`, currently `main` at 5b31046.

```bash
git checkout 5b31046            # later: git checkout bench/pre-skills
bun install && bun run infra:up && bun run data:bootstrap

ids=$(bun -e 'for await (const f of new Bun.Glob("fixtures/scenarios/*.json").scan(".")) console.log((await Bun.file(f).json()).startingAlertId)')

for draw in 1 2 3 4 5; do
  for id in $ids; do
    RUNS_DIR=bench/A INVESTIGATOR_TRACE=true INVESTIGATOR_TRACE_DIR=bench/A/traces \
      bun run investigate --alert "$id"
  done
done
bun run evaluate --runs bench/A
```

**Arm B** is the same loop at Phase 1's frozen commit, into `bench/B`. Then compare the arms:

```bash
bun scripts/query-outcomes.ts --compare bench/A bench/B
bun run evaluate --runs bench/B
```

**Throttling right after `data:bootstrap`** is the cluster settling (`CLAUDE.md`). Wait for it
before the first draw.
