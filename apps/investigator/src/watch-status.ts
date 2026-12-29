import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * What the loop is doing, for a monitor to read (PRD-16 D9).
 *
 * Output only: nothing in this repository reads it back, so it can never disagree with the run
 * artifacts about what happens next. Ids, times, counts and error class names — no alert title, no
 * entity and nothing a model wrote, so a monitor may see it that must not see the tenant's data.
 */
export interface WatchStatus {
  version: 1;
  /** Moves at least once a minute while the process lives. Standing still means it is dead. */
  updatedAt: string;
  startedAt: string;
  state: "polling" | "investigating" | "waiting" | "backing-off" | "stopped";
  /** Absent until this process has polled successfully once. */
  lastSuccessfulPollAt?: string;
  investigating?: { alertId: string; startedAt: string };
  waiting: { alertId: string; attempts: number; nextAttemptAt: string }[];
  gaveUp: {
    alertId: string;
    attempts: number;
    lastAttemptAt: string;
    reason: "attempts" | "age";
    /** Absent when the last attempt was a crash, which leaves no error behind. */
    lastError?: string | undefined;
  }[];
}

export type WatchSnapshot = Omit<WatchStatus, "version" | "updatedAt">;

const HEARTBEAT_MS = 60_000;

/** `RUNS_DIR/.watch/status.json`. In a subdirectory, so no reader of `runs/*.json` takes it for a run. */
export class WatchStatusFile {
  readonly #directory: string;
  readonly #log: (message: string) => void;
  readonly #heartbeat: ReturnType<typeof setInterval>;
  #latest: WatchSnapshot | undefined;
  /** One write at a time, in call order, so an older state never lands on a newer one. */
  #queue: Promise<void> = Promise.resolve();

  constructor(runsDir: string, log: (message: string) => void) {
    this.#directory = join(runsDir, ".watch");
    this.#log = log;
    this.#heartbeat = setInterval(() => this.#write(), HEARTBEAT_MS);
    this.#heartbeat.unref();
  }

  publish(snapshot: WatchSnapshot): void {
    this.#latest = snapshot;
    this.#write();
  }

  /** Stop the heartbeat and wait for the last state to be on disk. */
  close(): Promise<void> {
    clearInterval(this.#heartbeat);
    return this.#queue;
  }

  #write(): void {
    const snapshot = this.#latest;
    if (snapshot === undefined) return;
    const status: WatchStatus = { version: 1, updatedAt: new Date().toISOString(), ...snapshot };
    this.#queue = this.#queue.then(() => this.#replace(status));
  }

  /** Never rejects, so one failed write cannot break the chain. */
  async #replace(status: WatchStatus): Promise<void> {
    const temporary = join(this.#directory, `.status.${process.pid}.tmp`);
    try {
      await mkdir(this.#directory, { recursive: true });
      await Bun.write(temporary, `${JSON.stringify(status, null, 2)}\n`);
      await rename(temporary, join(this.#directory, "status.json"));
    } catch (error) {
      // The loop is worth more than its status. A monitor sees the file stand still.
      await rm(temporary, { force: true }).catch(() => undefined);
      this.#log(
        `[watch] could not write the status file — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
