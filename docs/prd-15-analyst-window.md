# PRD-15 — The analyst window

**Status:** Complete — 2026-12-22; every criterion ticked with evidence, build review findings fixed, merged in #98 and #99, released in 1.2.0
**Produces:** ADR 018 — The analyst window and its assessment contract (§1–§8, and its amendment for entity roles)
**Amends:** ADR 005 §1 (submission fields), ADR 008 §1 and §6 (bounded cited query text in the artifact), `AGENTS.md` §10 (a result leads with its citation id), ADR 013 §2 and §8 (the comment states the assessment in words), and the PRD-3/PRD-5 tab set; roadmap §5's evidence citations and analyst-facing rework are delivered
**Full text:** `git show 487107fcc2dc:"docs/prd-15-analyst-window.md"` — feat(console): thin rules between the Case tab's sections (PRD-15 §12 A8), 2026-12-22

The console showed the agent's 13 calls twice, as a turn tree and a flat list, and said neither what
a query asked nor what it found; an empty count looked like a hit. The Verdict tab led with a
likelihood bar, put the rule's severity beside the agent's call, and in 239 of 248 low-TP runs
headed "FOR — TRUE POSITIVE" over an argument against it. Impact was wrong on 23 of 24 read-only
AWS draws, 65 runs cited documentation as evidence, and the Defender comment cut the narrative
mid-sentence and claimed the artifact held the queries. Nothing tied a claim to the query behind it.

Shipped 2026-12-22 in 1.2.0. The console has three tabs: **Case** (`apps/console/src/view/case.ts`)
gives the alert facts, entities with roles, Looked at, the call as words, Why, Against, Would flip,
Still open and Found/Did with citations; **Investigation** (`view/investigation.ts`) shows each call
as a check with its purpose, source, outcome class and cited mark; **Raw** is the transcript. The
submission gained `wouldFlip`, `openQuestion`, `entities`, a conditional `benignBasis` and a
required query `purpose` (`apps/investigator/src/contracts/summary.ts`); results lead with `[qN]`
or `[wN]` (`tools/citations.ts`), and the artifact keeps up to eight cited queries' text. The
classifier, bands, digest, window formatter and Looked at rules live in `@soc/contracts`. The comment
(`apps/investigator/src/publish.ts`) states the assessment in words, never a percentage or impact.
`evaluate` reports the contract columns and scores as before. Prompt hash, single-source
Sentinel: `8774b5a3bbb9`; submission hash `adc1b8e6078a` (both since A6).

**Results.** Harm check on Claude Haiku 5.5, 14 scenarios × 3 draws per arm (ADR 018 §7): no
member worse after Holm, Brier 0.122 → 0.085, band accuracy 8/14 → 9/14. Every query step carried a
purpose (355/355); 161/161 evidence items resolved a citation, 98% to the table they name. The cost:
submit rejections 1.3 → 6.0 a run, turns 7.1 → 12.1, spend doubled, 2 of 42 draws stopped without
submitting — mostly display caps (`wouldFlip[].expect` ≤36 broken 108 times). Not re-run since A6.

**Amendments, one line each.** A1: the rule under the tab strip takes the call's colour. A2: AC8's
forbidden-word check reads only the renderer's own words. A3: the full comment's Looked at line
moved to Phase 3. A4: a second prompt revision (`<Table>: <fact> [qN]`) and a third pilot, which
passed 16/16. A5: a turn's reasoning wraps to three lines. A6: entities carry a role (`affected`,
`source`, `involved`, `unknown`), not a verdict; hashes moved; harm check not re-run. A7: Looked at
is one line per source. A8: thin rules between the Case tab's sections, which moved AC3's
worst-case first screen from 26 to 28 rows.

**Assumptions corrected in build.** A2 (the contract does not raise turns or rejections
materially) was false: see Results. A4 (the first screen fits 26 rows at every cap) held until A8.
A5 (compromised entities readable off each scenario) gave way to roles in A6. A7 (the digest finds a
window on almost every run) needed the scalar-`let` and any-datetime-column rules: 18% → 1% of runs
without one. A8 (`nothing-found` gets used): 5 calls, 3 of them on malicious scenarios.

**Platform facts kept here.** F1: Graph caps an incident comment at 1,000 characters. F2: Defender
keeps blank-line paragraphs (AC17); item lines are unverified. F3: Pi returns nested TypeBox
violations as correctable tool errors (AC10). F4: Claude Haiku 5.5 accepts the extended schemas;
`gpt-5.6-luna` is unverified. F5: OpenTUI's test renderer captures what the terminal draws.

**Final tally:** 22 ticked, 0 dropped, 0 carried, 0 open, and the twelve-item legacy-removal
checklist done. AC8's "no forbidden word" bullet amended by A2; AC3's row budget by A8. All three
open questions resolved (Phase 3 did not wait for the study; Haiku for credits; AC17 ran).

**Superseded non-goals.** §3 records what *this phase* did not do and does not bind later phases.
Nothing in it has been built since:
- Benign True Positive as a scored class, a timeline, enumerated hypotheses: roadmap §5, for 2.0.
- Improving `impact`, which the window no longer shows; retiring `tpReason`/`fpReason`: roadmap §5.
- A reviewer (T2) agent: its own PRD and ADR; sketch in `research-soc-operating-model.md`.
- Scoring `benignBasis`: the company world on `local/benchmark`.
- The T1/T2 analyst study: roadmap §5. Queue sorting and routing: roadmap §6.
- Writing to Defender: PRD-10 §3 stands; roadmap §15 asks whether tags should reopen it.
- Reading entities from result rows, interpreting results beyond the shared classifier, comparing
  cited KQL with `discriminatingEvidence`: ruled out by `AGENTS.md` §3 and §10.
- The trace default: unchanged; CLI and `--watch` runs still trace only with `INVESTIGATOR_TRACE`.
