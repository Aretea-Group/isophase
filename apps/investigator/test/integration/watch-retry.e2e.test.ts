import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Subprocess } from "bun";

import type { InvestigationRun } from "../../src/contracts/run.ts";
import { readAlertHistory } from "../../src/seen-alerts.ts";
import type { WatchStatus } from "../../src/watch-status.ts";

/**
 * PRD-16 — the loop as a process, against the lab and a real model.
 *
 * Opt-in: it needs the lab (Mock Sentinel over a bootstrapped Kusto Emulator) and a provider key,
 * costs a few cents and takes about twenty minutes, most of it waiting out real retry delays.
 *
 *   WATCH_E2E_TEST=true INVESTIGATOR_PROVIDER=… INVESTIGATOR_MODEL=… <KEY>=… \
 *     bun test apps/investigator/test/integration/watch-retry.e2e.test.ts
 *
 * Two gates stand between the process and what it depends on, and pass everything through while
 * open. The lab gate narrows the alert list to the alerts under test, so the loop does not work
 * through all 154; the model gate is an HTTPS CONNECT proxy, so closing it is what an unreachable
 * model endpoint looks like to the provider's own client.
 */
setDefaultTimeout(20 * 60_000);

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const labUrl = process.env["SENTINEL_BASE_URL"] ?? "http://localhost:8787";
const enabled = process.env["WATCH_E2E_TEST"] === "true";
const labUp =
  enabled &&
  (await fetch(`${labUrl}/health`, { signal: AbortSignal.timeout(2_000) })
    .then(
      async (response) =>
        response.ok && ((await response.json()) as { status?: string }).status === "ok",
    )
    .catch(() => false));
if (!labUp) {
  console.info(
    `[watch-e2e] skipped — ${enabled ? `no healthy Mock Sentinel at ${labUrl}` : "set WATCH_E2E_TEST=true with the lab up and a provider key"}.`,
  );
}

interface AlertList {
  value: { properties: { systemAlertId: string } & Record<string, unknown> }[];
}

class LabGate {
  listed: string[] = [];
  #server = this.#serve(0);
  readonly #port = this.#server.port ?? 0;
  readonly url = `http://127.0.0.1:${this.#port}`;

  open(): void {
    this.#server = this.#serve(this.#port);
  }

  close(): Promise<void> {
    return this.#server.stop(true);
  }

  #serve(port: number) {
    return Bun.serve({ port, fetch: (request) => this.#forward(request) });
  }

  async #forward(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const response = await fetch(`${labUrl}${url.pathname}${url.search}`, {
      method: request.method,
      headers: { "content-type": "application/json" },
      ...(request.method === "GET" ? {} : { body: await request.text() }),
    });
    if (url.pathname !== "/alerts") return new Response(response.body, response);
    const all = (await response.json()) as AlertList;
    return Response.json({
      ...all,
      value: all.value.filter((a) => this.listed.includes(a.properties.systemAlertId)),
    });
  }
}

class ModelGate {
  #server: Server | undefined;
  readonly #sockets = new Set<Socket>();
  port = 0;
  /** Hold each new connection this long before letting it through. */
  holdMs = 0;

  async open(): Promise<void> {
    const server = createServer((client) => {
      this.#sockets.add(client);
      client.on("error", () => client.destroy());
      client.once("data", (head) => {
        const [, host = "", port = "443"] = /^CONNECT ([^:\s]+):(\d+)/.exec(head.toString()) ?? [];
        setTimeout(() => {
          const upstream = connect(Number(port), host, () => {
            client.write("HTTP/1.1 200 Connection established\r\n\r\n");
            client.pipe(upstream).pipe(client);
          });
          upstream.on("error", () => client.destroy());
          client.on("close", () => upstream.destroy());
        }, this.holdMs);
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(this.port, "127.0.0.1", resolve);
    });
    this.port = (server.address() as { port: number }).port;
    this.#server = server;
  }

  async close(): Promise<void> {
    const server = this.#server;
    if (server === undefined) return;
    this.#server = undefined;
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

async function until<T>(
  what: string,
  read: () => Promise<T | undefined>,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  /* eslint-disable no-await-in-loop -- polling another process */
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(250);
  }
  /* eslint-enable no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

const labAlerts = async (): Promise<AlertList> =>
  (await (await fetch(`${labUrl}/alerts`)).json()) as AlertList;

/** Every string inside a value, however deep. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(stringsIn);
}

const settled = (candidate: InvestigationRun): boolean => candidate.status !== "running";

describe.skipIf(!labUp)("the loop as a process (PRD-16)", () => {
  let cwd: string;
  let runs: string;
  let lab: LabGate;
  let model: ModelGate;
  let alertIds: string[];
  let processes: Subprocess[];

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "isophase-watch-"));
    // Under `.data/`, where a live source insists on it (AC7 ends on one).
    runs = join(cwd, ".data", "runs");
    lab = new LabGate();
    model = new ModelGate();
    await model.open();
    const all = await labAlerts();
    alertIds = all.value.map((entry) => entry.properties.systemAlertId);
    processes = [];
  });

  afterEach(async () => {
    for (const child of processes) child.kill("SIGKILL");
    await Promise.all([lab.close(), model.close()]);
    await rm(cwd, { recursive: true, force: true });
  });

  function start(args: string[], overrides: Record<string, string> = {}): Subprocess {
    const child = Bun.spawn(["bun", join(ROOT, "apps/cli/src/index.ts"), "investigate", ...args], {
      cwd,
      env: {
        INVESTIGATOR_THINKING_LEVEL: "low",
        ...process.env,
        SECURITY_SOURCES: "sentinel",
        SENTINEL_CONNECTOR: "mock",
        SENTINEL_BASE_URL: lab.url,
        HTTPS_PROXY: `http://127.0.0.1:${model.port}`,
        INVESTIGATOR_MAX_TURNS: "20",
        PUBLISH_FINDINGS: "false",
        RUNS_DIR: runs,
        WATCH_CONTROL_SOCKET: join(cwd, "control.sock"),
        WATCH_POLL_INTERVAL_MS: "5000",
        ...overrides,
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    processes.push(child);
    return child;
  }

  async function artifacts(): Promise<InvestigationRun[]> {
    const names = await readdir(runs).catch(() => []);
    const found = await Promise.all(
      names
        .filter((name) => name.endsWith(".json"))
        .map(async (name) => (await Bun.file(join(runs, name)).json()) as InvestigationRun),
    );
    return found.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  }

  /** The `n`-th run on disk, once it satisfies `accept`. */
  function run(
    n: number,
    accept: (candidate: InvestigationRun) => boolean,
    timeoutMs: number,
  ): Promise<InvestigationRun> {
    return until(
      `run ${n}`,
      async () => {
        const candidate = (await artifacts())[n - 1];
        return candidate !== undefined && accept(candidate) ? candidate : undefined;
      },
      timeoutMs,
    );
  }

  async function historyOf(alertId: string) {
    return (
      await readAlertHistory(runs, Date.now(), {
        kind: "microsoft-sentinel",
        connector: "mock-sentinel-rest",
        target: lab.url,
      })
    ).get(alertId);
  }

  test("AC1 — Given an investigation in progress, When the loop gets SIGTERM and starts again, Then it exits in the grace period with the run interrupted, and finishes the alert at once with no attempt counted", async () => {
    const alertId = alertIds[100] ?? "";
    lab.listed = [alertId];
    const first = start(["--watch"]);
    await run(1, () => true, 30_000);
    await Bun.sleep(8_000);

    const signalled = Date.now();
    first.kill("SIGTERM");
    expect(await first.exited).toBe(130);
    expect(Date.now() - signalled).toBeLessThan(15_000);
    const [stopped] = await artifacts();
    expect(stopped?.status).toBe("interrupted");
    expect(stopped?.results[0]?.error?.name).toBe("InvestigationAbortedError");

    const restarted = Date.now();
    start(["--watch"]);
    const second = await run(2, settled, 300_000);
    expect(second.status).toBe("completed");
    expect(second.plannedAlerts?.[0]?.alertId).toBe(alertId);
    expect(Date.parse(second.startedAt) - restarted).toBeLessThan(10_000);
    expect(await historyOf(alertId)).toMatchObject({ done: true, attempts: 0 });
  });

  test("AC2 — Given an investigation in progress, When the loop is killed and starts again, Then the alert is left alone until the dead run's timeout plus one minute, then finished with one attempt counted", async () => {
    const alertId = alertIds[100] ?? "";
    lab.listed = [alertId];
    const timeoutMs = 270_000;
    const limits = { INVESTIGATOR_TIMEOUT_MS: String(timeoutMs) };
    const first = start(["--watch"], limits);
    await run(1, () => true, 30_000);
    await Bun.sleep(8_000);
    first.kill("SIGKILL");
    await first.exited;
    const [dead] = await artifacts();
    expect(dead?.status).toBe("running");
    const deadUntil = Date.parse(dead?.completedAt ?? "") + timeoutMs + 60_000;

    start(["--watch"], limits);
    const second = await run(2, settled, 700_000);
    expect(second.status).toBe("completed");
    const late = Date.parse(second.startedAt) - deadUntil;
    expect(late).toBeGreaterThanOrEqual(0);
    expect(late).toBeLessThan(15_000);
    expect(await historyOf(alertId)).toMatchObject({ done: true, attempts: 1 });
  });

  test("AC3 — Given the model endpoint is down when an alert arrives, When it comes back after the first failed attempt, Then the same process finishes the alert about 5 minutes later", async () => {
    const alertId = alertIds[100] ?? "";
    lab.listed = [alertId];
    await model.close();
    const loop = start(["--watch"]);
    const failed = await run(1, settled, 120_000);
    expect(failed.results[0]?.error?.name).toBe("InvestigationModelError");
    // PRD-16 A2: an unreachable provider fails quickly instead of using up the timeout.
    expect(failed.results[0]?.durationMs).toBeLessThan(60_000);

    await model.open();
    const second = await run(2, settled, 600_000);
    expect(second.status).toBe("completed");
    const waited = Date.parse(second.startedAt) - Date.parse(failed.completedAt);
    expect(waited).toBeGreaterThanOrEqual(5 * 60_000);
    expect(waited).toBeLessThan(5 * 60_000 + 15_000);
    expect(loop.exitCode).toBeNull();
    expect(await historyOf(alertId)).toMatchObject({ done: true, attempts: 1 });
  });

  /** Every status text seen, so the whole history can be searched for what must never be in it. */
  function monitor() {
    const seen: string[] = [];
    const read = async (): Promise<WatchStatus | undefined> => {
      const text = await Bun.file(join(runs, ".watch", "status.json"))
        .text()
        .catch(() => undefined);
      if (text === undefined) return undefined;
      if (seen.at(-1) !== text) seen.push(text);
      return JSON.parse(text) as WatchStatus;
    };
    const shows = (
      what: string,
      accept: (status: WatchStatus) => boolean,
      timeoutMs = 30_000,
    ): Promise<WatchStatus> =>
      until(
        `a status that shows ${what}`,
        async () => {
          const status = await read();
          return status !== undefined && accept(status) ? status : undefined;
        },
        timeoutMs,
      );
    /** The file does not move for longer than its heartbeat. */
    const standsStill = async (): Promise<WatchStatus | undefined> => {
      const before = await read();
      await Bun.sleep(65_000);
      expect(await read()).toEqual(before);
      return before;
    };
    return { seen, read, shows, standsStill };
  }

  test("AC7 — Given a running loop, When the source answers, an investigation runs long, an alert is given up, the source goes away, the process stops, is killed and restarts with a wrong secret, Then status.json shows each and never an alert's content", async () => {
    const [slow = "", hopeless = ""] = [alertIds[100], alertIds[101]];
    const { seen, read, shows, standsStill } = monitor();
    const settings = {
      WATCH_MAX_FAILURES_PER_ALERT: "1",
      WATCH_BACKOFF_MAX_MS: "10000",
      WATCH_POLL_INTERVAL_MS: "3000",
    };

    // The source answers, and has nothing.
    const first = start(["--watch"], settings);
    const quiet = await shows("a successful poll", (s) => s.lastSuccessfulPollAt !== undefined);
    expect(quiet).toMatchObject({ version: 1, waiting: [], gaveUp: [] });

    // An investigation longer than two minutes: the provider is slow to answer.
    model.holdMs = 130_000;
    lab.listed = [slow];
    const long = await shows("the investigation", (s) => s.state === "investigating");
    expect(long.investigating?.alertId).toBe(slow);
    const beats = new Set<string>();
    await until(
      "the end of the long investigation",
      async () => {
        const status = await read();
        if (status?.state !== "investigating") return true;
        beats.add(status.updatedAt);
        expect(Date.now() - Date.parse(status.updatedAt)).toBeLessThan(62_000);
        return undefined;
      },
      400_000,
    );
    const [completed] = await artifacts();
    expect(completed?.status).toBe("completed");
    expect(completed?.results[0]?.durationMs).toBeGreaterThan(120_000);
    expect(beats.size).toBeGreaterThanOrEqual(3);

    // An alert is given up.
    model.holdMs = 0;
    await model.close();
    lab.listed = [slow, hopeless];
    const givenUp = {
      alertId: hopeless,
      attempts: 1,
      reason: "attempts",
      lastError: "InvestigationModelError",
    };
    const lost = await shows("the given-up alert", (s) => s.gaveUp.length > 0, 120_000);
    expect(lost.gaveUp).toMatchObject([givenUp]);

    // The source stops answering: alive, but the last good poll stays where it was.
    await lab.close();
    const away = await shows("the backoff", (s) => s.state === "backing-off");
    await Bun.sleep(12_000);
    const stillAway = await read();
    expect(stillAway?.lastSuccessfulPollAt).toBe(away.lastSuccessfulPollAt ?? "missing");
    expect(Date.parse(stillAway?.updatedAt ?? "")).toBeGreaterThan(Date.parse(away.updatedAt));

    // Stopped in good order.
    first.kill("SIGTERM");
    expect(await first.exited).toBe(130);
    expect((await standsStill())?.state).toBe("stopped");

    // Started again, and killed.
    lab.open();
    const second = start(["--watch"], settings);
    const restarted = await shows(
      "the new process",
      (s) => s.startedAt > lost.startedAt && s.state === "waiting",
    );
    expect(restarted.gaveUp).toMatchObject([givenUp]);
    second.kill("SIGKILL");
    await second.exited;
    expect((await standsStill())?.state).not.toBe("stopped");

    // A supervisor restarts it with a secret Microsoft Entra rejects. No tenant is involved.
    await model.open();
    const nobody = "00000000-0000-0000-0000-000000000000";
    const third = start(["--watch"], {
      ...settings,
      SECURITY_SOURCES: "defender",
      DEFENDER_TENANT_ID: nobody,
      DEFENDER_CLIENT_ID: nobody,
      DEFENDER_CLIENT_SECRET: "wrong",
    });
    expect(await third.exited).toBe(1);
    const failing = await read();
    expect(failing?.state).toBe("stopped");
    expect(failing?.startedAt).not.toBe(restarted.startedAt);
    expect(failing).not.toHaveProperty("lastSuccessfulPollAt");

    // Nothing in any state it ever had says what an alert is about.
    const secrets = (await labAlerts()).value
      .filter((entry) => [slow, hopeless].includes(entry.properties.systemAlertId))
      .flatMap((entry) => {
        const { alertDisplayName, description, compromisedEntity, entities } = entry.properties;
        return stringsIn([alertDisplayName, description, compromisedEntity, entities]);
      })
      .filter((value) => value.length > 3);
    expect(secrets.length).toBeGreaterThan(3);
    expect(seen.length).toBeGreaterThan(10);
    expect(secrets.filter((secret) => seen.some((text) => text.includes(secret)))).toEqual([]);
  });

  test("AC8 — Given an alert that was given up, When `investigate --alert` completes it and the loop is restarted, Then it is done and no longer listed as given up", async () => {
    const alertId = alertIds[100] ?? "";
    const { shows } = monitor();
    const settings = { WATCH_MAX_FAILURES_PER_ALERT: "1" };
    lab.listed = [alertId];
    await model.close();
    const first = start(["--watch"], settings);
    const lost = await shows("the given-up alert", (s) => s.gaveUp.length > 0, 120_000);
    expect(lost.gaveUp[0]?.alertId).toBe(alertId);
    first.kill("SIGTERM");
    await first.exited;

    await model.open();
    expect(await start(["--alert", alertId]).exited).toBe(0);

    const second = start(["--watch"], settings);
    const after = await shows(
      "the restarted loop at rest",
      (s) => s.startedAt > lost.startedAt && s.state === "waiting",
    );
    expect(after).toMatchObject({ waiting: [], gaveUp: [] });
    second.kill("SIGTERM");
    await second.exited;
    expect((await artifacts()).map((entry) => entry.status)).toEqual(["failed", "completed"]);
    expect(await historyOf(alertId)).toMatchObject({ done: true, attempts: 1 });
  });
});
