# ADR 016 — Query skills and schema coverage

**Status:** Accepted

**Date:** 2026-12-15; §7–§9 added 2026-12-17 when PRD-13 was compressed to a stub. They record
PRD-13 D10, D12–D15, D18 and D21, which until then lived only in the PRD.

**Implements:** PRD-13 — Query skills and schema coverage

**Amends:**
- `AGENTS.md` §10, narrowly: query errors may gain appended schema facts (§6).
- ADR 005 §4 ("only table names enter model context"): coverage facts may join them, behind a
  recorded flag.
- ADR 010 §1: the source capability gains one optional operation, `getCoverage`.

## Context

Query guidance is a TypeScript string per source (`query-instructions.ts`), appended to the system
prompt the first time the agent uses that source. It works, but it is the wrong container for the
procedural knowledge and per-tenant memory the roadmap expects next.

In 2026 the open `SKILL.md` format (agentskills.io) is the standard container for such knowledge.
The common way of loading it is to let the model pick a skill by its description and read the file
itself. Measured evals report that a relevant skill was never loaded in 40–56% of cases. Pi 1.0
moved its skill loader out of `pi-agent-core` and into `pi-coding-agent`. There it discovers files
at runtime and assumes a file-read tool, which this agent does not have.

Separately, the agent cannot tell a table it may not query, or a table with no rows, from one that
simply had no match. On the one live workspace measured, about ten of 833 tables held data.

## Decisions

### 1. Skills are bundled files in the open format

- Each skill is `apps/investigator/skills/<name>/SKILL.md`, with agentskills.io frontmatter.
- A manifest imports the file as text, so it ships inside the single bundle (ADR 014).
- The frontmatter is validated when the module is imported. Nothing is discovered on disk at
  runtime, so the prompt hash can still be derived by reading source.

*Alternative:* Pi's `pi-coding-agent` loader, or runtime discovery from a skills directory, as an
operator wanting to add skills without a rebuild would argue for. It is rejected because it splits
the bundle and makes the condition key depend on the machine. Operator-supplied skills need their
own decision when someone asks for them.

### 2. The harness loads skills; the model does not choose

- A source's skills are loaded on its first schema or query use, the trigger the overlay already
  used.
- There is no `load_skill` tool.

*Alternative:* model-chosen loading through a sixth tool. It scales to many skills and spends no
tokens on skills that are not needed. It is rejected because:
- non-activation rates are high;
- two otherwise identical runs could see different prompts;
- ADR 005 §3 keeps the tool surface at five.

Revisit it when there are too many skills to force-load, and an eval shows a missed load causing a
failure.

### 3. Each skill is a named Pi system-message section

- The section is `skill:<name>`, its text wrapped in a `<skill>` tag.
- A skill two sources share is sent once.
- Whether a skill is loaded is read from the transcript.
- The `memory:` prefix is reserved for later.

*Alternative:* keep appending `content`, which is simpler and already works. It is rejected because
appended text can never be replaced or withdrawn, and per-tenant memory will need both. The cost is
that Pi's own wording around a section update is Pi's text. Only the Pi version in the condition key
covers it, and PRD-13 AC2 checks that the payload carries each skill once.

### 4. Coverage is an optional operation owned by the connector

- `getCoverage` lives on `SecurityDataSource`.
- Each connector writes its own fixed KQL or calls its own metadata endpoint. The harness never
  assembles KQL and never branches on source kind (ADR 010 §4, PRD-8 D7).
- A source without the operation behaves as today.
- These calls are not the agent's `query()`, so ADR 015's refusals do not apply to them, exactly as
  with `getSchema`. The only interpolated values are identifiers from the source's own metadata,
  each checked against a Kusto identifier pattern first.

*Alternative:* let the agent find coverage itself with queries. That is what it does today, and why
it reads empty tables as evidence. A second alternative is a semantic coverage tool, which
`AGENTS.md` §10 rules out.

### 5. Three states, and uncertainty errs toward showing

- **The states:** `available`, `empty` and `inaccessible`.
- **What "empty" means by default:** no rows at all. An operator may set an age threshold instead.
- **No alert-relative state.** There is no "stale" state and no state measured against the alert's
  time window, because tables that hold data but ingest rarely must stay searchable.
- **A table is `empty` only when a direct check proves it.** Azure's `Usage` table proposes
  candidates and never prunes a table on its own. A dropped union leg, a failed batch or a missing
  time column leaves the table `available`.

*Alternative:* a `stale` state (no rows within ±24 h of the alert). PRD-13's design review found it
mislabels the very tables that hold scored evidence, and the product owner removed it. A second
alternative, pruning on `Usage` alone, is cheaper. It is rejected because `Usage`'s span can be
shorter than a table's retention, while the agent's queries can read all of retention.

### 6. Tools repair what rules cannot, by appending facts and never rewriting

A failed query's error keeps the engine's message verbatim. It gains the leading table's real
columns, closest to the unresolved name first. A mistyped table name in `get_security_schema` gets
the five closest names back. With more than one active source, the `source` argument becomes an
enum of their ids; with one, it is not offered at all (PRD-13 §12 A4: the model wrote queries and
table names into it, and the engine's error did not name the allowed values).

*Why:* the maintainer's pilot of 64 traces is the evidence. After the current guidance, 13 of 20
failed queries were made-up Defender columns, 12 of them with the correct schema already in
context and "Only listed columns exist." in the prompt. A published study saw a "never invent
columns" rule make column errors more frequent. Prompt text does not fix this; the tool can.

*Alternative:* another prompt rule, which is cheaper and keeps the tool output verbatim. It is
rejected on that evidence. A second alternative is rewriting or "fixing" the query in the tool. It
is rejected under `AGENTS.md` §10: the model repairs its own query; the tool only reports facts the
source itself holds.

### 7. Coverage is cached per underlying call and never blocks an investigation

- **One lifetime per call, in the connector instance.** The inventory (Azure `/metadata`, the
  Defender `getschema` union) lives 6 hours and yields tables, columns and `inaccessible`. The
  empty check (Azure `Usage` plus confirmation, the Defender `take 1` union, Mock Sentinel's
  `/coverage`) lives 1 hour and yields `empty`. A fact is always derived from the same cached
  response as the facts it pairs with, and an investigation inside both lifetimes makes no coverage
  call. This also retired the Azure metadata cache that never expired.
- **Concurrent requests share one in-flight call; failures are never cached.** A failed call is not
  re-issued for 5 minutes, so a 429 is never answered with a full re-confirmation.
- **A 20-second budget per source bounds the wait, not the work.** When it elapses, the
  investigation proceeds with the source's full table list and records `failed`, while the shared
  call runs on and fills the cache for the next investigation.
- **Azure confirmation is batched:** 200 legs to a query, four queries at once. A failed batch leaves
  only its own tables `available` (§5).

*Why:* coverage is an aid. A watch loop must never wait on it or pay for it twice an hour, and a
throttled tenant must not be hit harder because coverage failed.

*Alternative:* fetch coverage once per process. It is cheaper, but a long-running watch loop would
show a stale picture for days.

### 8. Operator settings in `config`, counters on the result, never table names

- **Two settings.** `INVESTIGATOR_SCHEMA_COVERAGE` (default off) and
  `INVESTIGATOR_SCHEMA_PRUNE_AFTER` (an ISO 8601 duration, default unset) are recorded as
  `config.schemaCoverage` and `config.schemaPruneAfter`. ADR 008 hashes `config` whole, so both are
  condition axes, and `evaluate` shows them as `off`, `on` or `on/<duration>`.
- **Coverage stays off by default.** Its audience is a developer working against a real tenant, not
  the SOC analyst in production (PRD-13 §12 A6).
- **A set threshold is guarded.** A table with no usable time column is never pruned by age. The age
  prune is skipped for an investigation whose alert is older than the threshold, since the
  threshold is measured from now, not from the alert. Every skip is recorded.
- **Per-alert counters, not on `config`.** Each result carries `schemaCoverage` per source:
  `outcome` (`applied`, `failed`, `off`, `unsupported`), `agePrune`, and the `available`, `empty`
  and `inaccessible` counts. Putting per-alert values in `config` would split every cell of the
  condition key. A flag-on draw whose coverage `failed` saw flag-off context, so `evaluate` counts
  such draws and leaves them out of the cell's scores.
- **Query outcomes are classified and counted.** Each result carries `queryOutcomes`, per-class
  counts in classes taken from the maintainer's pilot (`apps/investigator/src/query-outcomes.ts`).
  The classifier reads the engine's message before §6's appended text, and
  `scripts/query-outcomes.ts` applies it to traces, older ones included. The agent never sees the
  classification.

*Why:* ADR 008's comparability. Anything that changes what the agent sees must move the condition
key, and anything that varies per alert must stay out of it.

### 9. A retention notice, never a prune

With coverage on, a source whose retention is known gets one line in its `<table_coverage>` block
when the alert is older than that retention: "This alert is older than this source's <N>-day
retention; its telemetry may already have expired." Defender's 30 days is the only known retention.
Azure's `/metadata` carries none, so Azure gets no notice. The notice needs no coverage call, never
blocks the investigation, never removes a table, and is counted on the result. Its template is
hashed.

*Why:* in the pilot, 40 of 73 zero-row results came from alerts past retention, read as clean
evidence. An analyst can still have a reason to look at an old alert, so the agent is told, not
stopped.

*Not measured:* the Defender comparison could not separate the notice from the hidden tables
(PRD-13 §12 A6). It stays as the real-world guard, where an alert past retention is the exception.

## Consequences

- **The prompt hash moved twice.** Skills and coverage ship in one release, and PRD-13 §12 A4 moved
  the hash a second time when `source` left single-source schemas. Every coverage template and
  constant is hashed, and the two operator settings are recorded in `config`, so `evaluate`
  separates every new condition.
- **Azure has no `inaccessible` state.** Its `/metadata` carries no permissions deny list
  (PRD-13 §4.4 F4), so a table the identity may not read is simply not listed.
- **The lab cannot score coverage.** Every lab table holds data, so coverage has to prove its value
  on live tenants. A set age threshold must not be used for scored runs, because lab eras span 2019
  to 2026.
- **A reserved seam for memory.** Memory itself remains an `AGENTS.md` §2 non-goal and needs its own
  PRD.

## References

- PRD-13
- ADR 005 §3–§4, ADR 008, ADR 010 §1 and §4, ADR 014, ADR 015
- `docs/roadmap.md` §3
