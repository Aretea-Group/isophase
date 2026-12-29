import { join } from "node:path";

import { InvestigationAbortedError } from "./errors.ts";

/**
 * What the run artifacts say about each alert (PRD-16 D1–D6, ADR 013 §12).
 *
 * The artifacts are the loop's only memory. "Done" means a completed result; any other trace of an
 * alert is an attempt, and the attempts, their number and their times decide when it is tried again.
 * Nothing else is kept, so there is no second record that could disagree with `runs/` after a crash.
 *
 * Reads the same non-recursive `*.json` glob the console does (`data/runs.ts`), so `runs/.archive/`
 * is *not* seen: an archived run has been deliberately taken out of the queue, and `queue:reset`
 * exists to put its alert back. An unreadable or half-written artifact is skipped rather than
 * fatal — one bad file must not stop the loop from seeing the other four hundred.
 */
export interface AlertHistory {
  /** Some artifact holds a completed result. Final. */
  done: boolean;
  /** Attempts that count against `WATCH_MAX_FAILURES_PER_ALERT`. */
  attempts: number;
  /** When the last attempt ended, counted or not; for a crash, when its artifact was last written. */
  lastAttemptAt: number;
  /** Not to be tried before this time — or, while `unsettled`, not to be read again before it. */
  notBefore: number;
  /** In a run that may still be going, or planned by one. At `notBefore` the artifacts are read again. */
  unsettled: boolean;
  /** The last start is too old to repeat (D6). Decided when the artifacts are read. */
  expired: boolean;
  /** Error class of the last counted attempt. Absent after a crash, which leaves none. */
  lastError?: string;
}

/** The part of a source profile that says whether an artifact is about the same alert queue. */
export interface PrimarySource {
  kind: string;
  connector: string;
  target: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** D4. Constants, not settings: the last one repeats. */
const RETRY_DELAYS_MS = [5 * MINUTE_MS, HOUR_MS, 6 * HOUR_MS] as const;

/** D6. */
const MAX_RETRY_AGE_MS = 7 * 24 * HOUR_MS;

/** The console's staleness rule (`classifyRun`), so both read the same run as dead. */
const STALE_GRACE_MS = MINUTE_MS;
const FALLBACK_TIMEOUT_MS = 1_200_000;

const ABORTED = new InvestigationAbortedError().name;

/** How long to wait after the `attempts`-th counted attempt. */
export function retryDelayMs(attempts: number): number {
  return RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1] ?? 0;
}

/** The fields read here. Every artifact generation has to be readable, so all are optional. */
interface Artifact {
  status?: string;
  startedAt?: string;
  completedAt?: string;
  error?: { name?: string };
  limits?: { timeoutMs?: number };
  config?: { source?: Partial<PrimarySource> };
  plannedAlerts?: { alertId?: string }[];
  results?: {
    alertId?: string;
    status?: string;
    startedAt?: string;
    completedAt?: string;
    error?: { name?: string };
  }[];
}

/** One artifact's word on one alert. */
interface Trace {
  alertId: string;
  outcome: "completed" | "failed" | "stopped" | "running";
  startedAt: number;
  endedAt: number;
  error?: string;
  /** For `running`: when the run counts as dead. */
  settlesAt?: number;
}

/** An unreadable time reads as very old, so it can only ever lead to fewer retries. */
function time(value: string | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** PRD-16 D3, row by row. An alert that was only planned leaves no trace, once its run is over. */
function tracesOf(run: Artifact, now: number): Trace[] {
  const results = run.results ?? [];
  const traces: Trace[] = [];

  for (const result of results) {
    if (result.alertId === undefined) continue;
    const error = result.error?.name;
    traces.push({
      alertId: result.alertId,
      outcome:
        result.status === "completed" ? "completed" : error === ABORTED ? "stopped" : "failed",
      startedAt: time(result.startedAt),
      endedAt: time(result.completedAt),
      ...(error === undefined ? {} : { error }),
    });
  }

  const finished = new Set(results.map((result) => result.alertId));
  const open = (run.plannedAlerts ?? []).flatMap(({ alertId }) =>
    alertId === undefined || finished.has(alertId) ? [] : [alertId],
  );
  // Alerts are taken in planned order, so only the first one without a result can have been started.
  const [alertId] = open;
  if (alertId === undefined) return traces;

  const writtenAt = time(run.completedAt);
  // With results the run did start, and what follows them was never reached.
  if (run.status === "failed" && results.length === 0) {
    traces.push({
      alertId,
      outcome: "failed",
      startedAt: time(run.startedAt),
      endedAt: writtenAt,
      ...(run.error?.name === undefined ? {} : { error: run.error.name }),
    });
  }
  if (run.status === "running") {
    const settlesAt = writtenAt + (run.limits?.timeoutMs ?? FALLBACK_TIMEOUT_MS) + STALE_GRACE_MS;
    const at = { startedAt: writtenAt, endedAt: writtenAt, settlesAt };
    if (now < settlesAt) {
      // A sweep that is still going will reach the rest itself (PRD-16 §8 A1).
      for (const id of open) traces.push({ alertId: id, outcome: "running", ...at });
    } else {
      traces.push({ alertId, outcome: "failed", ...at });
    }
  }
  return traces;
}

function historyOf(traces: readonly Trace[], now: number): AlertHistory | undefined {
  const ordered = traces.toSorted((a, b) => a.startedAt - b.startedAt);
  const last = ordered.at(-1);
  if (last === undefined) return undefined;

  const counted = ordered.filter((trace) => trace.outcome === "failed");
  const running = ordered.filter((trace) => trace.outcome === "running");
  const lastError = counted.at(-1)?.error;
  return {
    done: ordered.some((trace) => trace.outcome === "completed"),
    attempts: counted.length,
    lastAttemptAt: last.endedAt,
    notBefore:
      running.length > 0
        ? Math.max(...running.map((trace) => trace.settlesAt ?? 0))
        : // A clean stop is repeated at once; it says nothing about the alert.
          last.outcome === "stopped"
          ? last.endedAt
          : last.endedAt + retryDelayMs(counted.length),
    unsettled: running.length > 0,
    expired: now - last.startedAt > MAX_RETRY_AGE_MS,
    ...(lastError === undefined ? {} : { lastError }),
  };
}

/** An artifact from before `config.source` names no source, so it does not name another one. */
function namesAnotherSource(run: Artifact, primary: PrimarySource): boolean {
  const source = run.config?.source;
  return (
    source !== undefined &&
    (source.kind !== primary.kind ||
      source.connector !== primary.connector ||
      source.target !== primary.target)
  );
}

/**
 * Read `runsDir` and derive every started alert's history.
 *
 * Called at startup, and again by the loop only to settle a run that may still have been in
 * progress. Returns ids, counts, times and error class names, nothing an artifact says about an
 * alert's content (ADR 013 §12).
 */
export async function readAlertHistory(
  runsDir: string,
  now: number,
  primary: PrimarySource,
): Promise<Map<string, AlertHistory>> {
  const byAlert = new Map<string, Trace[]>();
  const glob = new Bun.Glob("*.json");

  /**
   * The whole scan is guarded, not just `glob.scan()`.
   *
   * `scan` returns an async iterable and does no work; the `ENOENT` for a missing directory is
   * thrown when it is *iterated*. Guarding only the call left a fresh clone — or any run pointed at
   * a `RUNS_DIR` that does not exist yet — crashing on startup before the first poll, which a smoke
   * test found and no unit test would have.
   */
  try {
    for await (const name of glob.scan({ cwd: runsDir })) {
      try {
        const run = (await Bun.file(join(runsDir, name)).json()) as Artifact;
        const foreign = namesAnotherSource(run, primary);
        for (const trace of tracesOf(run, now)) {
          // Another source's completed result still means done; its failures are not ours to retry.
          if (foreign && trace.outcome !== "completed") continue;
          byAlert.set(trace.alertId, [...(byAlert.get(trace.alertId) ?? []), trace]);
        }
      } catch {
        // Unreadable or partially written; not selectable, not fatal.
      }
    }
  } catch {
    // No runs directory yet. A first run against a fresh clone is not an error.
  }

  const history = new Map<string, AlertHistory>();
  for (const [alertId, traces] of byAlert) {
    const entry = historyOf(traces, now);
    if (entry !== undefined) history.set(alertId, entry);
  }
  return history;
}
