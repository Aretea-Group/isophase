# PRD-13 — Query skills and schema coverage

**Status:** Draft — design reviewed 2026-12-15 (two rounds), awaiting build approval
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
      never pruned by age. If Phase 0 finds per-table retention in `/metadata`, confirmation may be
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
  in the same phase as D6's hash move. No scored or baseline run is taken between Phase 1 and
  Phase 2 exit, and the release is tagged only after Phase 2. Nothing that changes the agent's
  view lands outside the one hash move.
- **D17 — ADR 016** records D2–D4 (skills mechanism) and D7–D9 (coverage boundary).

### 4.2 Assumptions (load-bearing)

- **A1** — Removing about 820 empty table names from turn 0 reduces queries against empty tables
  and does not hide evidence the agent needed. *Tested by AC6 and §6.*
- **A2** — Force-loading about 700 words of skill text per source is worth its tokens: on the 14
  scored scenarios, query error rate and the share of wrong answers do not get worse. *Tested by
  §6 after build; not an acceptance gate.*
- **A3** — In the Training Lab, every table holds data. With the default threshold, flag-on turn 0
  is therefore identical to flag-off, and the lab cannot measure coverage at all. Its value is
  shown live only.
  - **A threshold does change lab turn 0.** Lab eras span 2019 to 2026, so any realistic threshold
    prunes tables that hold scored evidence. Scored runs must not set one.
  - **Rendering is proven another way:** by AC15 against a scripted source.

### 4.3 Design details

**Skill content (G2).** `kql-investigation` stays at or under 450 words. Each source skill stays at
or under 250. Each rule is one instruction plus a one-clause reason, highest value first:

1. Bound every query by the alert's own times with explicit `datetime()` bounds or `between`, not
   `ago()`.
2. Filter by time and entity on each side before a `join` or `union`. Project the keys and needed
   columns only.
3. Always write `kind=`, because the default `innerunique` drops duplicate left rows. Use `inner`
   for all matches, `leftouter` to keep unmatched rows, and `leftanti` to test absence.
4. Before trusting counts that come out of a join, compare `count()` with `dcount(Key)`. If they
   differ, rows multiply.
5. Collapse snapshot tables with `arg_max(<time>, *) by <stable id>` before joining.
6. Join on stable identifiers (object id or SID, device id, message id), not display names. Treat an
   IP match as coincidence until a second identifier corroborates it.
7. A truncated result is the first N rows. Never take a count, maximum or absence from it.
8. A query that errored or timed out is a gap. Narrow it, or report the question as unchecked.
9. `==` and `in` are case-sensitive; use `=~` and `in~` for names. `has` matches whole terms and
   `contains` matches substrings.
10. `union isfuzzy=true` hides missing tables, so add `withsource=` to see which tables
    contributed.

The one code snippet allowed uses placeholders (`T1`, `Key`). Today's rules (schema first, never
guess columns, `| count`, named aggregates, read the engine's error) move into the skills
unchanged in meaning.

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
  AC12 depend on it. Phase 0.
- **F4 — The Azure `/metadata` response carries a per-table `timespanColumn` and a `permissions`
  deny list,** today discarded at `azure.ts:41-55`. *Unverified* — AC6 depends on it. Phase 0.
- **F5 — Defender silently drops unresolvable legs inside `union isfuzzy=true`.** *Verified*
  through PRD-8's live probe and `getSchema` in production since then.
- **F6 — Defender coverage fits the quota.** A union of up to 41 legs (`ADVANCED_HUNTING_TABLES`,
  `defender.ts:83-125`), once per hour, fits the tenant CPU quota without throttling a watch
  loop. *Unverified* — AC7 depends on it. Phase 0.
  `docs/research-defender-api.md` (45 calls/min, 3 min, 50 MB) and Microsoft's current pages
  (10 min, 64 MB) disagree on the limits.

## 5. Phasing

**Phase 0 — Live probe.** Against the live Azure workspace and the Defender tenant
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
here.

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

*Exit:* AC6, AC7 and AC12 green, plus the §6 live numbers.

## 6. Success criteria / Metrics

- **Live, Azure.** Turn-0 table-block tokens on the measured workspace: baseline 4,751 for both
  sources, target under 1,000 for Azure. Queries per investigation against `empty` tables: flag
  off vs flag on, same alerts. Both are read from traces.
- **Lab.** On 14 scenarios × 3 draws, compare the new prompt hash with the last tagged condition:
  - query error rate;
  - `toolCalls.query_security_data`;
  - verdict accuracy.

  This is a spend decision under roadmap §7, not a build gate. A flag-on versus flag-off lab
  comparison would measure nothing (A3).
- **Join baseline.** Before Phase 1, count the `join`s written without `kind=` across the existing
  traces under `runs/`. Count again after. None of the 14 scenarios' discriminating queries joins,
  so the lab can show the join rules do no harm, not that they help.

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
      - turn 0's `<available_tables>` holds every table Phase 0 proved to hold rows, at any age;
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

## 10. Open questions

- **Q1** — Should the lab gain empty distractor tables, so A1 becomes scorable? It
  changes the corpus identity and every condition key: its own decision, after Phase 3's live
  numbers.
- **Q2** — When does the flag become the default? Not before AC6 and AC7 and the §6 live numbers.
  Defender runs are unscored, so the case there rests on traces, not scores.
- **Q3** — AC2 and A2 need a paid model call. AC2 is one alert. A2's lab comparison is roadmap §7
  spend and is not a gate.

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
