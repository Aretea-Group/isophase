import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";

import type { InvestigationRun } from "../apps/investigator/src/contracts/run.ts";
import { COVERAGE_BUDGET_MS } from "../apps/investigator/src/coverage.ts";
import { executeRun, type InvestigatorConfig } from "../apps/investigator/src/execute-run.ts";
import { createSentinelSourceBundle } from "../apps/investigator/src/source-profile.ts";
import { createApp } from "../apps/mock-sentinel/src/app.ts";
import { ConfigSchema } from "../apps/mock-sentinel/src/config.ts";
import { KustoClient } from "../apps/mock-sentinel/src/kusto/client.ts";
import { bootstrap } from "../apps/mock-sentinel/src/telemetry/bootstrap.ts";
import { apiError } from "../packages/contracts/src/index.ts";
import { SentinelApiClient } from "../packages/sentinel-client/src/index.ts";

/**
 * PRD-13 AC8, AC9 and AC16 — the real Mock Sentinel app over the Kusto Emulator, served behind a
 * thin front that counts requests and, per test, fails or delays `/coverage`. Everything else is the
 * real route. The model is scripted; what is under test is the harness and the connector cache.
 *
 *   bun run infra:up
 */
setDefaultTimeout(180_000);

const endpoint = Bun.env["KUSTO_ENDPOINT"] ?? "http://localhost:8080";
const database = "SentinelLabCoverageRun";
const kusto = new KustoClient({ endpoint, timeoutMs: 60_000 });
const reachable = await kusto.isReachable();
if (!reachable) {
  console.warn(`[integration] skipping coverage runs: no Kusto Emulator at ${endpoint}.`);
}

type Mode = { kind: "pass" } | { kind: "fail" } | { kind: "delay"; ms: number };

function front() {
  const app = createApp({
    config: ConfigSchema.parse({ KUSTO_DATABASE: database, QUERY_MAX_ROWS: "500" }),
    kusto,
  });
  const state = {
    mode: { kind: "pass" } as Mode,
    paths: [] as string[],
    delivered: [] as Promise<void>[],
  };
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      state.paths.push(url.pathname);
      if (url.pathname === "/coverage" && state.mode.kind === "fail") {
        return Response.json(apiError("upstream_unavailable", "forced by the test"), {
          status: 503,
        });
      }
      if (url.pathname === "/coverage" && state.mode.kind === "delay") {
        const { ms } = state.mode;
        const delivered = Promise.withResolvers<void>();
        state.delivered.push(delivered.promise);
        await Bun.sleep(ms);
        const response = await app.fetch(request);
        setTimeout(delivered.resolve, 50);
        return response;
      }
      return app.fetch(request);
    },
  });
  return {
    state,
    server,
    client: new SentinelApiClient({ baseUrl: server.url.origin, timeoutMs: 60_000 }),
  };
}

const CONFIG: InvestigatorConfig = {
  provider: "openai",
  modelId: "scripted",
  maxTurns: 10,
  timeoutMs: 120_000,
  resultMaxChars: 40_000,
  webSearchConfigured: false,
  runsDir: "unused",
  trace: false,
  traceDir: "unused",
  traceStream: false,
  schemaCoverage: { enabled: true },
};

async function investigate(
  securitySources: Parameters<typeof executeRun>[1]["securitySources"],
  alertId: string,
): Promise<{ run: InvestigationRun; turn0: string }> {
  const faux = fauxProvider();
  let turn0 = "";
  faux.setResponses([
    (context: Context) => {
      const first = context.messages.find((message) => message.role === "user");
      turn0 =
        typeof first?.content === "string"
          ? first.content
          : (first?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
      return fauxAssistantMessage(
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
      );
    },
  ]);
  const run = await executeRun(
    CONFIG,
    {
      securitySources,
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
    { runId: crypto.randomUUID(), alertId },
  );
  return { run, turn0 };
}

function sourcesFor(client: SentinelApiClient) {
  const bundle = {
    client,
    profile: createSentinelSourceBundle({ connector: "mock", baseUrl: "http://lab.test" }).profile,
  };
  return { sources: new Map([["sentinel", bundle]]), primary: bundle };
}

describe.skipIf(!reachable)("PRD-13 — coverage through a real Mock Sentinel", () => {
  let alertIds: string[] = [];
  let emptyTable = "";

  beforeAll(async () => {
    await bootstrap({ client: kusto, database, reset: true });
    emptyTable = "CoverageRunEmpty_CL";
    await kusto.mgmt(
      `.create table ${emptyTable} (TimeGenerated: datetime, Value: string)`,
      database,
    );
    const { client, server } = front();
    alertIds = (await client.listAlerts(2)).map((alert) => alert.id);
    await server.stop();
  }, 300_000);

  test("AC8 — Given /coverage answering 503, When an investigation starts with the flag on, Then it lists every table, completes and records `failed`", async () => {
    const { state, server, client } = front();
    try {
      state.mode = { kind: "fail" };
      const { run, turn0 } = await investigate(sourcesFor(client), alertIds[0] ?? "");

      expect(run.results[0]?.status).toBe("completed");
      expect(run.results[0]?.schemaCoverage?.["sentinel"]?.outcome).toBe("failed");
      expect(turn0).toContain(emptyTable);
      expect(turn0).not.toContain("<table_coverage");
    } finally {
      await server.stop(true);
    }
  });

  test("applied: the empty table leaves turn 0 and is counted", async () => {
    const { server, client } = front();
    try {
      const { run, turn0 } = await investigate(sourcesFor(client), alertIds[0] ?? "");
      expect(run.results[0]?.schemaCoverage?.["sentinel"]).toMatchObject({
        outcome: "applied",
        empty: 1,
        inaccessible: 0,
      });
      expect(turn0).not.toContain(emptyTable);
      expect(turn0).toContain(
        "1 further tables hold no rows; get_security_schema still describes them.",
      );
    } finally {
      await server.stop(true);
    }
  });

  test("AC9 — Given a loop investigating two alerts within an hour, When the second starts, Then no coverage or schema request reaches Mock Sentinel", async () => {
    const { state, server, client } = front();
    try {
      // One set of source bundles for the process lifetime, as `--watch` keeps them.
      const sources = sourcesFor(client);
      await investigate(sources, alertIds[0] ?? "");
      const before = state.paths.length;
      await investigate(sources, alertIds[1] ?? "");
      const second = state.paths.slice(before);

      expect(second.filter((path) => path === "/coverage" || path === "/schema")).toEqual([]);
    } finally {
      await server.stop(true);
    }
  });

  test(`AC16 — Given /coverage delayed past the ${COVERAGE_BUDGET_MS / 1000}-second budget, When two investigations start in sequence, Then the first fails over, the second applies, and Mock Sentinel saw one coverage call`, async () => {
    const { state, server, client } = front();
    try {
      state.mode = { kind: "delay", ms: COVERAGE_BUDGET_MS + 3_000 };
      const sources = sourcesFor(client);

      const first = await investigate(sources, alertIds[0] ?? "");
      expect(first.run.results[0]?.schemaCoverage?.["sentinel"]?.outcome).toBe("failed");

      // The call the first investigation stopped waiting for runs on and fills the cache.
      await Promise.all(state.delivered);
      const second = await investigate(sources, alertIds[1] ?? "");
      expect(second.run.results[0]?.schemaCoverage?.["sentinel"]?.outcome).toBe("applied");
      expect(state.paths.filter((path) => path === "/coverage")).toHaveLength(1);
    } finally {
      await server.stop(true);
    }
  });
});
