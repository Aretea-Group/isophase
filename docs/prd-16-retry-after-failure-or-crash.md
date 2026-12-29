# PRD-16 — Retry after a failure or a crash

**Status:** Approved — 2026-12-29, build approved ("Build the PRD below in this repository (Isophase), end to end. I have read it, and sending you this message is my build approval."); design reviewed 2026-12-29 (one round, six findings applied); build reviewed 2026-12-29
**Depth:** Standard. One app, a handful of files, no new outside system. It reverses part of an accepted decision record
and changes what an unattended loop does on its own, so it gets the full brief.
**Produces:** ADR 013 §12 (amendment)
**Amends:** ADR 013 §4 (when the artifacts may be read), §5 ("across processes the artifact still wins") and §10 (parking);
PRD-10 AC10

Written against v1.2.1 (`fcf357a`).

## 1. Purpose

`isophase investigate --watch` is meant to run unattended, but an alert whose investigation does not finish is lost.

- The artifact is written before the first model call and names the alert in `plannedAlerts`. At the next start

  `readSeenAlertIds` counts every planned or finished alert as seen, whatever became of it. A host reboot, a deployment or
  an out-of-memory kill in the middle of an investigation therefore drops that alert for good.
- Within one process, an alert is parked after two failures. The second try comes one poll later, so a model endpoint

  that is away for ten minutes uses up both, and after a restart the failed artifacts count as seen.
- Nobody is told. The alert has no verdict, the loop looks healthy, and on a quiet tenant there is no output at all that

  separates "nothing happened" from "stopped working".

With a self-hosted model or in a container these are ordinary events, not accidents.

## 2. Goals

1. **G1 — An unfinished alert is tried again,** after a failure, a clean stop or a crash, in the same process or the next,

   without anyone doing anything.

2. **G2 — Retrying is bounded.** An alert that fails every time stops after a fixed number of attempts, counted across

   restarts, and never holds up other alerts.

3. **G3 — Giving up is visible.** Alerts the loop has given up on can be read from a file, by a program.
4. **G4 — A monitor can tell quiet from dead.** The same file says when the source last answered and that the process is alive.
5. **G5 — No new state to keep.** What is retried is still derived from the run artifacts alone. The artifact's shape, the

   agent's prompt and what `evaluate` scores do not change.

## 3. Non-Goals

- **Telling an outage from a bad alert.** Every failed attempt counts the same (D3). Reading the cause out of provider error

  text is fragile, and spacing the attempts covers short outages without it.
- **Holding the queue while the model endpoint is away.** An outage longer than the retry schedule ends in "given up", which is

  visible, and one command repeats the alert (D7). A health check of the model belongs in its own change if this proves too little.
- **Resuming an investigation half-way.** A retry starts from the beginning.
- **Several loops over one runs directory.** Still one loop per directory (ADR 013).
- **Retrying a failed publication.** Unchanged: the finding is in the artifact.
- **Notifications.** Isophase writes the file; sending a message is the operator's tooling.
- **`investigate` without `--watch`.** One-shot sweeps behave as today.
- **A failed token request ending the loop.** It is classified as permanent today, also for a short network fault, and the

  process exits. With this PRD a supervisor's restart loses nothing, so it stays as it is.

## 4. Design

### 4.1 Decisions (locked)

- **D1 — "Done" means a completed result.** Only an alert with a result of status `completed` in some artifact is done. Any

  other trace of an alert is an attempt. This reverses ADR 013 §5's last paragraph.
- **D2 — The artifacts are the memory.** At start the loop reads `RUNS_DIR/*.json` and derives for each alert: done or not,

  attempts made, time of the last one. It reads them again only to settle a run that may still have been in progress (D3). No queue file, no database, nothing new to corrupt. *Alternative: a state
  file. Rejected: a second truth that can disagree with the artifacts after a crash, which is the case this is for.*
- **D3 — What counts as an attempt:**

  | What the artifact shows for the alert | Meaning | Counts | Then |
  |---|---|---|---|
  | result `failed`, error other than `InvestigationAbortedError` | timeout, model error, step limit, … | yes | retry, spaced (D4) |
  | run `failed`, alert planned, no result | could not start: alert not readable, unknown model, … | yes | retry, spaced |
  | run `running`, alert in progress, last written longer ago than the run's `limits.timeoutMs` plus one minute | crash or kill | yes | retry, spaced |
  | run `running`, alert in progress, written more recently | perhaps still running | not yet | read again at that time |
  | result `failed` with `InvestigationAbortedError` | clean stop, or cancelled by the operator | no | retry at once after a restart |
  | planned after the alert in progress | never started | no | ~~not seen: picked up if the source lists it~~ → while the run may still be running, left to it and read again with it; afterwards as before (2026-12-29, §8 A1) |

  A crash counts because the alert may have caused it. The staleness rule is the one the console already uses
  (`classifyRun`), so a run started from a console in the same directory is not mistaken for a crash.
- **D4 — Attempts are spaced and limited.** 5 minutes after the first failed attempt, 1 hour after the second, 6 hours after each

  later one. `WATCH_MAX_FAILURES_PER_ALERT` keeps its name, now means attempts in total across restarts, and its default goes
  from 2 to 4, which spans about 7 hours. The delays are constants, not settings.
- **D5 — A retry does not depend on the alert window.** The loop starts it by alert id, which `StartRequest` already allows, so an

  alert that has left the window or the listing in the meantime is still finished. This holds only for alerts that were
  started: a sweep stopped after 5 of 300 alerts must not turn into 295 investigations nobody asked for.
- **D6 — Attempts that are too old are not repeated.** If the last start, counted or not, is more than 7 days old when the loop reads it, the

  alert is given up instead. Without this, the first start after the upgrade would work through every failure on disk.
- **D7 — Giving up is final for the loop.** `isophase investigate --alert <id>` is the way to try once more; a completed result

  makes the alert done. No new command.
- **D8 — New alerts go first.** In each round the loop investigates new alerts, then retries that are due. Still one at a time.
- **D9 — A status file, `RUNS_DIR/.watch/status.json`.** Written by the loop by write-then-rename, on every change and once a minute.

  It is output only: Isophase never reads it back (D2). The subdirectory keeps it out of every `*.json` reader of `runs/`.
  Ids, times, counts and error class names only; no alert title, entity or model text, so a monitor may read it.

### 4.2 Assumptions (load-bearing)

- **A1** — An investigation has no effect that a repetition would double. The tools only read, and the published comment carries a

  marker that prevents a second one (ADR 013).
- **A2** — A provider that is briefly unavailable fails an attempt quickly rather than consuming the full timeout. If it does not,

  retries still work but cost up to `INVESTIGATOR_TIMEOUT_MS` each.

### 4.3 Design details

**Reading (`seen-alerts.ts`).** `readSeenAlertIds` becomes `readAlertHistory(runsDir, now)`, returning per alert `{ done, attempts,
lastAttemptAt, notBefore }`. It stays the one file allowed to read artifacts and still skips unreadable ones and `.archive/`.
ADR 013 §4 and the guard in `ground-truth-isolation.test.ts` allow that read only before the first investigation; §12 widens
it to this one function called again by the loop, still returning ids, counts and times only, never reachable from the
harness, the tools or the prompt. Artifacts that name another primary source than the current one (`config.source`) count for "done" as today, but
produce no retries. For a sweep over several alerts, only the first planned alert without a result can have been in progress.

**A clean stop must reach the running investigation.** Today it does not: the loop waits for the run (`await handle.settled`) and
calls `control.shutdown()` only after leaving the loop, so SIGTERM waits out the 15 s grace, `process.exit` follows, and the
artifact still says `running`, which looks like a crash. `runWatch` must call `control.shutdown()` as soon as the signal
aborts. The existing test hides this, because its stub settles at once.

**Loop (`watch.ts`).** The seen-set and the in-process `failures` and `parked` maps become one table of the above, fed at
start from the artifacts and then from `run_completed`, `run_failed` and `run_cancelled`. An alert in flight is claimed as today. In a
round, after the new alerts, every alert that is not done, not claimed, below the limit and past its next time is started by id.
An alert cancelled by the operator is not retried in the same process, as today; after a restart it is, because a cancelled run
and a cleanly stopped one leave the same artifact. If the current listing shows a retry with a status in `WATCH_SKIP_STATUSES`,
it is left alone. The spend ceiling applies to retries too. The round's log line gains `retried`, `waiting` and `given up`.

**Status file.**

```json
{
  "version": 1,
  "updatedAt": "…", "startedAt": "…",
  "state": "polling | investigating | waiting | backing-off | stopped",
  "lastSuccessfulPollAt": "…",
  "investigating": { "alertId": "…", "startedAt": "…" },
  "waiting": [ { "alertId": "…", "attempts": 1, "nextAttemptAt": "…" } ],
  "gaveUp":  [ { "alertId": "…", "attempts": 4, "lastAttemptAt": "…", "reason": "attempts | age", "lastError": "InvestigationTimeoutError" } ]
}
```

`updatedAt` moves every minute, also during an investigation, so a file that stands still means the process is dead. `stopped`
is written on every orderly exit, the one after a permanent poll failure included. A new process starts a new file without
`lastSuccessfulPollAt`, so under a supervisor that keeps restarting a failing loop `updatedAt` looks healthy. The README says so:
a monitor must remember the last poll time it saw, or treat a missing one as not healthy after a while. `gaveUp` lists entries from the last 30
days. A failed write is logged and does not stop the loop.

**Docs.** README (loop section, settings table, the status file with an example of what to alert on), `.env.example`,
`docs/architecture.md`, ADR 013 §12, `docs/README.md`.

### 4.4 Platform facts

None outside the repository. In the source at v1.2.1, **Verified 2026-12-29**: the early artifact (`execute-run.ts`,
`flushQueued("running")` before `investigateAlerts`), the seen-set (`seen-alerts.ts`), parking (`watch.ts`), start by id
(`control.ts`, `StartRequest`), SIGTERM not reaching the run in progress (`watch.ts`, `finally`; `index.ts`, `stop`), the staleness rule (`apps/console/src/view/run-list.ts`), ~~and that every reader of `runs/` uses the
non-recursive `*.json`~~.
→ corrected 2026-12-29: the console, `evaluate`, `queue:reset` and the loop do. The development script
`scripts/comment-corpus.ts` walks its roots recursively, so it opens `.watch/status.json` too; it skips any file without
`results`, so D9 stands.

## 5. Phasing

**Phase 1 — Retry.** ADR 013 §12, history from artifacts, the loop's table, spacing and limit.

*Exit:* AC1–AC6; `bun run check` green.

**Phase 2 — Status file, docs, release.** The file, the documentation, a minor release (1.3.0, `feat`).

*Exit:* AC7–AC8; `bun run check` green; the version is on npm.

## 6. Acceptance criteria

The lab is Mock Sentinel with the Kusto Emulator; the model is any real one.

- [x] **AC1** — Given the loop investigating a lab alert, When it receives SIGTERM and is started again, Then the process exits within the grace period leaving the run `interrupted`, and the new one investigates that alert at once to a completed result with no attempt counted. _(test: e2e, lab)_ _(evidence: apps/investigator/test/integration/watch-retry.e2e.test.ts:240 · `WATCH_E2E_TEST=true bun test apps/investigator/test/integration/watch-retry.e2e.test.ts -t "AC1 "` · 2026-12-29)_
- [x] **AC2** — Given the loop investigating a lab alert, When it is killed with SIGKILL and started again, Then it leaves the alert alone until the dead run's own timeout plus one minute has passed, then investigates it to a completed result, with one attempt counted. _(test: e2e, lab, short timeout)_ _(evidence: apps/investigator/test/integration/watch-retry.e2e.test.ts:264 · `WATCH_E2E_TEST=true bun test apps/investigator/test/integration/watch-retry.e2e.test.ts -t "AC2 "` · 2026-12-29)_
- [x] **AC3** — Given the model endpoint is down when a new alert arrives, When it comes back after the first failed attempt, Then the same process finishes the alert about 5 minutes after that attempt. _(test: e2e, lab)_ _(evidence: apps/investigator/test/integration/watch-retry.e2e.test.ts:287 · `WATCH_E2E_TEST=true bun test apps/investigator/test/integration/watch-retry.e2e.test.ts -t "AC3 "` · 2026-12-29)_
- [x] **AC4** — Given an alert that fails every time, once with a failed result and once because it can no longer be read from the source, When the loop runs and is restarted between attempts, Then there are exactly 4 attempts at the spacing of D4, the alert is then given up in every later process, and a new alert arriving in between is investigated without waiting for it. _(test: integration, real artifacts on disk, injected clock)_ _(evidence: apps/investigator/test/watch-retry.test.ts:183 · `bun test apps/investigator/test/watch-retry.test.ts` · 2026-12-29)_
- [x] **AC5** — Given an alert with one failed attempt that the source no longer lists, When its retry is due, Then it is investigated. _(test: integration)_ _(evidence: apps/investigator/test/watch-retry.test.ts:242 · `bun test apps/investigator/test/watch-retry.test.ts` · 2026-12-29)_
- [x] **AC6** — Given a runs directory written by 1.2.1 with completed, failed, interrupted and killed runs, some older than 7 days, When the new loop starts, Then no completed alert is investigated again, the recent unfinished ones are retried, the old ones are not, and the never-started alerts of a stopped sweep are investigated only if the source still lists them. _(test: integration, artifacts captured from 1.2.1 lab runs)_ _(evidence: apps/investigator/test/watch-retry.test.ts:381 · `bun test apps/investigator/test/watch-retry.test.ts` · 2026-12-29)_
- [x] **AC7** — Given a running loop, When the source answers, an investigation lasts longer than two minutes, an alert is given up, the source stops answering, the process is stopped or killed, and a supervisor restarts it with a wrong secret, Then `status.json` shows each of these, `updatedAt` stands still only while no process runs, `lastSuccessfulPollAt` is missing after the failing restart, and the file never holds an alert title or entity. _(test: e2e, lab)_ _(evidence: apps/investigator/test/integration/watch-retry.e2e.test.ts:341 · `WATCH_E2E_TEST=true bun test apps/investigator/test/integration/watch-retry.e2e.test.ts -t "AC7 "` · 2026-12-29)_
- [x] **AC8** — Given an alert that was given up, When `isophase investigate --alert <id>` completes it and the loop is restarted, Then the alert is done and no longer listed as given up. _(test: e2e, lab)_ _(evidence: apps/investigator/test/integration/watch-retry.e2e.test.ts:444 · `WATCH_E2E_TEST=true bun test apps/investigator/test/integration/watch-retry.e2e.test.ts -t "AC8 "` · 2026-12-29)_

## 7. Open questions

None.

## 8. Amendments

- **A1 — 2026-12-29 — the loop leaves a live sweep's alerts to it.** The build review found that D3's last row does not
  separate a sweep that stopped from one that is still going, so a loop started beside a sweep investigated everything the
  sweep had not reached yet a second time. Proposed: hold those alerts back until the sweep has ended or gone stale. Ordered
  in chat: "yes, add it to #108". Changes D3's last row, struck through in place. No criterion changes.
