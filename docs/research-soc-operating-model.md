# How SOCs Hand Over and Challenge a Call — Research

**Status:** Research note. Not a PRD. Compiled 2026-12-21 from three parallel research passes over
public sources. The full reports are kept locally in `.data/research/soc-operating-model-2026-12-21/`;
every claim there carries its URL and a sourced, snippet-only or inferred marker.
**Scope:** what a Tier 1 → Tier 2 handover must carry, how triage calls go wrong, and whether a
second agent should review the investigator's call.
**Feeds:** PRD-15 (the analyst window) now; a future reviewer-agent PRD and ADR later; roadmap §5.

**Caveats.**
- The SOC-specific numbers below come from single preprints: Alert-Bench and Aida (arXiv
  2610.10608), and Microsoft's phishing-triage trial (arXiv 2511.13860).
- Vendor figures are self-reported.
- Reddit and some vendor and MITRE pages refused the crawler. The practitioner view therefore rests
  on blogs, conference slides, a training handbook and one interview study.
- These sources were not re-checked when this note was compiled.

## Findings

**1. The handover packet is mostly settled, and PRD-15 already carries its core.** Across 17
sources that list what an escalation must contain, the most-requested fields are:

| Rank | Field | Asked by | In PRD-15 |
|---|---|---|---|
| 1 | Evidence, each with a pointer to its query or log | 10 | Found, with `qN` |
| 2 | The call and the reason for it | 9 | AGENT SAYS, Why |
| 3 | Entities, with their role | 9 | Entities, with state |
| 4 | Steps taken | 8 | Did, with `qN` |
| 5 | The time window examined | 7 | **No** |
| 6 | The alert and its rule | 6 | Alert |
| 7 | Priority re-assessed against asset criticality | 5 | **No** (needs org context) |
| 9 | What was ruled out, and why | 4–5 | Partly (Against) |
| 10 | Open questions | 3–4 | Open ?, with who |
| 11 | Scope beyond the alerted entity | 4 | **No** |

T2's first move is a short check of the handover: is it complete, in scope, and correctly
prioritised? An incomplete one goes back once. T2's main complaints are no scoping, missing
evidence and lost reasoning. QA of T1 closures works by having a second analyst re-judge a sample
from the same data and tracking how often they disagree. T1 typically gets 12–20 minutes per alert.

**2. Benign calls are where both people and agents fail, and where people over-trust.**
- In Microsoft's phishing-triage RCT, analysts shown the agent's verdict missed 46% of planted
  false negatives, against 17% without it. For planted false positives the gap was 6 points and
  not significant.
- A generic benign justification was enough to cause this.

**3. Missed attacks hinge on scope, baseline and missing data, not on the alerted event.** The
recurring patterns are:
- valid-account abuse;
- living-off-the-land and remote-management tools;
- low-volume sprays;
- checking only the alerted entity.

Above all, an empty or failed query gets read as "nothing happened". Okta spent 14 days without
seeing the downloads, because they were logged under an event id it never queried. Closure practice
makes this worse: "false positive" often hides "could not attribute", and Microsoft files "not
enough data to validate" under False positive.

**4. Challenge techniques reduce to one question.** Analysis of competing hypotheses, devil's
advocacy, the key-assumptions check and the premortem all ask the same thing: *what would we expect
to see if the other explanation were true, and did we look?* No vendor documented an alternatives,
assumptions or not-checked section. PRD-15's Against and Would flip already go further than the
products surveyed.

**5. Explanations alone raise acceptance whether or not the AI is right.** Over-reliance falls in
three cases:
- when checking a claim is cheap, as per-claim query links make it;
- when information is shown rather than only a recommendation;
- when the human commits before seeing the answer. Users dislike this design.

**6. A second agent helps only if it brings new evidence and independence.**
- No vendor reviews one agent with another: the reviewer is always a human.
- Same-context re-reading is harmful. On a 1,247-alert triage benchmark, Self-Refine repaired 16
  calls and broke 79; Chain-of-Verification repaired 25 and broke 132.
- Several things do help: tool-grounded critique (re-querying), a different model family, a reviewer
  that forms its own view before seeing the first verdict, and an explicit evidence standard for
  overturning.
- In the one SOC system with a separate judge (Aida), all 31 overturns were benign alerts escalated
  as malicious, and all were correct. Its "argue the opposite" agent added nothing significant on
  its own.
- Multi-round debate drifts towards conformity.

## What this means

### For the single agent and the analyst window (PRD-15)

Ranked by how many of the three passes converge on each:

1. **Typed absence.** A "nothing found" claim shows the outcome and window of the query behind it,
   e.g. `q11 empty · 16:39–24:00`. A truncated cited step is flagged on the Case tab, not only on
   the Investigation tab. A failed query gets no citation id, so it cannot be cited. Failures
   therefore show as a count of the checks that failed. All three passes agree. The data already
   exists in `classifyQueryOutcome`, `query_step` and the citations.
2. **The basis of a benign call.** Say whether a low call rests on positive benign evidence (a
   misfiring rule, authorised activity) or only on finding nothing. All three passes agree. It is
   also the best trigger for a later reviewer.
3. **Would flip as a checklist.** "If malicious, we would expect X", each item marked *checked,
   not found (qN)* or *not checked*. This is the reverse hypothesis in its cheapest form, and the
   "not checked" items are T2's to-do list. Two passes agree.
4. **The examined window and scope.** Which time windows and which entities the agent actually
   queried. The D4 digest already extracts both from the query text. Two passes agree.
5. **Uncited reasoning flagged.** A Why or Against with no query citation is marked, because a
   generic justification is what misled analysts in the RCT. Two passes agree.

Considered and left out:
- **"Escalate / close" routing in the view.** PRD-10 §3 fences recommended actions out, and the
  call label already implies the route.
- **Entities "seen in results but never queried".** Computing them means interpreting result rows,
  which AGENTS.md §10 keeps out of the tool and console layers. It would need a harness-side design
  and an ADR.
- **An assumptions list and enumerated alternatives.** Both are useful, but they are new model
  fields and belong to roadmap §5's 2.0 schema change. Item 3 covers their core.
- **The stop reason** (submitted vs. budget-forced). A budget-forced run has no submission today,
  so there is nothing to show on the Case tab.

### For a future reviewer agent

A sketch, to be framed and decided in its own PRD and ADR (AGENTS.md §15):

- **Run:** a second single-pass run through the same `harness.ts`, with a different system prompt
  and a different model family at peer strength.
- **Inputs, staged:**
  1. The alert and T1's pivot set (entities and windows); the reviewer forms its own view first.
  2. Re-executed citations and check outcomes.
  3. T1's verdict, last.

  The reviewer never sees T1's prose before it has a prior of its own.
- **Tools and budget:** a 3–5 query budget, with web tools off. The reviewer must run T1's Would
  flip checks and the cheapest test of the top untested alternative.
- **Output:** a `review` record beside T1's summary, never replacing it: `concur | escalate |
  de-escalate | needs-human`, the reviewer's own split, and new cited evidence.
- **Overturning needs new evidence.** A disagreement without new cited evidence becomes
  `needs-human`, not a flip.
- **No debate rounds.** Disagreements go to the human as a for/against pair.
- **Trigger:** every alert in the benchmark at first. Then a rule-based trigger: benign calls that
  rest on finding nothing, the mid band, high TP with no concrete evidence, plus about 10% sampled.
  Our own baseline errs towards over-calling TP, so the trigger should not be limited to benign
  closes.
- **Measurement:** on fixed T1 artifacts, as a paired transition matrix (repaired, broken, induced
  escalations, cost per repair), against a compute-matched control such as T1 self-consistency.
  The results become new `harm-check` members.
- **Workload:** report the share sent to `needs-human` as a primary metric. Aida's gain raised the
  human investigation load to 18.4%.
- **Benchmark additions:** planted false negatives with a generic benign rationale,
  similar-looking TP/benign pairs, and a data source made unreachable mid-run.
- **New `evaluate` measures:** escalation accuracy, missed escalations, and closures made without
  a query.
