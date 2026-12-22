import { describe, expect, test } from "bun:test";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";

import type { InvestigationRun } from "../apps/investigator/src/contracts/run.ts";
import { executeRun, type InvestigatorConfig } from "../apps/investigator/src/execute-run.ts";
import { InvestigationHarness } from "../apps/investigator/src/harness.ts";
import { computePromptHash } from "../apps/investigator/src/provenance.ts";
import {
  createDefenderSourceBundle,
  createSentinelSourceBundle,
  type SecuritySourceBundle,
} from "../apps/investigator/src/source-profile.ts";
import golden from "../apps/investigator/test/fixtures/pre-prd13-golden.json" with { type: "json" };
import { loadScenarios } from "../apps/mock-sentinel/src/scenarios/scenarios.ts";
import type { SecurityDataSource } from "../packages/sentinel-client/src/index.ts";
import { conditionOf, fieldDiff } from "./evaluate/condition.ts";
import { buildReport } from "./evaluate/report.ts";

/**
 * PRD-13 AC10 — with the flag off nothing the agent sees, and nothing the condition key reads,
 * moves; with it on, `evaluate` keeps the conditions apart and leaves failed coverage unscored.
 *
 * The golden was captured from `main` at fbcacac, before PRD-13, by the same inputs fed to
 * `buildInitialContext` and `get_security_schema`; the Phase 1 values were recorded at Phase 1 exit
 * (PRD-13 §6). §12 A4 moved both once more — one active source, so no `source` argument — and
 * the values below are A4's; the check is unchanged: the flag off moves neither.
 */

// PRD-15 Phase 2 moved it from `9b3097c77036` (D7/D9 wording, `purpose`, the citation marker, the D8
// fields, and §12 A4's table-first evidence wording), then §12 A6 from `a5830b7f6451` (entities
// carry a role, not a verdict). The check is unchanged: the coverage flag off still moves nothing.
const PHASE_1_PROMPT_HASH = "8774b5a3bbb9";
// PRD-15 Phase 2 moved it from `ab5747`, with the prompt and submission hashes it folds in; §12 A6
// moved it again, from `229289`, with the prompt hash.
const PHASE_1_FLAG_OFF_CONDITION = "e838d5";

const sentinel = createSentinelSourceBundle({
  connector: "mock",
  baseUrl: "http://localhost:8787",
}).profile;
const defender = createDefenderSourceBundle({
  id: "defender",
  connector: "graph",
  tenantId: "t",
  clientId: "c",
  clientSecret: "s",
}).profile;

const SUMMARY = {
  tpPercent: 1,
  benignBasis: "rule-misfire" as const,
  tpReason: "r",
  fpPercent: 99,
  fpReason: "r",
  whatHappened: "w",
  impact: "none" as const,
  keyEvidence: ["k"],
  researchDone: ["r"],
};

function client(tables: readonly string[], schemaTable?: typeof golden.schemaTable) {
  const alert = {
    id: "a1",
    title: "t",
    description: "",
    tactics: [],
    techniques: [],
    entities: [],
    native: null,
  };
  return {
    listAlerts: async () => [alert],
    getAlert: async () => alert,
    getCorpus: async () => undefined,
    getSchema: async () => ({
      tables: tables.map((name) =>
        schemaTable !== undefined && name === schemaTable.name
          ? schemaTable
          : { name, columns: [] },
      ),
    }),
    query: async () => ({
      tables: [],
      truncation: { truncated: false, returnedRows: 0, maxRows: 500 },
    }),
    // A source that could prune: with the flag off it must never be asked.
    getCoverage: async () => {
      throw new Error("coverage must not be requested with the flag off");
    },
  } as unknown as SecurityDataSource;
}

async function turnZero(
  sources: [string, SecuritySourceBundle][],
  calls: ReturnType<typeof fauxToolCall>[] = [],
): Promise<Context[]> {
  const faux = fauxProvider();
  const contexts: Context[] = [];
  faux.setResponses([
    ...calls.map((call) => (context: Context) => {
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
  const primary = sources[0]?.[1];
  if (primary === undefined) throw new Error("no source");
  await new InvestigationHarness({
    securitySources: { sources: new Map(sources), primary },
    webSearch: { search: async () => [] },
    webFetch: { fetchPage: async () => ({ url: "", title: "", content: "" }) },
    model: faux.getModel() as unknown as Model<Api>,
    streamFn: faux.provider.streamSimple,
    instructions: "Test.",
    schemaCoverage: { enabled: false },
  }).investigate(golden.alert as never);
  return contexts;
}

function userText(context: Context | undefined): string {
  const first = context?.messages.find((message) => message.role === "user");
  if (typeof first?.content === "string") return first.content;
  return (first?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("PRD-13 AC10 — the flag off changes nothing the agent sees", () => {
  test("turn 0 is byte-identical to the pre-PRD golden, one source and two", async () => {
    const single = await turnZero([
      ["sentinel", { client: client(golden.tables), profile: sentinel }],
    ]);
    expect(userText(single[0])).toBe(golden.single);

    const multi = await turnZero([
      ["sentinel", { client: client(golden.tables), profile: sentinel }],
      ["defender", { client: client(["AlertInfo", "DeviceEvents"]), profile: defender }],
    ]);
    expect(userText(multi[0])).toBe(golden.multi);
  });

  test("successful get_security_schema output is byte-identical to the pre-PRD golden", async () => {
    const contexts = await turnZero(
      [["sentinel", { client: client(golden.tables, golden.schemaTable), profile: sentinel }]],
      [fauxToolCall("get_security_schema", { tables: ["SigninLogs"] })],
    );
    const result = contexts.at(-1)?.messages.findLast((message) => message.role === "toolResult");
    expect(result?.content).toEqual([{ type: "text", text: golden.schema }]);
  });

  test("the prompt hash and the flag-off condition key equal Phase 1's", async () => {
    expect(
      computePromptHash({ primaryId: "sentinel", sources: new Map([["sentinel", sentinel]]) }),
    ).toBe(PHASE_1_PROMPT_HASH);

    const faux = fauxProvider();
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
        stopReason: "toolUse",
      }),
    ]);
    const bundle = { client: client(["T"]), profile: sentinel };
    const config: InvestigatorConfig = {
      provider: "openai",
      modelId: "gpt-5.6-luna",
      thinkingLevel: "medium",
      maxTurns: 50,
      timeoutMs: 1_200_000,
      resultMaxChars: 40_000,
      webSearchConfigured: false,
      runsDir: "unused",
      trace: false,
      traceDir: "unused",
      traceStream: false,
      schemaCoverage: { enabled: false },
    };
    const run = await executeRun(
      config,
      {
        securitySources: { sources: new Map([["sentinel", bundle]]), primary: bundle },
        webSearch: { search: async () => [] },
        webFetch: { fetchPage: async () => ({ url: "", title: "", content: "" }) },
        write: async () => "memory",
        publisher: {
          id: "local",
          maxBodyChars: 10_000,
          publishFindings: async () => ({ status: "published", caseRef: "x" }),
        },
        resolveModel: async () => ({
          model: faux.getModel() as unknown as Model<Api>,
          streamFn: faux.provider.streamSimple,
        }),
      },
      { runId: "golden" },
    );
    expect(run.provenance?.promptHash).toBe(PHASE_1_PROMPT_HASH);
    expect(conditionOf(run).id).toBe(PHASE_1_FLAG_OFF_CONDITION);
  });
});

describe("PRD-13 AC10 — evaluate keeps the flag's conditions apart", async () => {
  const scenarios = await loadScenarios();
  const scenario = scenarios.find((candidate) => candidate.verdict === "true-positive");
  if (scenario === undefined) throw new Error("The corpus needs a true positive.");

  function run(
    runId: string,
    coverage: { on: boolean; pruneAfter?: string },
    outcomes: ("applied" | "failed")[],
  ): InvestigationRun {
    const at = "2026-12-15T10:00:00.000Z";
    return {
      runId,
      startedAt: at,
      completedAt: at,
      config: {
        resultMaxChars: 40_000,
        webSearchConfigured: false,
        schemaCoverage: coverage.on,
        ...(coverage.pruneAfter === undefined ? {} : { schemaPruneAfter: coverage.pruneAfter }),
      },
      model: { provider: "openai", id: "m" },
      limits: { maxTurns: 50, timeoutMs: 600_000 },
      results: outcomes.map((outcome, index) => ({
        alertId: scenario?.startingAlertId ?? "",
        alertTitle: "t",
        status: "completed" as const,
        startedAt: at,
        completedAt: at,
        durationMs: 1_000 + index,
        summary: { ...SUMMARY, tpPercent: outcome === "failed" ? 0 : 90 },
        schemaCoverage: {
          sentinel: {
            outcome: coverage.on ? outcome : "off",
            available: 3,
            empty: 0,
            inaccessible: 0,
          },
        },
      })),
    };
  }

  test("flag-on and flag-off runs fall in different conditions, and --compare names the axis", () => {
    const off = conditionOf(run("off", { on: false }, ["applied"]));
    const on = conditionOf(run("on", { on: true }, ["applied"]));
    const onAged = conditionOf(run("aged", { on: true, pruneAfter: "P90D" }, ["applied"]));

    expect(new Set([off.id, on.id, onAged.id]).size).toBe(3);
    expect(fieldDiff(off, on)).toEqual([{ field: "schemaCoverage", a: "off", b: "on" }]);
    expect(fieldDiff(on, onAged)).toEqual([{ field: "schemaCoverage", a: "on", b: "on/P90D" }]);
  });

  test("a flag-on draw whose coverage failed is counted but left out of its cell's scores", () => {
    const report = buildReport({
      runs: [run("on", { on: true }, ["applied", "failed"])],
      scenarios,
      baseRate: 0.5,
    });
    const [condition] = report.conditions;
    expect(condition?.coverageFailedDraws).toBe(1);
    expect(condition?.draws).toBe(1);
    expect(condition?.cells[0]?.probabilities).toEqual([90]);
    expect(condition?.cells[0]?.coverageFailed).toBe(1);
  });
});
