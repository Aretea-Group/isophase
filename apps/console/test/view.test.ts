import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { BANDS } from "../../../packages/contracts/src/assessment.ts";
import { bandOk, type Verdict } from "../../../scripts/evaluate/scoring.ts";
import type { RunArtifact, RunResult } from "../src/data/runs.ts";
import { readRun } from "../src/data/runs.ts";
import { indexTrace, type TraceIndex } from "../src/data/trace-index.ts";
import { env } from "../src/env.ts";
import { callArgsText } from "../src/ui/panes/main.ts";
import { leadingTable } from "../src/view/activity.ts";
import { alertFactsFromResult, enrichWithAlertJson } from "../src/view/alert.ts";
import { caseLines, toCaseView } from "../src/view/case.ts";
import { toConfigRows } from "../src/view/config.ts";
import { duration, linesText, severityOf, tokens, truncate } from "../src/view/format.ts";
import { lineText } from "../src/view/format.ts";
import { stepActivityRow, toInvestigationView } from "../src/view/investigation.ts";
import {
  classifyRun,
  pendingResults,
  resultsWithPending,
  runLabel,
  toRunRow,
} from "../src/view/run-list.ts";

const FIXTURES = join(import.meta.dir, "fixtures");

function run(partial: Partial<RunArtifact>): RunArtifact {
  return { runId: "01a00000-0000-7000-0000-000000000000", results: [], ...partial };
}

describe("format", () => {
  test("durations, tokens and truncation", () => {
    expect(duration(41_887)).toBe("41.9s");
    expect(duration(72_000)).toBe("1m12s");
    expect(duration(undefined)).toBe("—");
    expect(tokens(24_930)).toBe("24.9k");
    expect(truncate("Multiple failed logon attempts", 12)).toBe("Multiple fa…");
    expect(truncate("short", 12)).toBe("short");
  });
});

/**
 * PRD-15 AC7 — one band definition (D13).
 *
 * The console's own 30–70 band disagreed with `evaluate`'s 41–59 until PRD-15. The console now
 * reads its call from `assessmentOf`, and `evaluate` scores with `bandOk`; both take their bounds
 * from `@soc/contracts`. Asserted through what each actually produces for a run.
 */
describe("PRD-15 AC7 — Given runs at 35, 40, 41, 59 and 60%, When the console and evaluate classify them, Then both give the same band for each", () => {
  const consoleBand = {
    malicious: "true-positive",
    benign: "false-positive",
    absence: "false-positive",
    undetermined: "inconclusive",
  } as const;
  for (const [tp, expected] of [
    [35, "false-positive"],
    [40, "false-positive"],
    [41, "inconclusive"],
    [59, "inconclusive"],
    [60, "true-positive"],
  ] as const) {
    test(`${tp}% is ${expected} in both`, () => {
      const row = toRunRow({
        run: run({
          status: "completed",
          results: [
            { alertId: "a", status: "completed", summary: { tpPercent: tp, fpPercent: 100 - tp } },
          ],
        }),
        now: Date.now(),
      });
      const shown = row.assessment === undefined ? undefined : consoleBand[row.assessment.lean];
      const scored = (["true-positive", "false-positive", "inconclusive"] as Verdict[]).filter(
        (verdict) => bandOk(verdict, tp, BANDS),
      );
      expect(shown).toBe(expected);
      expect(scored).toEqual([expected]);
    });
  }
});

/**
 * Severity is source-native (ADR 010 §2), and the two products disagree on case.
 *
 * Caught by rendering a real Defender run through the headless renderer: every alert showed `???`
 * in the queue and the case pane, which reads as missing data rather than a display bug.
 */
/**
 * The "which tables did it look at" summary, which is only honest if it names real tables.
 *
 * Caught by rendering a real Defender run: the agent binds an alert id with `let` before the query
 * proper, which is idiomatic advanced hunting, and the summary reported a table called `let` —
 * three times, ahead of the tables actually queried.
 */
describe("leadingTable", () => {
  test("names the table a query opens with", () => {
    expect(leadingTable("AlertInfo\n| take 1")).toBe("AlertInfo");
    expect(leadingTable("// a comment\nDeviceInfo | take 1")).toBe("DeviceInfo");
  });

  test("looks past a let binding to the real query", () => {
    expect(leadingTable("let aid = 'x';\nAlertEvidence | where AlertId == aid")).toBe(
      "AlertEvidence",
    );
    expect(leadingTable("let a = 1;\nlet b = 2;\nAlertInfo | take 1")).toBe("AlertInfo");
  });

  test.each([
    ["a bare let with no following table", "let aid = 'x';"],
    ["a scoped search", 'search in (AlertInfo, AlertEvidence) "eicar"'],
    ["a union", "union AlertInfo, AlertEvidence | take 1"],
    ["print", "print x = 1"],
  ] as const)("%s names no table rather than inventing one", (_label, query) => {
    // Undefined is the honest answer: the caller falls back to bounded raw query text, where a
    // made-up table name would reach the tally and outrank the real ones.
    expect(leadingTable(query)).toBeUndefined();
  });
});

describe("severity across products", () => {
  test.each([
    ["Sentinel PascalCase", "Informational", "Informational"],
    ["Defender lowercase", "informational", "Informational"],
    ["Defender lowercase high", "high", "High"],
    ["Sentinel PascalCase high", "High", "High"],
    ["mixed case", "MeDiUm", "Medium"],
  ] as const)("%s maps to a known severity", (_label, raw, expected) => {
    expect(severityOf(raw)).toBe(expected);
  });

  test("an absent severity stays Unknown rather than being guessed", () => {
    expect(severityOf(undefined)).toBe("Unknown");
  });

  test("a value neither product uses stays Unknown", () => {
    expect(severityOf("catastrophic")).toBe("Unknown");
  });
});

describe("configuration", () => {
  /**
   * PRD-8 §4.1 D13 names the console among the things that may not assume a Sentinel profile
   * exists. The environment column used to be the literal string "microsoft-sentinel", so a
   * Defender-standalone deployment was described as running Sentinel.
   */
  test("describes a Defender deployment as Defender, not as Sentinel", () => {
    const rows = toConfigRows(
      run({
        config: {
          resultMaxChars: 40_000,
          source: {
            kind: "microsoft-defender-xdr",
            connector: "microsoft-graph-security",
            target: "https://graph.microsoft.com/v1.0/security",
            queryLanguage: "kql",
          },
          alertWindow: "P365D",
          queryMaxRows: 1_234,
          webSearchConfigured: true,
        },
      }),
      {
        ...env,
        SECURITY_SOURCES: "defender",
        DEFENDER_ALERT_WINDOW: "P7D",
        DEFENDER_QUERY_MAX_ROWS: 500,
      },
    );

    const cell = (label: string) => rows.find((row) => row.label === label);
    expect(cell("source kind")).toMatchObject({
      thisRun: "microsoft-defender-xdr",
      currentEnv: "microsoft-defender-xdr",
    });
    expect(cell("source connector")?.currentEnv).toBe("microsoft-graph-security");
    expect(cell("source target")?.currentEnv).toBe("https://graph.microsoft.com/v1.0/security");
    // The two columns are never merged: this run drew from a year, the environment is set to a
    // week, and the drift is the point (PRD-3 §8.6).
    expect(cell("alert window")).toMatchObject({ thisRun: "P365D", currentEnv: "P7D" });
    expect(cell("query row cap")).toMatchObject({ thisRun: "1,234", currentEnv: "500" });
  });

  /** Absent stays absent — a Sentinel run never borrows a window it did not draw from. */
  test("a run with no alert window shows a dash rather than the environment's", () => {
    const rows = toConfigRows(
      run({ config: { resultMaxChars: 40_000, webSearchConfigured: false } }),
      { ...env, SECURITY_SOURCES: "defender", DEFENDER_ALERT_WINDOW: "P7D" },
    );
    expect(rows.find((row) => row.label === "alert window")?.thisRun).not.toBe("P7D");
  });

  test("shows configured endpoint settings beside the values recorded on the run", () => {
    const rows = toConfigRows(
      run({
        config: {
          thinkingLevel: "off",
          resultMaxChars: 40_000,
          source: {
            kind: "microsoft-sentinel",
            connector: "mock-sentinel-rest",
            target: "http://localhost:8787",
            queryLanguage: "kql",
          },
          webSearchConfigured: false,
          modelBaseUrl: "https://recorded.example/v1",
          modelContextWindow: 32_768,
          modelMaxTokens: 2_048,
        },
      }),
      {
        ...env,
        LLAMA_SERVER_BASE_URL: "https://current.example/v1",
        LLAMA_SERVER_MODEL: "local-model",
        LLAMA_SERVER_CONTEXT_WINDOW: 65_536,
        LLAMA_SERVER_MAX_TOKENS: 4_096,
      },
    );

    expect(rows.find((row) => row.label === "model base url")).toEqual({
      label: "model base url",
      thisRun: "https://recorded.example/v1",
      currentEnv: "https://current.example/v1",
    });
    expect(rows.find((row) => row.label === "model context window")?.thisRun).toBe("32,768");
    expect(rows.find((row) => row.label === "model max tokens")?.currentEnv).toBe("4,096");
    expect(rows.find((row) => row.label === "source connector")?.thisRun).toBe(
      "mock-sentinel-rest",
    );
    expect(rows.find((row) => row.label === "source target")?.thisRun).toBe(
      "http://localhost:8787",
    );
    expect(rows.find((row) => row.label === "query language")?.thisRun).toBe("kql");
  });

  test("does not infer neutral source fields from a legacy Sentinel URL", () => {
    const rows = toConfigRows(
      run({
        config: {
          resultMaxChars: 40_000,
          sentinelBaseUrl: "http://legacy.example",
          webSearchConfigured: false,
        },
      }),
      env,
    );

    for (const label of ["source kind", "source connector", "source target", "query language"]) {
      expect(rows.find((row) => row.label === label)?.thisRun).toBe("—");
    }
  });

  test("omits endpoint rows when neither side recorded one", () => {
    expect(toConfigRows(run({}), env).some((row) => row.label === "model base url")).toBe(false);
  });
});

describe("classifyRun", () => {
  const now = Date.parse("2026-08-19T10:00:00.000Z");

  test("finished sweeps report what they recorded", () => {
    expect(classifyRun({ run: run({ status: "completed" }), now })).toBe("completed");
    expect(classifyRun({ run: run({ status: "interrupted" }), now })).toBe("interrupted");
  });

  test("a sweep between alerts is still running, not stale", () => {
    // The artifact is only flushed between alerts, and one alert may take the whole per-alert
    // ceiling. A fixed few-minute threshold would call this healthy run dead.
    const artifact = run({
      status: "running",
      completedAt: "2026-08-19T09:52:00.000Z",
      limits: { timeoutMs: 600_000 },
    });
    expect(classifyRun({ run: artifact, now })).toBe("running");
  });

  test("a sweep past its own ceiling with nothing moving is stale", () => {
    const artifact = run({
      status: "running",
      completedAt: "2026-08-19T09:40:00.000Z",
      limits: { timeoutMs: 600_000 },
    });
    expect(classifyRun({ run: artifact, now })).toBe("stale");
    // ...unless its transcript is still growing, which is direct evidence of life.
    expect(classifyRun({ run: artifact, now, traceGrowing: true })).toBe("running");
  });

  test("an artifact predating the lifecycle field is finished, not running", () => {
    expect(classifyRun({ run: run({ completedAt: "2026-08-19T08:00:00.000Z" }), now })).toBe(
      "completed",
    );
  });
});

describe("alerts a sweep has not finished", () => {
  const planned = [
    { alertId: "alert-1", alertTitle: "First alert" },
    { alertId: "alert-2", alertTitle: "Second alert" },
  ];
  const finished: RunResult = {
    alertId: "alert-1",
    alertTitle: "First alert",
    status: "completed",
  };

  test("a running sweep offers a row for each alert it has not reached", () => {
    const rows = resultsWithPending(
      run({ status: "running", alertCount: 2, plannedAlerts: planned, results: [finished] }),
    );
    expect(rows.map((row) => row.alertId)).toEqual(["alert-1", "alert-2"]);
    // Planned order, so a finishing alert replaces its own row rather than shifting the selection.
    expect(rows[1]?.status).toBe("running");
  });

  test("a finished or abandoned sweep has no pending alerts", () => {
    for (const status of ["completed", "interrupted"]) {
      expect(
        pendingResults(run({ status, alertCount: 2, plannedAlerts: planned, results: [finished] })),
      ).toEqual([]);
    }
  });

  test("a run is named by the alert it is investigating, not by what has finished", () => {
    // The symptom this fixes: a single-alert run has no result for its whole lifetime.
    expect(
      runLabel(
        run({
          status: "running",
          alertCount: 1,
          plannedAlerts: [{ alertId: "alert-1", alertTitle: "Anonymous sharing" }],
        }),
      ),
    ).toBe("Anonymous sharing");
    // A sweep is sized by what it set out to cover, not by what it has got through.
    expect(runLabel(run({ status: "running", alertCount: 9, results: [finished] }))).toBe(
      "9 alerts",
    );
    // Artifacts written before the planned list existed keep the old answer.
    expect(runLabel(run({ status: "running" }))).toBe("(no alerts yet)");
  });
});

describe("the Case tab on older artifacts (PRD-15 D3 fallbacks)", () => {
  test("a current-shape run shows its call in words, its reasons and its evidence", async () => {
    const artifact = await readRun(
      join(FIXTURES, "runs/01a0194c-b7c1-7000-8a3b-fe9d2b647919.json"),
    );
    if ("issue" in artifact) throw new Error("fixture unreadable");
    const result = artifact.results[0]!;
    const text = linesText(
      caseLines(toCaseView({ result, live: false, width: 68, expanded: new Set() }), -1, 68),
    );
    expect(text).toContain("AGENT SAYS  True positive");
    expect(text).toContain("WHY ");
    expect(text).toContain("FOUND");
    // No likelihood and no impact anywhere on the tab (D6).
    expect(text).not.toMatch(/\d+%/);
    expect(text).not.toContain("confirmed-compromise");
  });

  test("a failed investigation says so in place of a call", async () => {
    const artifact = await readRun(join(FIXTURES, "runs/failed-run.json"));
    if ("issue" in artifact) throw new Error("fixture unreadable");
    const text = linesText(
      caseLines(
        toCaseView({ result: artifact.results[0]!, live: false, width: 68, expanded: new Set() }),
        -1,
        68,
      ),
    );
    expect(text).toContain("FAILED — InvestigationStepLimitError");
  });
});

const traceWith = (args: unknown): TraceIndex => ({
  path: "trace.jsonl",
  runId: "run",
  alertId: "alert",
  startedAt: "2026-08-19T09:00:00.000Z",
  complete: false,
  turns: [],
  toolCalls: [
    {
      seq: 1,
      turn: 1,
      at: "2026-08-19T09:00:01.000Z",
      toolCallId: "call-1",
      toolName: "query_security_data",
      args,
    },
  ],
  totals: { totalTokens: 0, cost: 0 },
  nextOffset: 0,
  unparsed: 0,
});
describe("the Investigation tab (PRD-15 D4)", () => {
  test("one step per call, each on two lines, and one footer line", async () => {
    const index = await indexTrace(
      join(
        FIXTURES,
        "traces/01a0194a-90fd-7000-b417-5eea46721c99-cc6430ca-0fc5-b704-c048-1d5f3d8a2524.jsonl",
      ),
    );
    const view = toInvestigationView({
      index,
      width: 70,
      selected: 0,
      cited: new Set(),
      submitted: true,
    });
    expect(view.steps).toHaveLength(11);
    expect(view.lines.map(lineText).filter((line) => line.includes("turns ·"))).toHaveLength(1);
    expect(linesText(view.lines)).toContain("submitted — True positive");
  });

  test("reads the table a query opens with", () => {
    expect(leadingTable("SecurityEvent\n| where EventID == 4625")).toBe("SecurityEvent");
    expect(leadingTable("// a comment\nCommonSecurityLog | take 1")).toBe("CommonSecurityLog");
    expect(leadingTable("| where x")).toBeUndefined();
  });

  test("digests KQL, and shows another language's query as its raw text", () => {
    const index = traceWith({ query: "SecurityEvent\n| take 1" });
    const kql = toInvestigationView({
      index,
      width: 70,
      selected: 0,
      cited: new Set(),
      submitted: false,
    });
    expect(linesText(kql.lines)).toContain("SecurityEvent");
    expect(linesText(kql.lines)).toContain("[any time] all events");
    const fixtureql = toInvestigationView({
      index,
      width: 70,
      selected: 0,
      cited: new Set(),
      submitted: false,
      isKql: () => false,
    });
    expect(linesText(fixtureql.lines)).toContain("SecurityEvent | take 1");
    expect(linesText(fixtureql.lines)).not.toContain("[any time]");
  });

  test("a turn's reasoning wraps inside the pane, three lines at most, cut with …", () => {
    const thought = Array.from({ length: 60 }, (_, at) => `word${at}`).join(" ");
    const short = { ...traceWith({ query: "SecurityEvent" }) };
    const index: TraceIndex = {
      ...short,
      turns: [
        { index: 1, at: "2026-08-19T09:00:01.000Z", thinkingPreview: `**Plan**\n${thought}` },
      ],
    };
    const width = 60;
    const view = toInvestigationView({
      index,
      width,
      selected: 0,
      cited: new Set(),
      submitted: false,
    });
    const reasoning = view.lines.map(lineText).slice(0, 3);
    expect(reasoning[0]).toStartWith(" ┄ turn 1 · Plan word0");
    for (const line of reasoning) expect(line.length).toBeLessThanOrEqual(width);
    expect(reasoning[2]).toEndWith("…");
    // Continuation lines hang under the reasoning, not under the turn number.
    expect(reasoning[1]).toStartWith(" ".repeat(" ┄ turn 1 · ".length));
    // The fourth line is the step itself: nothing past three lines of reasoning.
    expect(view.stepLine[0]).toBe(3);
  });

  test("renders missing trace arguments as empty text", () => {
    const call = traceWith(undefined).toolCalls[0]!;
    expect(callArgsText(stepActivityRow(call))).toBe("");
  });
});

describe("Case order", () => {
  const result: RunResult = {
    alertId: "d52663c4",
    alertTitle: "Known malicious domain resolved",
    status: "completed",
    startedAt: "2026-08-19T12:10:43.387Z",
    completedAt: "2026-08-19T12:11:29.081Z",
    durationMs: 45_694,
    alert: {
      severity: "High",
      startTimeUtc: "2020-03-20T16:52:16.153Z",
      timeGenerated: "2020-03-20T16:52:16.153Z",
      tactics: ["CommandAndControl"],
      techniques: ["T1071"],
      compromisedEntity: "17.81.146.1",
    },
    summary: {
      tpPercent: 72,
      fpPercent: 28,
      tpReason: "for",
      fpReason: "against",
      whatHappened: "narrative",
      impact: "unknown",
      keyEvidence: ["evidence"],
      researchDone: ["looked"],
    },
  };

  test("alert, entities, the call, then the case for it and against it, then evidence and steps", () => {
    const facts = enrichWithAlertJson(alertFactsFromResult(result), {
      properties: { entities: [{ type: "ip", address: "17.81.146.1" }] },
    });
    const lines = caseLines(
      toCaseView({ result, facts, live: false, width: 68, expanded: new Set() }),
      -1,
      68,
    ).map(lineText);
    const at = (needle: string): number => lines.findIndex((line) => line.includes(needle));

    expect(at("ALERT")).toBe(0);
    expect(at("ENTITIES")).toBeGreaterThan(at("ASSET"));
    expect(at("AGENT SAYS  True positive")).toBeGreaterThan(at("ENTITIES"));
    // At 72% the leading side is the malicious one: Why is tpReason, Against is fpReason.
    expect(lines[at("WHY")]).toContain("for");
    expect(lines[at("AGAINST")]).toContain("against");
    expect(at("FOUND")).toBeGreaterThan(at("AGAINST"));
    expect(at("DID")).toBeGreaterThan(at("FOUND"));
    expect(at("WHAT HAPPENED")).toBeGreaterThan(at("DID"));
    // The narrative is collapsed, and nothing on the tab is a percentage or the impact.
    expect(lines.join("\n")).not.toContain("narrative");
    expect(lines.join("\n")).not.toMatch(/\d+%|IMPACT|unknown impact/);
  });
});
