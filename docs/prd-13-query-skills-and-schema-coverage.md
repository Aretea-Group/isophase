# PRD-13 — Query skills and schema coverage

**Status:** Complete — 2026-12-17; every criterion ticked with evidence, build review findings fixed, merged in #94
**Produces:** ADR 016 — Query skills and schema coverage (§1–§6 the design, §7–§9 the coverage cache, settings, counters and retention notice)
**Amends:** `AGENTS.md` §10 (query errors may gain appended schema facts), ADR 005 §4 (coverage facts join table names in turn 0), ADR 010 §1 (`getCoverage`); roadmap §3's "A KQL skill" and "Schema discovery at investigation start" v0 are delivered
**Full text:** `git show b9b6a4026dac:"docs/prd-13-query-skills-and-schema-coverage.md"` — docs(prd): PRD-13 §12 A6 — coverage is a developer aid; AC24 read correctly, 2026-12-17

The agent read a table the workspace lacks, a table the tenant may not query and a table with no
rows as the same negative evidence. On one live workspace 833 tables were listed and about ten held
data, so it was invited to query hundreds of empty tables and read zero rows as exonerating. Its
query guidance was a TypeScript string per source. The maintainer's 64-trace pilot showed what
failed after that guidance: made-up Defender columns with the right schema already in context,
table names passed as `source`, `first` as an alias, and 73 of 147 successful queries returning
zero rows, 59 of them from expired data or empty tables.

Shipped 2026-12-17. Guidance is three bundled agentskills.io files under
`apps/investigator/skills/` (`kql-investigation`, `sentinel-query`, `defender-query`), loaded by the
harness as named Pi sections on a source's first use (`apps/investigator/src/skills.ts`). A failed
query's error gains the table's real columns, closest first; a mistyped table name gets the five
closest; `source` is offered only when several sources are active. Every result carries
`queryOutcomes` (`apps/investigator/src/query-outcomes.ts`). Behind `INVESTIGATOR_SCHEMA_COVERAGE`,
off by default, turn 0 lists only tables holding data and names those not queryable
(`coverage.ts`, `coverage-text.ts`; `getCoverage` in `packages/sentinel-client/src/` for Mock
Sentinel, Defender and Azure). `INVESTIGATOR_SCHEMA_PRUNE_AFTER` adds an opt-in age threshold.
Prompt hash, single-source Sentinel: `9b3097c77036`; label `soc-triage-v13-source-when-several`.

**Results.** Lab harm check (14 scenarios × 3 per arm): no class worse after Holm, Brier 0.147 →
0.140, `tool_argument` 10 → 0 and `reserved_word` 14 → 0. Defender, coverage off vs on (14 alerts ×
3): failed or zero-row calls on empty or unqueryable tables 3.12 → 0.00 per investigation; side
effect, `unknown_column` 16 → 51 on tables holding data, each recovered on the next call. Azure: 20
of 859 tables shown as holding rows.

**Amendments, one line each.** A1: the default empty check uses no time column, so it works on any
tenant; age pruning is opt-in. A2: no Defender bench (one recent alert); the column repair ships as
low-risk, and AC18's G7 clause is dropped. A3: live off-vs-on comparison dropped; AC7 runs on aged
alerts. A4: `source` only with several sources after the lab check failed on it; Defender
comparison reinstated, so AC19 (Defender half) and AC24 return. A5: Azure coverage built on the
workspace's 28-day-old alert; AC12's age clause reads "a threshold shorter than the alert's age".
A6: coverage is a developer aid; the flag stays off, Q1 and Q2 answered.

**Assumptions corrected in build.** A4 (column repair improves the next call) was not measured:
A2 dropped the bench, and AC22's replay stands instead. A1, that hiding empty tables hides no
evidence, held on Defender (AC19).

**Platform facts kept here.**
- **F1:** Bun bundles a `.md` text import into `dist/cli.js`, and `Bun.YAML` reads frontmatter.
- **F2:** Pi 1.1 replaces a system-message section by name, and `null` removes it.
- **F3:** Azure `Usage` names tables that ingested within its span, but not itself, so `Usage` alone
  must never prune.
- **F4:** Azure `/metadata` has `timespanColumn` on every table but no permissions list and no
  retention, so Azure has no `inaccessible` state and no retention notice.
- **F5:** Defender's `union isfuzzy=true` drops unresolvable legs silently.
- **F6:** the 41-leg Defender union takes 4–9 s, unthrottled.
- **F7:** live tests run in the provisioned NixOS environment; secrets stay out of the repo.

**Final tally:** 24 ticked, 0 dropped, 0 carried, 0 open, and the four-item legacy-removal checklist done. Within criteria: AC18's G7 clause dropped
(A2), AC19's Azure half dropped (A3), AC12's age clause amended (A5). Q3 (spend) was settled by the
runs. Q4 (a no-guidance arm) and Q7 (tuning to Azure error wording) are on roadmap §3.

**Superseded non-goals.** §3 records what *this phase* did not do and does not bind later phases.
Nothing in it has been built since:
- Memory of any kind: `AGENTS.md` §2 and roadmap §1. The `memory:` section prefix is reserved (ADR 016 §3).
- A `load_skill` tool: rejected (ADR 016 §2); revisit when there are too many skills to force-load.
- Sample values, text search over names, moving the table list ahead of the alert: roadmap §3.
- Correlation keys: ruled out by `AGENTS.md` §10. A "stale" state: rejected (ADR 016 §5).
- Empty lab tables, flag on by default: answered no (A6).
- Checking column references before sending: roadmap §4, with the KQL parser.
- Basic and Auxiliary plan tables: roadmap §3. Coverage in the console; the ARM tables API (ADR 009): not planned.
