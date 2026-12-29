import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import type { SecurityAlert } from "@soc/contracts";
import type { SecurityDataSource } from "@soc/sentinel-client";

import type { InvestigationRun } from "../src/contracts/run.ts";
import { InProcessControl } from "../src/control.ts";
import { readAlertHistory, type PrimarySource } from "../src/seen-alerts.ts";
import { WatchStatusFile, type WatchSnapshot } from "../src/watch-status.ts";
import { runWatch, type CycleReport } from "../src/watch.ts";
import { testSourceSet } from "./fixtures/source.ts";

/**
 * PRD-16 — the retry schedule, over the artifacts the investigator really writes.
 *
 * Everything from `runWatch` down to the artifact on disk is the production code: the control, the
 * run, the harness and the writer. Only the source and the model's replies are scripted, and the
 * clock is moved by the loop's own `sleep`, so seven hours pass in a moment.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse("2026-12-29T14:00:00.000Z");

const SUMMARY = {
  tpPercent: 90,
  tpReason: "Observed.",
  fpPercent: 10,
  fpReason: "Limited doubt.",
  whatHappened: "It happened.",
  impact: "confirmed-compromise" as const,
  keyEvidence: ["Evidence."],
  researchDone: ["Checked."],
};

function alert(id: string): SecurityAlert {
  return {
    id,
    title: `title of ${id}`,
    description: "d",
    tactics: [],
    techniques: [],
    entities: [],
    native: { id },
  };
}

let runsDir: string;
/** What the source lists, what it can still return by id, and what the model fails on. */
let listed: string[];
let readable: (id: string) => boolean;
let modelFails: (id: string) => boolean;
/** The last thing the loop would have put in the status file. */
let lastStatus: WatchSnapshot | undefined;

beforeEach(async () => {
  runsDir = await mkdtemp(join(tmpdir(), "isophase-retry-"));
  listed = [];
  readable = () => true;
  modelFails = () => false;
  setSystemTime(new Date(START));
});

afterEach(async () => {
  setSystemTime();
  await rm(runsDir, { recursive: true, force: true });
});

function sources(primary?: PrimarySource) {
  let current = "";
  const client = {
    listAlerts: () => Promise.resolve(listed.map(alert)),
    getAlert: (id: string) => {
      current = id;
      return readable(id)
        ? Promise.resolve(alert(id))
        : Promise.reject(new Error(`Alert "${id}" was not found.`));
    },
    getSchema: () => Promise.resolve({ tables: [] }),
    getCorpus: () => Promise.resolve(undefined),
  } as unknown as SecurityDataSource;
  const set = testSourceSet(client);
  if (primary === undefined) return { set, current: () => current };
  const bundle = { client, profile: { ...set.primary.profile, ...primary } };
  return { set: { sources: new Map([["lab", bundle]]), primary: bundle }, current: () => current };
}

/** One process: started now, polling once a minute, stopped at `until`. */
async function runProcess(until: number, primary?: PrimarySource): Promise<CycleReport[]> {
  const { set, current } = sources(primary);
  const control = new InProcessControl({
    config: {
      provider: "faux",
      modelId: "faux",
      maxTurns: 10,
      timeoutMs: 10 * MINUTE,
      resultMaxChars: 40_000,
      webSearchConfigured: false,
      runsDir,
      trace: false,
      traceDir: join(runsDir, "traces"),
      traceStream: false,
    },
    deps: {
      securitySources: set,
      resolveModel: () => {
        const faux = fauxProvider();
        // Decided when the model is asked: `executeRun` resolves the model before it reads the alert.
        faux.setResponses([
          () =>
            modelFails(current())
              ? fauxAssistantMessage([], {
                  stopReason: "error",
                  errorMessage: "connect ECONNREFUSED",
                })
              : fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
                  stopReason: "toolUse",
                }),
        ]);
        return Promise.resolve({
          model: faux.getModel() as unknown as Model<Api>,
          streamFn: faux.provider.streamSimple,
        });
      },
    },
  });
  const controller = new AbortController();
  return runWatch(
    {
      pollIntervalMs: MINUTE,
      alertWindow: "PT6H",
      windowIntervalRatio: 3,
      maxFailuresPerAlert: 4,
      skipStatuses: new Set(),
      listLimit: 500,
      backoffMaxMs: MINUTE,
    },
    {
      control,
      readHistory: () => readAlertHistory(runsDir, Date.now(), set.primary.profile),
      now: Date.now,
      onStatus: (snapshot) => {
        lastStatus = snapshot;
      },
      sleep: (ms) => {
        setSystemTime(new Date(Date.now() + ms));
        if (Date.now() >= until) controller.abort();
        return Promise.resolve();
      },
      log: () => undefined,
      signal: controller.signal,
    },
  );
}

async function artifacts(): Promise<InvestigationRun[]> {
  const names = (await readdir(runsDir)).filter((name) => name.endsWith(".json"));
  const runs = await Promise.all(
    names.map(async (name) => (await Bun.file(join(runsDir, name)).json()) as InvestigationRun),
  );
  return runs.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** When each run of one alert started, in minutes after `START`. */
async function startsOf(alertId: string): Promise<number[]> {
  return (await artifacts())
    .filter((run) => run.plannedAlerts?.[0]?.alertId === alertId)
    .map((run) => (Date.parse(run.startedAt) - START) / MINUTE);
}

describe("retry after a failure (PRD-16)", () => {
  test("AC4 — Given one alert that always fails and one that cannot be read, When the loop is restarted between attempts, Then each gets 4 attempts at 5 min, 1 h and 6 h, and is given up for good", async () => {
    listed = ["fails", "unreadable"];
    modelFails = (id) => id === "fails";
    readable = (id) => id !== "unreadable";

    await runProcess(START + 3 * MINUTE);
    await runProcess(START + 30 * MINUTE);
    // Arrives while both are waiting, and is taken at the next poll.
    listed.push("arrived-between");
    await runProcess(START + 40 * MINUTE);
    // Arrives in the same poll their third attempts are due in, and goes first.
    await runProcess(START + 65 * MINUTE);
    listed.push("arrived-with-retries");
    await runProcess(START + 3 * HOUR);

    const beforeLast = await runProcess(START + 7 * HOUR);
    expect(beforeLast.at(-1)).toMatchObject({ waiting: 2, gaveUp: 0 });
    await runProcess(START + 9 * HOUR);

    const later = [await runProcess(START + 20 * HOUR), await runProcess(START + 40 * HOUR)];

    expect(await startsOf("fails")).toEqual([0, 5, 65, 425]);
    expect(await startsOf("unreadable")).toEqual([0, 5, 65, 425]);
    for (const reports of later) {
      expect(reports.flatMap((report) => [...report.started, ...report.retried])).toEqual([]);
      expect(reports.at(-1)).toMatchObject({ waiting: 0, gaveUp: 2 });
    }

    expect(await startsOf("arrived-between")).toEqual([30]);
    expect(await startsOf("arrived-with-retries")).toEqual([65]);

    // One of each kind of failure, as `executeRun` really wrote them.
    const runs = await artifacts();
    const first = (id: string) => runs.find((run) => run.plannedAlerts?.[0]?.alertId === id);
    expect(first("fails")?.results[0]?.error?.name).toBe("InvestigationModelError");
    expect(first("unreadable")).toMatchObject({ status: "failed", results: [] });
  });

  test("AC4 — Given retries due and a new alert in one poll, When the round runs, Then the new alert goes first", async () => {
    listed = ["fails"];
    modelFails = (id) => id === "fails";
    await runProcess(START + 5 * MINUTE);
    listed = ["fails", "new"];
    const [round] = await runProcess(START + 6 * MINUTE);

    expect(round).toMatchObject({ started: ["new"], retried: ["fails"] });
    const order = await Promise.all(
      (await readdir(runsDir)).map(async (name) => ({
        written: (await Bun.file(join(runsDir, name)).stat()).mtimeMs,
        run: (await Bun.file(join(runsDir, name)).json()) as InvestigationRun,
      })),
    );
    expect(
      order
        .toSorted((a, b) => a.written - b.written)
        .map(({ run }) => run.plannedAlerts?.[0]?.alertId),
    ).toEqual(["fails", "new", "fails"]);
  });

  test("AC5 — Given a failed alert the source no longer lists, When its retry is due, Then it is investigated", async () => {
    listed = ["left"];
    modelFails = () => true;
    await runProcess(START + 2 * MINUTE);

    listed = [];
    modelFails = () => false;
    await runProcess(START + 10 * MINUTE);

    expect(await startsOf("left")).toEqual([0, 5]);
    expect((await artifacts()).at(-1)?.status).toBe("completed");
  });

  test("Given a run that may still be going in another process, When its time is up, Then the artifacts are read again and decide", async () => {
    // Written by someone else in the same directory: the loop sees only the file.
    const other = (id: string, status: string, results: unknown[]): string =>
      JSON.stringify({
        runId: id,
        startedAt: new Date(START).toISOString(),
        completedAt: new Date(START).toISOString(),
        status,
        plannedAlerts: [{ alertId: id, alertTitle: "t" }],
        limits: { maxTurns: 10, timeoutMs: 10 * MINUTE },
        results,
      });
    const finished = {
      alertId: "finishes",
      status: "completed",
      startedAt: new Date(START).toISOString(),
      completedAt: new Date(START + 4 * MINUTE).toISOString(),
    };
    await writeFile(join(runsDir, "finishes.json"), other("finishes", "running", []));
    await writeFile(join(runsDir, "dies.json"), other("dies", "running", []));
    listed = ["finishes", "dies"];

    const { set } = sources();
    const history = await readAlertHistory(runsDir, START, set.primary.profile);
    expect(history.get("dies")).toMatchObject({
      unsettled: true,
      attempts: 0,
      notBefore: START + 11 * MINUTE,
    });

    const waiting = await runProcess(START + 5 * MINUTE);
    expect(waiting.at(-1)).toMatchObject({ waiting: 2, started: [], retried: [] });

    await writeFile(join(runsDir, "finishes.json"), other("finishes", "completed", [finished]));
    await writeFile(join(runsDir, "late.json"), other("late", "running", []));
    await runProcess(START + 20 * MINUTE);

    expect(await startsOf("finishes")).toEqual([0]);
    // Its own artifact, and the retry once 10 minutes of timeout and one of grace are over.
    expect(await startsOf("dies")).toEqual([0, 11]);
  });
});

test("Given the status file cannot be written, When the loop publishes, Then it is logged and nothing throws", async () => {
  await writeFile(join(runsDir, ".watch"), "a file where the directory should be");
  const logs: string[] = [];
  const file = new WatchStatusFile(runsDir, (message) => logs.push(message));

  file.publish({ startedAt: "", state: "polling", waiting: [], gaveUp: [] });
  await file.close();

  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain("could not write the status file");
});

const at = (minutes: number): string => new Date(START + minutes * MINUTE).toISOString();

const finishedAt = (alertId: string, minutes: number) => ({
  alertId,
  status: "completed",
  startedAt: at(minutes),
  completedAt: at(minutes),
});
const writeSweep = (status: string, writtenAt: number, results: unknown[]): Promise<void> =>
  writeFile(
    join(runsDir, "sweep.json"),
    JSON.stringify({
      runId: "sweep",
      startedAt: at(-5),
      completedAt: at(writtenAt),
      status,
      plannedAlerts: ["s1", "s2", "s3", "s4"].map((alertId) => ({ alertId, alertTitle: "t" })),
      limits: { maxTurns: 10, timeoutMs: 10 * MINUTE },
      results,
    }),
  );

describe("a sweep still going when the loop starts (PRD-16 §8 A1)", () => {
  beforeEach(() => {
    listed = ["s1", "s2", "s3", "s4", "new"];
  });

  test("Given it goes on and is then stopped, When the loop polls, Then its alerts are left to it and only what it never reached is taken", async () => {
    await writeSweep("running", 0, [finishedAt("s1", 0)]);
    const during = await runProcess(START + 5 * MINUTE);
    expect(during.flatMap((report) => report.started)).toEqual(["new"]);
    expect(during.at(-1)).toMatchObject({ retried: [], waiting: 3 });

    // Still alive when its first deadline passes: a later write moves the deadline.
    await writeSweep("running", 8, [finishedAt("s1", 0), finishedAt("s2", 8)]);
    const later = await runProcess(START + 15 * MINUTE);
    expect(later.flatMap((report) => report.started.concat(report.retried))).toEqual([]);

    await writeSweep("interrupted", 16, [
      finishedAt("s1", 0),
      finishedAt("s2", 8),
      finishedAt("s3", 16),
    ]);
    const after = await runProcess(START + 20 * MINUTE);
    expect(after.flatMap((report) => report.started)).toEqual(["s4"]);
    expect(after.flatMap((report) => report.retried)).toEqual([]);
  });

  test("Given it was killed, When its time is up in the same process, Then the alert it was on is retried and the rest are new", async () => {
    await writeSweep("running", 0, [finishedAt("s1", 0)]);
    const reports = await runProcess(START + 12 * MINUTE);

    expect(reports.flatMap((report) => report.started)).toEqual(["new", "s3", "s4"]);
    expect(reports.flatMap((report) => report.retried)).toEqual(["s2"]);
    expect(await startsOf("s3")).toEqual([11]);
  });
});

/** A fixture as if 1.2.1 had written it `by` milliseconds earlier. */
async function age(name: string, by: number): Promise<void> {
  const text = await Bun.file(join(runsDir, name)).text();
  await writeFile(
    join(runsDir, `old-${name}`),
    text
      .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (stamp) =>
        new Date(Date.parse(stamp) - by).toISOString(),
      )
      .replaceAll(/"alertId": "/g, '"alertId": "old-'),
  );
}

describe("a runs directory written by 1.2.1 (PRD-16 AC6)", () => {
  const FIXTURES = join(import.meta.dir, "fixtures", "runs-1.2.1");
  const LAB: PrimarySource = {
    kind: "microsoft-sentinel",
    connector: "mock-sentinel-rest",
    target: "http://localhost:8787",
  };
  const NAMES = ["completed", "failed", "interrupted", "killed", "sigterm", "unreadable"];

  beforeEach(async () => {
    await cp(FIXTURES, runsDir, { recursive: true });
    await Promise.all(NAMES.map((name) => age(`${name}.json`, 8 * DAY)));
    // Captured until 13:42:57; `START` is 14:00, before the killed runs' 21 minutes are over.
  });

  test("Given completed, failed, interrupted and killed runs, some 8 days old, When the new loop starts, Then only the recent unfinished ones are retried", async () => {
    const reports = await runProcess(START + 30 * MINUTE, LAB);

    expect(reports.flatMap((report) => report.started)).toEqual([]);
    expect(reports.flatMap((report) => report.retried).toSorted()).toEqual([
      "failed-1",
      "interrupted-2",
      "killed-1",
      "sigterm-1",
      "unreadable-1",
    ]);
    // The killed ones only once their own 20 minutes of timeout plus one are over.
    expect(reports[0]?.retried).not.toContain("killed-1");
    // Both killed runs, and the four alerts the killed sweep might still have been going to reach.
    expect(reports[0]).toMatchObject({ waiting: 6, gaveUp: 5 });
    expect(lastStatus?.state).toBe("stopped");
    expect(lastStatus?.gaveUp.map((entry) => entry.reason)).toEqual(Array(5).fill("age"));
  });

  test("Given the source still lists the never-started alerts of a stopped sweep, When the new loop starts, Then those are investigated and no completed or old one is", async () => {
    listed = ["completed-1", "interrupted-1", "interrupted-3", "old-completed-1", "old-failed-1"];
    listed.push("killed-2", "old-killed-1", "old-interrupted-4");

    const reports = await runProcess(START + 10 * MINUTE, LAB);

    expect(reports[0]?.started).toEqual(["interrupted-3", "old-interrupted-4"]);
    expect(reports[0]?.skippedAlreadyRun).toBe(3);
    // The killed sweep's could still have been its own until its 21 minutes were over, at 14:03:35.
    expect(await startsOf("killed-2")).toEqual([4]);
    expect(reports.flatMap((report) => report.started)).toHaveLength(3);
  });

  test("Given each kind of unfinished run, When the history is read, Then a stop costs no attempt and no wait, and the others cost one", async () => {
    // After the killed runs' 21 minutes, so every row of D3 has settled.
    const history = await readAlertHistory(runsDir, START + 30 * MINUTE, LAB);

    const stopped = history.get("interrupted-2");
    expect(stopped).toMatchObject({ done: false, attempts: 0 });
    expect(stopped?.notBefore).toBe(Date.parse("2026-12-29T13:42:35.745Z"));
    for (const id of ["failed-1", "unreadable-1", "killed-1", "sigterm-1"]) {
      const entry = history.get(id);
      expect({ id, attempts: entry?.attempts }).toEqual({ id, attempts: 1 });
      expect((entry?.notBefore ?? 0) - (entry?.lastAttemptAt ?? 0)).toBe(5 * MINUTE);
    }
    expect(history.has("interrupted-3")).toBe(false);
  });

  test("Given alerts given up more than 30 days ago, When the loop reports, Then they are no longer listed", async () => {
    // 23 days on, the runs that were 8 days old are 31, and the recent ones are given up by age.
    setSystemTime(new Date(START + 23 * DAY));
    const [round] = await runProcess(START + 23 * DAY, LAB);

    expect(round).toMatchObject({ retried: [], gaveUp: 5 });
    expect(lastStatus?.gaveUp.map((entry) => entry.alertId).toSorted()).toEqual([
      "failed-1",
      "interrupted-2",
      "killed-1",
      "sigterm-1",
      "unreadable-1",
    ]);
  });

  test("Given another primary source, When the history is read, Then completed alerts stay done and nothing is retried", async () => {
    const history = await readAlertHistory(runsDir, START, { ...LAB, target: "https://other" });

    expect([...history.keys()].toSorted()).toEqual([
      "completed-1",
      "interrupted-1",
      "old-completed-1",
      "old-interrupted-1",
    ]);
    expect([...history.values()].every((entry) => entry.done)).toBe(true);
  });
});
