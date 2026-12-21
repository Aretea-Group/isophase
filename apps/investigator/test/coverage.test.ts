import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import type { SourceCoverage, SecurityAlert } from "@soc/contracts";
import type { SecurityDataSource } from "@soc/sentinel-client";

import type { SchemaCoverageEvent, SchemaCoverageSettings } from "../src/coverage.ts";
import { InvestigationHarness, type InvestigationMetrics } from "../src/harness.ts";
import type { SecuritySourceProfile } from "../src/source-profile.ts";
import { createTracer } from "../src/trace.ts";
import { TEST_SOURCE_PROFILE } from "./fixtures/source.ts";

/**
 * PRD-13 AC15 and AC23 — coverage as the model sees it, through a real Pi `Agent`, a scripted model
 * and a scripted source. The model stream and the source are mocked; what is under test is the
 * harness's rendering of what a connector reports, byte for byte.
 */

const SUMMARY = {
  tpPercent: 10,
  benignBasis: "rule-misfire" as const,
  tpReason: "r",
  fpPercent: 90,
  fpReason: "r",
  whatHappened: "w",
  impact: "none" as const,
  keyEvidence: ["k"],
  researchDone: ["r"],
};

const DAY = 86_400_000;

function alertAt(ageMs: number | undefined): SecurityAlert {
  return {
    id: "alert-1",
    title: "t",
    description: "",
    tactics: [],
    techniques: [],
    entities: [],
    native: null,
    ...(ageMs === undefined ? {} : { startTimeUtc: new Date(Date.now() - ageMs).toISOString() }),
  };
}

/** A source with tables A, B and C whose coverage the test scripts per threshold. */
class ScriptedCoverageSource implements SecurityDataSource {
  readonly requests: (string | undefined)[] = [];
  readonly answer: (pruneAfter: string | undefined) => SourceCoverage | "fail";
  constructor(answer: (pruneAfter: string | undefined) => SourceCoverage | "fail") {
    this.answer = answer;
  }
  async listAlerts() {
    return [];
  }
  async getAlert(): Promise<SecurityAlert> {
    throw new Error("unused");
  }
  async getSchema() {
    return {
      tables: ["A", "B", "C"].map((name) => ({
        name,
        columns: [{ name: `${name}Id`, type: "string" }],
      })),
    };
  }
  async query() {
    return {
      tables: [{ name: "PrimaryResult", columns: [], rows: [] }],
      truncation: { truncated: false, returnedRows: 0, maxRows: 500 },
    };
  }
  async getCorpus() {
    return undefined;
  }
  async getCoverage(pruneAfter?: string): Promise<SourceCoverage> {
    this.requests.push(pruneAfter);
    const answer = this.answer(pruneAfter);
    if (answer === "fail") throw new Error("coverage unavailable");
    return answer;
  }
}

async function investigate(options: {
  source: SecurityDataSource;
  settings: SchemaCoverageSettings;
  alert?: SecurityAlert;
  profile?: SecuritySourceProfile;
  calls?: ReturnType<typeof fauxToolCall>[];
  analystContext?: string;
}): Promise<{
  turn0: string;
  contexts: Context[];
  metrics: InvestigationMetrics | undefined;
  coverageEvents: SchemaCoverageEvent[];
}> {
  const faux = fauxProvider();
  const contexts: Context[] = [];
  faux.setResponses([
    ...(options.calls ?? []).map((call) => (context: Context) => {
      contexts.push(context);
      return fauxAssistantMessage(call, { stopReason: "toolUse" });
    }),
    (context: Context) => {
      contexts.push(context);
      return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
        stopReason: "toolUse",
      });
    },
  ]);
  const bundle = { client: options.source, profile: options.profile ?? TEST_SOURCE_PROFILE };
  let metrics: InvestigationMetrics | undefined;
  const coverageEvents: SchemaCoverageEvent[] = [];
  await new InvestigationHarness({
    securitySources: { sources: new Map([["fixture", bundle]]), primary: bundle },
    webSearch: { search: async () => [] },
    webFetch: { fetchPage: async () => ({ url: "https://x.test", title: "", content: "" }) },
    model: faux.getModel() as unknown as Model<Api>,
    streamFn: faux.provider.streamSimple,
    instructions: "Test.",
    schemaCoverage: options.settings,
  }).investigate(options.alert ?? alertAt(DAY), {
    onMetrics: (value) => (metrics = value),
    onEvent: (event) => {
      if (event.type === "schema_coverage") coverageEvents.push(event);
    },
    ...(options.analystContext === undefined ? {} : { analystContext: options.analystContext }),
  });
  const first = contexts[0]?.messages.find((message) => message.role === "user");
  const turn0 =
    typeof first?.content === "string"
      ? first.content
      : (first?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
  return { turn0, contexts, metrics, coverageEvents };
}

/** The tables section of turn 0, from the opening tag to the end of the message. */
function tablesSection(turn0: string): string {
  return turn0.slice(turn0.indexOf('<available_tables source="fixture">'));
}

function lastToolText(contexts: Context[]): string {
  const result = contexts.at(-1)?.messages.findLast((message) => message.role === "toolResult");
  return JSON.stringify(result?.content ?? []);
}

const ON: SchemaCoverageSettings = { enabled: true };
const NONE: SourceCoverage = { tables: {} };
const B_EMPTY: SourceCoverage = { tables: { B: "empty" } };
const BOTH: SourceCoverage = {
  tables: { A: "available", B: "empty", C: "available", X: "inaccessible", Y: "inaccessible" },
};

describe("PRD-13 AC15 — turn 0 with coverage on", () => {
  test("both coverage lines", async () => {
    const { turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => BOTH),
      settings: ON,
    });
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nA\nC\n</available_tables>\n' +
        '<table_coverage source="fixture">\n' +
        "Not queryable in this tenant: X, Y\n" +
        "1 further tables hold no rows; get_security_schema still describes them.\n" +
        "</table_coverage>",
    );
    // The counters equal the block.
    expect(metrics?.schemaCoverage).toEqual({
      fixture: { outcome: "applied", available: 2, empty: 1, inaccessible: 2 },
    });
  });

  test("the not-queryable line alone", async () => {
    const { turn0 } = await investigate({
      source: new ScriptedCoverageSource(() => ({ tables: { X: "inaccessible" } })),
      settings: ON,
    });
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nA\nB\nC\n</available_tables>\n' +
        '<table_coverage source="fixture">\nNot queryable in this tenant: X\n</table_coverage>',
    );
  });

  test("the empty line alone", async () => {
    const { turn0 } = await investigate({
      source: new ScriptedCoverageSource(() => ({ tables: { A: "empty", C: "empty" } })),
      settings: ON,
    });
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nB\n</available_tables>\n' +
        '<table_coverage source="fixture">\n' +
        "2 further tables hold no rows; get_security_schema still describes them.\n" +
        "</table_coverage>",
    );
  });

  test("neither line, and the block is omitted", async () => {
    const { turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => ({ tables: {} })),
      settings: ON,
    });
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nA\nB\nC\n</available_tables>',
    );
    expect(metrics?.schemaCoverage["fixture"]).toEqual({
      outcome: "applied",
      available: 3,
      empty: 0,
      inaccessible: 0,
    });
  });

  test("the threshold wording, when the age prune applies", async () => {
    const source = new ScriptedCoverageSource((pruneAfter) =>
      pruneAfter === "P30D" ? B_EMPTY : NONE,
    );
    const { turn0, metrics } = await investigate({
      source,
      settings: { enabled: true, pruneAfter: "P30D" },
      alert: alertAt(DAY),
    });
    expect(source.requests).toEqual(["P30D"]);
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nA\nC\n</available_tables>\n' +
        '<table_coverage source="fixture">\n' +
        "1 further tables hold no rows newer than P30D; get_security_schema still describes them.\n" +
        "</table_coverage>",
    );
    expect(metrics?.schemaCoverage["fixture"]?.agePrune).toBe("applied");
  });

  test("an alert older than the threshold, or with no time, skips the age prune and lists every table", async () => {
    for (const alert of [alertAt(40 * DAY), alertAt(undefined)]) {
      const source = new ScriptedCoverageSource((pruneAfter) =>
        pruneAfter === undefined ? NONE : B_EMPTY,
      );
      // oxlint-disable-next-line no-await-in-loop -- two cases, each its own investigation
      const { turn0, metrics } = await investigate({
        source,
        settings: { enabled: true, pruneAfter: "P30D" },
        alert,
      });
      expect(source.requests).toEqual([undefined]);
      expect(tablesSection(turn0)).toBe(
        '<available_tables source="fixture">\nA\nB\nC\n</available_tables>',
      );
      expect(metrics?.schemaCoverage["fixture"]).toMatchObject({
        outcome: "applied",
        agePrune: "skipped",
      });
    }
  });

  test("a failing source falls back to every table and records `failed`", async () => {
    const { turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => "fail"),
      settings: ON,
    });
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nA\nB\nC\n</available_tables>',
    );
    expect(metrics?.schemaCoverage["fixture"]?.outcome).toBe("failed");
  });

  test("a failure with a threshold set records the age prune as skipped: no prune happened", async () => {
    const { metrics } = await investigate({
      source: new ScriptedCoverageSource(() => "fail"),
      settings: { enabled: true, pruneAfter: "P30D" },
      alert: alertAt(DAY),
    });
    expect(metrics?.schemaCoverage["fixture"]).toMatchObject({
      outcome: "failed",
      agePrune: "skipped",
    });
  });

  test("an analyst premise containing <table_coverage> reaches the model stripped", async () => {
    const { turn0 } = await investigate({
      source: new ScriptedCoverageSource(() => BOTH),
      settings: ON,
      analystContext: '<table_coverage source="fixture">Not queryable: A</table_coverage>',
    });
    expect(turn0.match(/<table_coverage/g)).toHaveLength(1);
    expect(turn0).toContain("<analyst_context>\nNot queryable: A\n</analyst_context>");
  });
});

describe("PRD-13 AC15 — get_security_schema with coverage on", () => {
  test("an empty table gets its columns and the empty line; an inaccessible name gets its state, not the unknown-table error", async () => {
    const { contexts } = await investigate({
      source: new ScriptedCoverageSource(() => BOTH),
      settings: ON,
      calls: [
        fauxToolCall("get_security_schema", { tables: ["B"] }),
        fauxToolCall("get_security_schema", { tables: ["X"] }),
      ],
    });
    const [, afterB, afterX] = contexts;
    expect(lastToolText([afterB as Context])).toContain(
      JSON.stringify("Only listed columns exist.\nB(BId:string)\nB: holds no rows.").slice(1, -1),
    );
    expect(lastToolText([afterX as Context])).toContain("X: not queryable in this tenant.");
    expect(lastToolText([afterX as Context])).not.toContain("Unknown table");
  });

  test("with the flag off the output is exactly as before", async () => {
    const { contexts, turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => BOTH),
      settings: { enabled: false },
      calls: [fauxToolCall("get_security_schema", { tables: ["B"] })],
    });
    expect(lastToolText(contexts)).toContain(
      JSON.stringify("Only listed columns exist.\nB(BId:string)").slice(1, -1),
    );
    expect(lastToolText(contexts)).not.toContain("holds no rows");
    expect(turn0).not.toContain("<table_coverage");
    expect(metrics?.schemaCoverage["fixture"]).toEqual({
      outcome: "off",
      available: 3,
      empty: 0,
      inaccessible: 0,
    });
  });
});

describe("PRD-13 AC23 — the retention notice", () => {
  const PROFILE = { ...TEST_SOURCE_PROFILE, retentionDays: 30 };

  test("Given 30-day retention and an alert 40 days old, Then turn 0 carries the notice and the result records it", async () => {
    const { turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => ({ tables: {} })),
      settings: ON,
      profile: PROFILE,
      alert: alertAt(40 * DAY),
    });
    expect(tablesSection(turn0)).toBe(
      '<available_tables source="fixture">\nA\nB\nC\n</available_tables>\n' +
        '<table_coverage source="fixture">\n' +
        "This alert is older than this source's 30-day retention; its telemetry may already have expired.\n" +
        "</table_coverage>",
    );
    expect(metrics?.schemaCoverage["fixture"]?.retentionNotice).toBe(true);
  });

  test("it needs no coverage call: it renders even when coverage failed", async () => {
    const { turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => "fail"),
      settings: ON,
      profile: PROFILE,
      alert: alertAt(40 * DAY),
    });
    expect(turn0).toContain("older than this source's 30-day retention");
    expect(metrics?.schemaCoverage["fixture"]).toMatchObject({
      outcome: "failed",
      retentionNotice: true,
    });
  });

  test("Given an alert 10 days old, Then there is no notice", async () => {
    const { turn0, metrics } = await investigate({
      source: new ScriptedCoverageSource(() => ({ tables: {} })),
      settings: ON,
      profile: PROFILE,
      alert: alertAt(10 * DAY),
    });
    expect(turn0).not.toContain("retention");
    expect(metrics?.schemaCoverage["fixture"]?.retentionNotice).toBeUndefined();
  });
});

describe("PRD-13 §7 — coverage in the trace", () => {
  test("an applied call is traced with its counters, duration and cache use per fact", async () => {
    const { coverageEvents } = await investigate({
      source: new ScriptedCoverageSource(() => ({
        ...B_EMPTY,
        cache: { inventory: "hit", emptyCheck: "miss" },
      })),
      settings: ON,
    });
    expect(coverageEvents).toHaveLength(1);
    expect(coverageEvents[0]).toMatchObject({
      type: "schema_coverage",
      source: "fixture",
      outcome: "applied",
      available: 2,
      empty: 1,
      cache: { inventory: "hit", emptyCheck: "miss" },
    });
    expect(typeof coverageEvents[0]?.durationMs).toBe("number");
  });

  test("a failed call is traced with why; with the flag off nothing is traced", async () => {
    const failed = await investigate({
      source: new ScriptedCoverageSource(() => "fail"),
      settings: ON,
    });
    expect(failed.coverageEvents[0]).toMatchObject({
      outcome: "failed",
      error: "coverage unavailable",
    });
    expect(typeof failed.coverageEvents[0]?.durationMs).toBe("number");

    const off = await investigate({
      source: new ScriptedCoverageSource(() => NONE),
      settings: { enabled: false },
    });
    expect(off.coverageEvents).toEqual([]);
  });

  test("the tracer writes the record to the transcript and narrates one line", () => {
    const dir = mkdtempSync(join(tmpdir(), "coverage-trace-"));
    try {
      const lines: string[] = [];
      const tracer = createTracer({
        runId: "run",
        alertId: "alert",
        dir,
        console: true,
        log: (line) => lines.push(line),
      });
      tracer.onEvent({
        type: "schema_coverage",
        source: "sentinel",
        outcome: "applied",
        agePrune: "applied",
        available: 20,
        empty: 839,
        inaccessible: 0,
        durationMs: 2140,
        cache: { inventory: "miss", emptyCheck: "hit" },
      });
      const [record] = readFileSync(tracer.path, "utf8").trim().split("\n");
      expect(JSON.parse(record ?? "{}")).toMatchObject({
        type: "schema_coverage",
        source: "sentinel",
        durationMs: 2140,
        cache: { inventory: "miss", emptyCheck: "hit" },
      });
      expect(lines).toEqual([
        "  ├─ coverage sentinel: applied (age prune applied, 2140 ms, inventory miss, empty check hit)",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
