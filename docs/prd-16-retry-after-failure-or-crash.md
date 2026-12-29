# PRD-16 — Retry after a failure or a crash

**Status:** Complete — 2026-12-29; every criterion ticked with evidence, build review findings fixed, merged in #108
**Produces:** ADR 013 §12 — an unfinished alert is tried again, across restarts, from the artifacts alone
**Amends:** ADR 013 §4 (when the artifacts may be read), §5 ("across processes the artifact still wins") and §10 (parking); PRD-10 AC10
**Full text:** `git show e4f48c6:"docs/prd-16-retry-after-failure-or-crash.md"` — docs: PRD-16 — Complete, 2026-12-29

`isophase investigate --watch` lost every alert whose investigation did not finish. The artifact is
written before the first model call, and any trace of an alert counted as seen, so a reboot, a
deployment or an out-of-memory kill dropped the alert for good, and two failures one poll apart did
the same when the model endpoint was away. SIGTERM never reached the running investigation: it waited
out the 15-second grace and left what a crash leaves. Nothing told anyone.

Done now means a completed result. `readAlertHistory` (`apps/investigator/src/seen-alerts.ts`) derives
everything else from `RUNS_DIR/*.json`: a failure or a crash is an attempt, repeated after 5 minutes,
1 hour and 6 hours; a clean stop is not, and is repeated at once. After
`WATCH_MAX_FAILURES_PER_ALERT` attempts, now 4 and counted across restarts, or 7 days after its last
start, an alert is given up; `isophase investigate --alert <id>` tries it once more. Retries start by
id, after new alerts, one at a time (`watch.ts`), and the abort signal itself cancels the running
investigation. `RUNS_DIR/.watch/status.json` (`watch-status.ts`) tells a monitor whether the loop is
alive, when the source last answered, what waits and what was given up, with no alert content. The
artifact's shape, the prompt and what `evaluate` scores did not change.

**Results.** Stop, kill, outage, the status file and the manual repeat were proven as real processes
against the lab with Claude Haiku 5.5 (`test/integration/watch-retry.e2e.test.ts`, opt-in with
`WATCH_E2E_TEST=true`, about twenty minutes). The schedule and the upgrade from a 1.2.1 directory run
in CI, the latter over artifacts captured from 1.2.1 (`test/fixtures/runs-1.2.1`).

**Amendments, one line each.** A1: a loop started beside a sweep that is still going leaves that
sweep's alerts to it until it ends or goes stale; D3 as written had both investigate them.

**Corrected during build.** §4.4 said every reader of `runs/` is non-recursive;
`scripts/comment-corpus.ts` is not, and skips the status file. Not in the PRD: a start refused because
attached consoles hold every run slot is not an attempt (ADR 013 §12).

**Final tally:** 8 ticked, 0 dropped, 0 carried, 0 open.

**Superseded non-goals.** §3 records what *this phase* did not do and does not bind later phases.
Nothing in it has been built since:
- Telling an outage from a bad alert, and holding the queue while the model is away: roadmap §16.
- Resuming an investigation half-way: roadmap §1.
- Retrying a failed publication; several loops over one runs directory; notifications; retries in the
  one-shot `investigate`; a failed token request that does not end the loop: still out, no entry.
