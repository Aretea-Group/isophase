import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";

import {
  InvestigationHarness,
  type InvestigationMetrics,
} from "../apps/investigator/src/harness.ts";
import { createSentinelSourceBundle } from "../apps/investigator/src/source-profile.ts";
import { createTracer } from "../apps/investigator/src/trace.ts";
import { classifyQueryOutcome } from "../packages/contracts/src/query-outcomes.ts";
import {
  SentinelApiClient,
  type SecurityDataSource,
} from "../packages/sentinel-client/src/index.ts";
import {
  compareArms,
  countOutcomes,
  followUps,
  loadReplays,
  minimumDetectableEffect,
  parseTrace,
  replayColumnRepairs,
  signFlipPValue,
  type TracedInvestigation,
  unitOf,
} from "./query-outcomes.ts";

const UNKNOWN = "'project' operator: Failed to resolve scalar expression named 'Nope'.";

/** A minimal trace in the tracer's JSONL shape: one event per line. */
function trace(
  turns: { query: string; error?: string; rows?: unknown[][]; source?: string; arg?: string }[][],
): string {
  const events: unknown[] = [];
  let id = 0;
  for (const calls of turns) {
    events.push({ type: "turn_start" });
    for (const call of calls) {
      id += 1;
      events.push({
        type: "tool_execution_start",
        toolCallId: `c${id}`,
        toolName: "query_security_data",
        args: {
          [call.arg ?? "query"]: call.query,
          ...(call.source ? { source: call.source } : {}),
        },
      });
    }
    id -= calls.length;
    for (const call of calls) {
      id += 1;
      const text =
        call.error ??
        JSON.stringify({
          tables: [{ name: "PrimaryResult", columns: [], rows: call.rows ?? [["x"]] }],
          truncation: { truncated: false, returnedRows: 1, maxRows: 500 },
        });
      events.push({
        type: "tool_execution_end",
        toolCallId: `c${id}`,
        toolName: "query_security_data",
        result: { content: [{ type: "text", text }] },
        isError: call.error !== undefined,
      });
    }
  }
  return events.map((event) => JSON.stringify(event)).join("\n");
}

describe("reading traces", () => {
  test("a trace file's unit is its alert id", () => {
    expect(unitOf("runs/traces/0193b9e2-7c1a-7f00-8a11-0123456789ab-alert-1.jsonl")).toBe(
      "alert-1",
    );
    expect(unitOf("other-name.jsonl")).toBe("other-name");
  });

  test("calls are classified by turn, and pre-`574f66c` `kql` arguments are read", () => {
    const parsed = parseTrace(
      "a",
      trace([
        [{ query: "T | project Nope", error: UNKNOWN }, { query: "U | take 1" }],
        [{ query: "T | count", arg: "kql", rows: [[0]] }],
      ]),
    );
    expect(parsed.calls.map(({ turn, outcome }) => ({ turn, outcome }))).toEqual([
      { turn: 1, outcome: "unknown_column" },
      { turn: 1, outcome: "ok" },
      { turn: 2, outcome: "zero_rows" },
    ]);
    expect(countOutcomes([parsed])).toMatchObject({ unknown_column: 1, ok: 1, zero_rows: 1 });
  });
});

describe("PRD-13 G7 — the follow-up after a failing turn", () => {
  test("is the first later call to the same source and leading table", () => {
    const parsed = parseTrace(
      "a",
      trace([
        // The parallel call in the failing turn is part of the event, not its follow-up.
        [{ query: "T | project Nope", error: UNKNOWN }, { query: "T | take 1" }],
        [{ query: "U | take 1" }],
        [{ query: "T | project Real" }],
      ]),
    );
    expect(followUps(parsed)).toEqual(["succeeded"]);
  });

  test("a different source is not a follow-up; none at all is abandoned", () => {
    const parsed = parseTrace(
      "a",
      trace([
        [{ query: "T | project Nope", error: UNKNOWN }],
        [{ query: "T | project Real", source: "defender" }],
      ]),
    );
    expect(followUps(parsed)).toEqual(["abandoned"]);
  });

  test("a follow-up that fails again is a failure", () => {
    const parsed = parseTrace(
      "a",
      trace([
        [{ query: "T | project Nope", error: UNKNOWN }],
        [{ query: "T | project Nope2", error: UNKNOWN }],
      ]),
    );
    expect(followUps(parsed)).toEqual(["failed", "abandoned"]);
  });
});

function failThenRecover(recover: boolean): string {
  return trace([
    [{ query: "T | project Nope", error: UNKNOWN }],
    [recover ? { query: "T | project Real" } : { query: "T | project Bad", error: UNKNOWN }],
  ]);
}

function arm(recover: boolean, units: string[]): TracedInvestigation[] {
  return units.map((unit) => parseTrace(unit, failThenRecover(recover)));
}

describe("PRD-13 D19 — the comparison", () => {
  test("the sign-flip test is exact for small n", () => {
    // Five positive differences: only the all-positive assignment reaches the observed sum.
    expect(signFlipPValue([1, 1, 1, 1, 1])).toBe(1 / 32);
    // Four cannot reach significance at 0.05, which is why G7 pre-registers a minimum of 8.
    expect(signFlipPValue([1, 1, 1, 1])).toBeGreaterThan(0.05);
    expect(signFlipPValue([])).toBe(1);
  });

  test("is seeded and stable beyond the exact range", () => {
    const many = Array.from({ length: 24 }, (_, index) => (index % 3 === 0 ? -0.2 : 0.5));
    expect(signFlipPValue(many)).toBe(signFlipPValue(many));
    expect(signFlipPValue(many)).toBeLessThan(0.05);
  });

  test("compares per-unit success shares over units informative in both arms", () => {
    const result = compareArms(arm(false, ["a", "b", "c"]), arm(true, ["a", "b", "d"]));

    expect(result.informative.map((row) => row.unit)).toEqual(["a", "b"]);
    expect(result.meanDifference).toBe(1);
    expect(result.pValue).toBe(0.25);
  });

  test("the reported detectable effect shrinks with more informative units", () => {
    expect(minimumDetectableEffect(0.4, 32)).toBeLessThan(minimumDetectableEffect(0.4, 8));
  });
});

describe("PRD-13 AC17 (unit) — the artifact and the trace count the same run the same way", () => {
  test("queryOutcomes equals the script's count from the run's own trace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "query-outcomes-"));
    try {
      const responses = [
        { query: "SecurityEvent | project Nope" },
        { query: "SecurityEvent | where Account == 'x'" },
        { query: "SecurityEvent | count" },
        { query: "SecurityEvent | take 2" },
      ];
      const client = {
        getSchema: async () => ({
          tables: [{ name: "SecurityEvent", columns: [{ name: "Account", type: "string" }] }],
        }),
        query: async (query: string) => {
          if (query.includes("Nope")) throw new Error(UNKNOWN);
          const rows = query.includes("== 'x'") ? [] : query.includes("count") ? [[0]] : [["a"]];
          return {
            tables: [{ name: "PrimaryResult", columns: [], rows }],
            truncation: { truncated: false, returnedRows: rows.length, maxRows: 500 },
          };
        },
      } as unknown as SecurityDataSource;
      const bundle = {
        client,
        profile: createSentinelSourceBundle({
          connector: "mock",
          baseUrl: "http://localhost:8787",
        }).profile,
      };
      const faux = fauxProvider();
      faux.setResponses([
        fauxAssistantMessage(
          responses.map((args) =>
            fauxToolCall("query_security_data", { ...args, purpose: "check" }),
          ),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall("submit_investigation", {
            tpPercent: 10,
            benignBasis: "rule-misfire",
            tpReason: "r",
            fpPercent: 90,
            fpReason: "r",
            whatHappened: "w",
            impact: "none",
            keyEvidence: ["k"],
            researchDone: ["r"],
          }),
          { stopReason: "toolUse" },
        ),
      ]);
      const tracer = createTracer({
        runId: "0193b9e2-7c1a-7f00-8a11-0123456789ab",
        alertId: "alert-1",
        dir,
        console: false,
      });
      let metrics: InvestigationMetrics | undefined;

      await new InvestigationHarness({
        securitySources: { sources: new Map([["sentinel", bundle]]), primary: bundle },
        webSearch: { search: async () => [] },
        webFetch: { fetchPage: async () => ({ url: "https://x.test", title: "", content: "" }) },
        model: faux.getModel() as unknown as Model<Api>,
        streamFn: faux.provider.streamSimple,
        instructions: "Test.",
      }).investigate(
        {
          id: "alert-1",
          title: "t",
          description: "",
          tactics: [],
          techniques: [],
          entities: [],
          native: null,
        },
        { onEvent: tracer.onEvent, onMetrics: (value) => (metrics = value) },
      );

      const [file] = await readdir(dir);
      const parsed = parseTrace("alert-1", await Bun.file(join(dir, file ?? "")).text());
      expect(metrics?.queryOutcomes).toEqual(countOutcomes([parsed]));
      expect(metrics?.queryOutcomes).toMatchObject({ unknown_column: 1, zero_rows: 2, ok: 1 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * PRD-13 AC17 over the pilot's captured cases. They stay outside version control under `.data/`,
 * so this suite skips itself when the file is absent, as the integration suites do.
 *
 * The file's shape: `{ "description", "cases": [{ "id", "class", "error", "query", "occurrences",
 * "provenance": { "origin", "connector", … } }] }`. Its `class` labels are the capturer's proposals,
 * not this classifier's, so the test checks D18's own pilot counts (PRD-13 §4.1 D18) instead.
 */
const CAPTURED = join(import.meta.dir, "..", ".data", "fixtures", "query-errors.json");
const captured = await Bun.file(CAPTURED).exists();
if (!captured) console.info(`[query-outcomes] skipping AC17 captured cases: ${CAPTURED} is absent`);

/** D18's pilot column: failure occurrences per class over the 46 captured cases. */
const PILOT_COUNTS = {
  no_time_column: 41,
  unknown_column: 29,
  unknown_table: 1,
  wildcard_argument: 27,
  reserved_word: 4,
  tool_argument: 4,
};

describe.skipIf(!captured)("PRD-13 AC17 — the pilot's captured error cases", () => {
  interface CapturedCase {
    id: string;
    error: string;
    query: string | null;
    occurrences: number;
    provenance: { connector?: string };
  }
  const load = async () => ((await Bun.file(CAPTURED).json()) as { cases: CapturedCase[] }).cases;
  const classify = (entry: CapturedCase) =>
    classifyQueryOutcome({ query: entry.query ?? undefined, isError: true, text: entry.error });

  test("46 cases and 106 occurrences land in D18's classes with the pilot's counts, and every one is a failure", async () => {
    const cases = await load();
    expect(cases).toHaveLength(46);
    const totals: Record<string, number> = {};
    for (const entry of cases) {
      const outcome = classify(entry);
      totals[outcome] = (totals[outcome] ?? 0) + entry.occurrences;
    }
    expect(totals).toEqual(PILOT_COUNTS);
    expect(Object.values(totals).reduce((sum, count) => sum + count, 0)).toBe(106);
  });

  test("each connector's message format classifies without falling to `other` or `syntax`", async () => {
    const cases = await load();
    const connectors = new Set(cases.map((entry) => entry.provenance.connector ?? "harness"));
    expect(connectors.size).toBeGreaterThan(1);
    const unclassified = cases
      .filter((entry) => ["other", "syntax"].includes(classify(entry)))
      .map((entry) => entry.id);
    expect(unclassified).toEqual([]);
  });

  test("a `Columns of` suffix changes no case's class", async () => {
    for (const entry of await load()) {
      expect({
        id: entry.id,
        outcome: classifyQueryOutcome({
          query: entry.query ?? undefined,
          isError: true,
          text: `${entry.error}\n\nColumns of T: A, B`,
        }),
      }).toEqual({ id: entry.id, outcome: classify(entry) });
    }
  });
});

/** A trace with one schema lookup, one made-up column and the model's corrected query. */
function repairTrace(next: string): string {
  const event = JSON.stringify;
  return [
    event({ type: "turn_start" }),
    event({
      type: "tool_execution_start",
      toolCallId: "s1",
      toolName: "get_security_schema",
      args: { tables: ["DeviceEvents"], source: "defender" },
    }),
    event({
      type: "tool_execution_end",
      toolCallId: "s1",
      toolName: "get_security_schema",
      isError: false,
      result: {
        content: [
          {
            type: "text",
            text: "Only listed columns exist.\nDeviceEvents(Timestamp:datetime,DeviceName:string,ActionType:string)",
          },
        ],
      },
    }),
    event({ type: "turn_start" }),
    event({
      type: "tool_execution_start",
      toolCallId: "q1",
      toolName: "query_security_data",
      args: { query: "DeviceEvents | project DeviceNme", source: "defender" },
    }),
    event({
      type: "tool_execution_end",
      toolCallId: "q1",
      toolName: "query_security_data",
      isError: true,
      result: {
        content: [{ type: "text", text: "Failed to resolve scalar expression named 'DeviceNme'" }],
      },
    }),
    event({ type: "turn_start" }),
    event({
      type: "tool_execution_start",
      toolCallId: "q2",
      toolName: "query_security_data",
      args: { query: next, source: "defender" },
    }),
    event({
      type: "tool_execution_end",
      toolCallId: "q2",
      toolName: "query_security_data",
      isError: false,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              tables: [{ name: "PrimaryResult", columns: [], rows: [["x"]] }],
              truncation: { truncated: false, returnedRows: 1, maxRows: 500 },
            }),
          },
        ],
      },
    }),
  ].join("\n");
}

describe("PRD-13 AC22 — D20's repair replayed offline", () => {
  test("Given a made-up column and a later successful query, Then the message is preserved, every column appended, and the meant column ranked", () => {
    expect(replayColumnRepairs("a", repairTrace("DeviceEvents | project DeviceName"))).toEqual([
      {
        unit: "a",
        table: "DeviceEvents",
        unresolved: "DeviceNme",
        preserved: true,
        complete: true,
        meant: "DeviceName",
        rank: 1,
      },
    ]);
  });

  test("a follow-up naming no single new column stays unpaired", () => {
    const [replay] = replayColumnRepairs("a", repairTrace("DeviceEvents | take 1"));
    expect(replay).toMatchObject({ preserved: true, complete: true });
    expect(replay?.meant).toBeUndefined();
  });
});

/**
 * AC22 over the traces captured on this machine (`.data/`, outside version control). Skips itself
 * when there are none, as the integration suites do.
 */
const DATA = join(import.meta.dir, "..", ".data");
const localReplays = await loadReplays(DATA).catch(() => []);
if (localReplays.length === 0) {
  console.info(
    `[query-outcomes] skipping AC22 local replay: no unknown-column cases under ${DATA}`,
  );
}

describe.skipIf(localReplays.length === 0)("PRD-13 AC22 — the captured local cases", () => {
  test("every case keeps the engine message byte for byte and appends every real column", () => {
    expect(localReplays.filter((replay) => !replay.preserved || !replay.complete)).toEqual([]);
  });
});

/**
 * AC17's last clause over a fresh emulator run: the lab's real engine messages and results, the
 * harness's counters, and the script's count from the same run's trace agree.
 *
 *   bun run infra:up && bun run data:bootstrap
 */
const labUrl = process.env["SENTINEL_BASE_URL"] ?? "http://localhost:8787";
const labUp = await fetch(`${labUrl}/health`, { signal: AbortSignal.timeout(2_000) })
  .then(
    async (response) =>
      response.ok && ((await response.json()) as { status?: string }).status === "ok",
  )
  .catch(() => false);
if (!labUp)
  console.info(`[query-outcomes] skipping AC17 emulator run: no healthy lab at ${labUrl}`);

describe.skipIf(!labUp)("PRD-13 AC17 — a fresh emulator run", () => {
  test("Given a run over the Kusto Emulator, Then InvestigationResult.queryOutcomes equals the script's count from its trace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "query-outcomes-lab-"));
    try {
      const client = new SentinelApiClient({ baseUrl: labUrl, timeoutMs: 60_000 });
      const bundle = {
        client,
        profile: createSentinelSourceBundle({ connector: "mock", baseUrl: labUrl }).profile,
      };
      const queries = [
        "AuditLogsHunting_CL | project OperationNme",
        "AuditLogsHunting_CL | where TimeGenerated > ago(1d)",
        "AuditLogsHunting_CL | summarize first = count()",
        "AuditLogsHunting_CL | where OperationName == 'no-such-operation' | count",
        "AuditLogsHunting_CL | take 2",
        "NoSuchTable_CL | take 1",
      ];
      const faux = fauxProvider();
      faux.setResponses([
        fauxAssistantMessage(
          queries.map((query) => fauxToolCall("query_security_data", { query, purpose: "check" })),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall("submit_investigation", {
            tpPercent: 10,
            benignBasis: "rule-misfire",
            tpReason: "r",
            fpPercent: 90,
            fpReason: "r",
            whatHappened: "w",
            impact: "none",
            keyEvidence: ["k"],
            researchDone: ["r"],
          }),
          { stopReason: "toolUse" },
        ),
      ]);
      const [alert] = await client.listAlerts(1);
      if (alert === undefined) throw new Error("The lab returned no alerts.");
      const tracer = createTracer({
        runId: "0193b9e2-7c1a-7f00-8a11-0123456789ab",
        alertId: alert.id,
        dir,
        console: false,
      });
      let metrics: InvestigationMetrics | undefined;
      await new InvestigationHarness({
        securitySources: { sources: new Map([["sentinel", bundle]]), primary: bundle },
        webSearch: { search: async () => [] },
        webFetch: { fetchPage: async () => ({ url: "https://x.test", title: "", content: "" }) },
        model: faux.getModel() as unknown as Model<Api>,
        streamFn: faux.provider.streamSimple,
        instructions: "Test.",
      }).investigate(alert, { onEvent: tracer.onEvent, onMetrics: (value) => (metrics = value) });

      const [file] = await readdir(dir);
      const parsed = parseTrace(alert.id, await Bun.file(join(dir, file ?? "")).text());
      expect(metrics?.queryOutcomes).toEqual(countOutcomes([parsed]));
      expect(metrics?.queryOutcomes).toMatchObject({
        unknown_column: 1,
        no_time_column: 1,
        reserved_word: 1,
        zero_rows: 1,
        ok: 1,
        unknown_table: 1,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
