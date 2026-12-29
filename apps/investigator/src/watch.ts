import type { SecurityAlert } from "@soc/contracts";
import { alertWindowMs } from "@soc/sentinel-client";

import { classifyPollError, nextDelayMs } from "./backoff.ts";
import { runCostUsd } from "./contracts/run.ts";
import type { ControlEvent, InvestigationControl } from "./control.ts";
import { retryDelayMs, type AlertHistory } from "./seen-alerts.ts";
import type { WatchSnapshot } from "./watch-status.ts";

/**
 * The unattended loop (PRD-10 §4.1 D2, §4.2).
 *
 * A role of the investigator binary rather than a fourth app: it consumes `InvestigationControl`,
 * which ADR 007 already names a non-in-process implementation as the intended second consumer of,
 * and it adds no second execution path. Everything it needs beyond that interface is injected, so
 * the whole loop is testable without a clock, a tenant or a model.
 */
export interface WatchOptions {
  pollIntervalMs: number;
  /** ISO 8601 duration the primary source draws its queue from. */
  alertWindow: string;
  /**
   * How many poll intervals the window must cover (PRD-10 §4.1 D10).
   *
   * The invariant `window >= k * interval` is what makes a sweep complete rather than lossy: an
   * alert created just after one poll must still be inside the window at the next one, with slack
   * for a cycle that ran long. Asserted at startup because the failure is silent — alerts are never
   * investigated and nothing reports that they were missed.
   */
  windowIntervalRatio: number;
  /** Stop when this much has been spent, completed or not. Unattended means nobody notices the bill. */
  spendCeilingUsd?: number;
  /** Give an alert up after this many attempts, counted across restarts (PRD-16 D4). */
  maxFailuresPerAlert: number;
  /**
   * Vendor status strings to skip, supplied by the operator (PRD-10 §4.1 D11).
   *
   * Never a hardcoded comparison: `SecurityAlert.status` is verbatim from the source (ADR 010 §2),
   * so `status !== "resolved"` here would be a branch on source kind in disguise. Empty by default —
   * a wrong default silently skips alerts, which is worse than a visible cost.
   */
  skipStatuses: ReadonlySet<string>;
  /** Alerts requested per cycle. Receiving exactly this many is the truncation signal. */
  listLimit: number;
  /**
   * Ceiling on a single backoff wait (ADR 013 §11).
   *
   * Load-bearing for the window invariant below, not just for patience: backing off widens the
   * *effective* interval between polls, so a cap larger than the window lets alerts age out while
   * the loop is waiting — the exact silent loss `assertWatchWindow` exists to prevent.
   */
  backoffMaxMs: number;
  /** Stop after this many cycles. Undefined runs until cancelled; tests pass a number. */
  maxCycles?: number;
}

export interface WatchDeps {
  control: Pick<InvestigationControl, "listAlerts" | "start" | "subscribe" | "shutdown">;
  /**
   * What the run artifacts say about each alert (PRD-16 D2). Called once before the first poll, and
   * again only to settle a run that may still have been in progress. Passed in because reading
   * `runs/` is the caller's business — the CLI has a directory, a test has a literal.
   */
  readHistory: () => Promise<Map<string, AlertHistory>>;
  now: () => number;
  /** Told of every change of state, for the status file (PRD-16 D9). */
  onStatus?: (snapshot: WatchSnapshot) => void;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
  signal?: AbortSignal;
}

export class WatchConfigurationError extends Error {
  override readonly name = "WatchConfigurationError";
}

/**
 * Refuse a configuration that would silently lose alerts (PRD-10 AC18).
 *
 * Separate from `runWatch` so the CLI can fail before authenticating to anything, and so the
 * failure is a value a test can assert on rather than a process exit.
 */
export function assertWatchWindow(options: WatchOptions): void {
  const windowMs = alertWindowMs(options.alertWindow);
  /**
   * The *effective* gap between polls, which is the backoff cap when that exceeds the interval.
   *
   * Checking the interval alone would pass a loop that is safe while healthy and lossy the moment
   * it backs off — and backing off is exactly when a tenant is least able to tell you that alerts
   * are being missed.
   */
  const effectiveIntervalMs = Math.max(options.pollIntervalMs, options.backoffMaxMs);
  const required = effectiveIntervalMs * options.windowIntervalRatio;
  if (windowMs < required) {
    const driver =
      effectiveIntervalMs === options.pollIntervalMs
        ? `${options.pollIntervalMs} ms poll interval`
        : `${options.backoffMaxMs} ms backoff ceiling (longer than the ${options.pollIntervalMs} ms interval)`;
    throw new WatchConfigurationError(
      `The alert window ${options.alertWindow} (${windowMs} ms) is shorter than ` +
        `${options.windowIntervalRatio} × the ${driver} (${required} ms). ` +
        "An alert created between two polls would age out of the window before either saw it. " +
        "Widen the window, shorten the interval, or lower the backoff ceiling.",
    );
  }
}

/**
 * Say when the ceiling cannot do its job.
 *
 * A model behind `LLAMA_SERVER_*` has no price list, so its cost is recorded as $0. Right for a
 * machine of one's own, and silently wrong for a paid service that speaks the same protocol.
 */
export function unpricedCeilingWarning(
  provider: string,
  spendCeilingUsd: number | undefined,
): string | undefined {
  if (provider !== "llamacpp" || spendCeilingUsd === undefined) return undefined;
  return (
    `[watch] WATCH_SPEND_CEILING_USD is set, but provider "llamacpp" has no price and every ` +
    "investigation on it counts as $0, so the ceiling will not stop the loop. If " +
    "LLAMA_SERVER_BASE_URL is a paid service, set a limit there."
  );
}

/** What one cycle did, returned so the caller can assert on it and the loop can report it. */
export interface CycleReport {
  seen: number;
  skippedAlreadyRun: number;
  skippedByStatus: number;
  /** New alerts started this cycle. */
  started: string[];
  /** Alerts started again this cycle, by id (PRD-16 D5). */
  retried: string[];
  /** Alerts that will be tried again later. */
  waiting: number;
  /** Alerts the loop will not try again. */
  gaveUp: number;
  truncated: boolean;
  /** Distinct vendor status values observed, so `WATCH_SKIP_STATUSES` can be configured (AC23). */
  statusValues: string[];
  haltedOnSpend: boolean;
  /** How long this cycle waited before polling, after a failure. Zero on a healthy cycle. */
  backoffMs: number;
}

/** How long a given-up alert stays in the status file and the cycle line. */
const GAVE_UP_REPORTED_MS = 30 * 24 * 60 * 60_000;

const iso = (at: number): string => new Date(at).toISOString();

const SETTLING_EVENTS: ReadonlySet<ControlEvent["type"]> = new Set([
  "run_completed",
  "run_failed",
  "run_cancelled",
]);

const UNTRIED: AlertHistory = {
  done: false,
  attempts: 0,
  lastAttemptAt: 0,
  notBefore: 0,
  unsettled: false,
  expired: false,
};

/**
 * Poll, investigate what is new, repeat what is due, report, sleep.
 *
 * "New" is the sliding window intersected with "no artifact says it was started" (PRD-10 D10), and
 * "due" is read off the same artifacts (PRD-16 D2). Neither writes state — which is what keeps D6's
 * removal of state management honest rather than moving the state somewhere else.
 */
export async function runWatch(options: WatchOptions, deps: WatchDeps): Promise<CycleReport[]> {
  assertWatchWindow(options);

  const { control, log, now } = deps;
  // A function, not a narrowed read: `signal.aborted` flips underneath the loop, and TypeScript
  // narrows it to `false` after the first check inside a block it believes is synchronous.
  const aborted = (): boolean => deps.signal?.aborted === true;
  /** Every alert that was ever started: from the artifacts first, then from the control's events. */
  const history = await deps.readHistory();
  /** Runs in flight, by run id. Holds an alert back between `start` and the event that settles it. */
  const inFlight = new Map<string, string>();
  /** Cancelled by the operator, who knows why it stopped. Held back for the process lifetime. */
  const cancelled = new Set<string>();
  const reports: CycleReport[] = [];
  /** Consecutive failed polls. Reset on the first success, so backoff is not sticky. */
  let pollFailures = 0;
  let spentUsd = 0;
  let reportedStatusValues = false;

  const claimed = (alertId: string): boolean =>
    cancelled.has(alertId) || [...inFlight.values()].includes(alertId);
  const isGivenUp = (entry: AlertHistory): boolean =>
    !entry.done &&
    !entry.unsettled &&
    (entry.attempts >= options.maxFailuresPerAlert || entry.expired);
  const isWaiting = (alertId: string, entry: AlertHistory): boolean =>
    !entry.done && !isGivenUp(entry) && !claimed(alertId);
  const isDue = (alertId: string, entry: AlertHistory): boolean =>
    isWaiting(alertId, entry) && !entry.unsettled && now() >= entry.notBefore;

  const waiting = (): [string, AlertHistory][] =>
    [...history].filter(([alertId, entry]) => isWaiting(alertId, entry));
  const gaveUp = (): [string, AlertHistory][] =>
    [...history].filter(
      ([, entry]) => isGivenUp(entry) && now() - entry.lastAttemptAt <= GAVE_UP_REPORTED_MS,
    );

  const startedAt = iso(now());
  let state: WatchSnapshot["state"] = "polling";
  let lastSuccessfulPollAt: string | undefined;
  let investigating: WatchSnapshot["investigating"];
  const showStatus = (next?: WatchSnapshot["state"]): void => {
    state = next ?? state;
    deps.onStatus?.({
      startedAt,
      state,
      ...(lastSuccessfulPollAt === undefined ? {} : { lastSuccessfulPollAt }),
      ...(investigating === undefined ? {} : { investigating }),
      waiting: waiting().map(([alertId, { attempts, notBefore }]) => ({
        alertId,
        attempts,
        nextAttemptAt: iso(notBefore),
      })),
      gaveUp: gaveUp().map(([alertId, { attempts, lastAttemptAt, lastError }]) => ({
        alertId,
        attempts,
        lastAttemptAt: iso(lastAttemptAt),
        reason: attempts >= options.maxFailuresPerAlert ? "attempts" : "age",
        lastError,
      })),
    });
  };

  const applyEvent = (event: ControlEvent): void => {
    if (event.type === "run_started") inFlight.set(event.runId, event.alertId);
    if (event.type === "run_completed") {
      inFlight.delete(event.runId);
      history.set(event.alertId, {
        ...(history.get(event.alertId) ?? UNTRIED),
        done: true,
        lastAttemptAt: now(),
      });
      spentUsd += runCostUsd(event.run);
    }
    if (event.type === "run_cancelled") {
      inFlight.delete(event.runId);
      cancelled.add(event.alertId);
      spentUsd += event.costUsd ?? 0;
    }
    if (event.type === "run_failed") {
      inFlight.delete(event.runId);
      // Refused before it began because attached consoles hold every slot. Nothing was attempted and
      // no artifact exists, so the alert stays what it was and the next cycle takes it.
      if (event.error.name === "ConcurrencyLimitError") {
        log(`[watch] ${event.alertId} not started — ${event.error.message}`);
        return;
      }
      spentUsd += event.costUsd ?? 0;
      const before = history.get(event.alertId) ?? UNTRIED;
      const attempts = before.attempts + 1;
      const entry: AlertHistory = {
        ...before,
        attempts,
        lastAttemptAt: now(),
        notBefore: now() + retryDelayMs(attempts),
        unsettled: false,
        lastError: event.error.name,
      };
      history.set(event.alertId, entry);
      if (isGivenUp(entry)) {
        log(
          `[watch] gave up on ${event.alertId} after ${attempts} attempt(s). ` +
            `"isophase investigate --alert ${event.alertId}" tries it once more. ` +
            `Last error: ${event.error.message}`,
        );
      }
    }
  };
  const unsubscribe = control.subscribe((event: ControlEvent) => {
    applyEvent(event);
    // The rest is progress inside one investigation, which the status does not show.
    if (SETTLING_EVENTS.has(event.type)) showStatus();
  });

  const investigate = async (alertId: string, alertTitle: string | undefined): Promise<void> => {
    const runId = crypto.randomUUID();
    // Claim before starting: `start` returns immediately and the run reports through `subscribe`,
    // so without this the same alert could be started again before any artifact exists.
    inFlight.set(runId, alertId);
    investigating = { alertId, startedAt: iso(now()) };
    showStatus("investigating");
    const handle = control.start({
      runId,
      alertId,
      ...(alertTitle === undefined ? {} : { alertTitle }),
    });
    await handle.settled;
    inFlight.delete(runId);
    // Shown with whatever comes next: another alert, the wait, or the stop.
    investigating = undefined;
  };

  const spendCeilingReached = (alertId: string): boolean => {
    if (options.spendCeilingUsd === undefined || spentUsd < options.spendCeilingUsd) return false;
    log(
      `[watch] spend ceiling reached — $${spentUsd.toFixed(4)} of ` +
        `$${options.spendCeilingUsd.toFixed(2)}. Stopping before ${alertId}.`,
    );
    return true;
  };

  /**
   * Graceful shutdown (PRD-10 §4.2, AC11; PRD-16 §4.3).
   *
   * On the signal itself, not after the loop: the loop is waiting for the investigation it started,
   * so a shutdown that waited for the loop would wait for the investigation too, outlast the grace
   * period and leave an artifact that says `running` — indistinguishable from a crash.
   */
  const stopRunning = (): void => {
    log("[watch] stopping — cancelling investigations still in flight.");
    control.shutdown();
  };
  deps.signal?.addEventListener("abort", stopRunning, { once: true });

  try {
    log(
      `[watch] ${[...history.values()].filter((entry) => entry.done).length} alert(s) done, ` +
        `${waiting().length} waiting, ${gaveUp().length} given up.`,
    );

    /**
     * Sequential on purpose, and this is the concurrency answer rather than an oversight.
     *
     * Awaiting each run before starting the next is what keeps an unattended loop from opening 500
     * investigations at once against a tenant's rate limit and a provider's bill. Bounded
     * concurrency, when it is wanted, belongs to `InProcessControl.maxConcurrent` (PRD-5 §8) —
     * one ceiling, in the place that already owns it, not two that can disagree.
     */
    /* eslint-disable no-await-in-loop */
    for (let cycle = 0; options.maxCycles === undefined || cycle < options.maxCycles; cycle += 1) {
      if (aborted()) break;

      /**
       * A poll that fails must not end the daemon (ADR 013 §11, PRD-10 §4.2, §7).
       *
       * Before this, `listAlerts()` was bare: one Graph 429 at 03:00 propagated out of `runWatch`,
       * `index.ts` printed a line and exited 1. A permanent failure still stops — an expired secret
       * does not heal, and a loop that keeps polling through one looks alive while doing nothing —
       * but a transient one is waited out.
       *
       * The wait goes through `deps.sleep`, the same injected seam the poll interval uses, so this
       * stays testable with no clock and honours an abort mid-backoff.
       */
      showStatus("polling");
      let alerts: SecurityAlert[];
      try {
        alerts = await control.listAlerts();
        lastSuccessfulPollAt = iso(now());
        showStatus();
        if (pollFailures > 0) {
          log(`[watch] backoff left — the source answered after ${pollFailures} failed poll(s).`);
          pollFailures = 0;
        }
      } catch (error) {
        const kind = classifyPollError(error);
        const described = error instanceof Error ? error.message : String(error);

        if (kind === "permanent") {
          log(
            `[watch] stopping — the source rejected the poll and will keep rejecting it: ${described}. ` +
              "Check the credential and its consented permissions (docs/defender-setup.md), then restart.",
          );
          throw error;
        }

        pollFailures += 1;
        const delayMs = nextDelayMs(pollFailures, kind, {
          pollIntervalMs: options.pollIntervalMs,
          maxMs: options.backoffMaxMs,
        });
        log(
          `[watch] backoff entered — ${kind} poll failure ${pollFailures} (${described}); ` +
            `waiting ${delayMs} ms before the next poll.`,
        );
        reports.push({ ...emptyCycle(), backoffMs: delayMs });
        showStatus("backing-off");
        await deps.sleep(delayMs);
        continue;
      }

      const report: CycleReport = {
        seen: alerts.length,
        skippedAlreadyRun: 0,
        skippedByStatus: 0,
        started: [],
        retried: [],
        waiting: 0,
        gaveUp: 0,
        truncated: alerts.length >= options.listLimit,
        statusValues: [...new Set(alerts.map(statusOf))].toSorted(),
        haltedOnSpend: false,
        backoffMs: 0,
      };

      if (report.truncated) {
        log(
          `[watch] received ${alerts.length} alert(s), which is the requested cap of ` +
            `${options.listLimit} — the window holds more than one cycle can see. ` +
            "Shorten the alert window, or alerts beyond the cap will never be investigated.",
        );
      }

      if (!reportedStatusValues) {
        reportedStatusValues = true;
        log(
          `[watch] alert status values in this source: ${report.statusValues.join(", ") || "(none)"}. ` +
            "Set WATCH_SKIP_STATUSES from these to skip alerts a human has already closed.",
        );
      }

      // A run that was still being written when it was last read has settled by now: it finished, it
      // moved on, or its process is dead. Only the artifacts know which (PRD-16 D3).
      const toSettle = [...history].filter(([, e]) => e.unsettled && now() >= e.notBefore);
      if (toSettle.length > 0) {
        const fresh = await deps.readHistory();
        for (const [alertId] of toSettle) {
          const entry = fresh.get(alertId);
          if (entry === undefined) history.delete(alertId);
          else history.set(alertId, entry);
        }
      }

      for (const alert of alerts) {
        if (aborted()) break;
        const known = history.get(alert.id);
        if (known?.done === true || claimed(alert.id)) {
          report.skippedAlreadyRun += 1;
          continue;
        }
        // Started before: the retries below decide, not the listing.
        if (known !== undefined) continue;
        if (options.skipStatuses.has(statusOf(alert))) {
          report.skippedByStatus += 1;
          continue;
        }
        if (spendCeilingReached(alert.id)) {
          report.haltedOnSpend = true;
          break;
        }
        report.started.push(alert.id);
        await investigate(alert.id, alert.title);
      }

      /**
       * Retries, after everything new (PRD-16 D5, D8).
       *
       * From the history and not from the listing, so an alert that has left the window is still
       * finished. Longest overdue first, and each is looked at again right before it starts: an
       * attached console may have settled it while the ones before it ran.
       */
      const listed = new Map(alerts.map((alert) => [alert.id, alert] as const));
      const due = [...history]
        .filter(([alertId, entry]) => isDue(alertId, entry))
        .toSorted(([, a], [, b]) => a.notBefore - b.notBefore);
      for (const [alertId] of due) {
        if (aborted() || report.haltedOnSpend) break;
        const entry = history.get(alertId);
        if (entry === undefined || !isDue(alertId, entry)) continue;
        const alert = listed.get(alertId);
        if (alert !== undefined && options.skipStatuses.has(statusOf(alert))) {
          report.skippedByStatus += 1;
          continue;
        }
        if (spendCeilingReached(alertId)) {
          report.haltedOnSpend = true;
          break;
        }
        report.retried.push(alertId);
        await investigate(alertId, alert?.title);
      }

      report.waiting = waiting().length;
      report.gaveUp = gaveUp().length;
      log(
        `[watch] cycle ${cycle}: ${report.seen} seen, ${report.skippedAlreadyRun} already run, ` +
          `${report.skippedByStatus} skipped by status, ${report.started.length} started, ` +
          `${report.retried.length} retried, ${report.waiting} waiting, ` +
          `${report.gaveUp} given up, $${spentUsd.toFixed(4)} spent` +
          (options.spendCeilingUsd === undefined
            ? ""
            : ` of $${options.spendCeilingUsd.toFixed(2)}`),
      );
      reports.push(report);

      if (report.haltedOnSpend) break;
      if (options.maxCycles !== undefined && cycle + 1 >= options.maxCycles) break;
      if (aborted()) break;
      showStatus("waiting");
      await deps.sleep(options.pollIntervalMs);
    }
    /* eslint-enable no-await-in-loop */
  } finally {
    unsubscribe();
    deps.signal?.removeEventListener("abort", stopRunning);
    showStatus("stopped");
  }

  return reports;
}

/** A cycle that never got to look at alerts, because the poll itself failed. */
function emptyCycle(): CycleReport {
  return {
    seen: 0,
    skippedAlreadyRun: 0,
    skippedByStatus: 0,
    started: [],
    retried: [],
    waiting: 0,
    gaveUp: 0,
    truncated: false,
    statusValues: [],
    haltedOnSpend: false,
    backoffMs: 0,
  };
}

/** The vendor's own word, or the empty string — never normalised (ADR 010 §2). */
function statusOf(alert: SecurityAlert): string {
  return alert.status ?? "";
}
