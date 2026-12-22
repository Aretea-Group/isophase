import { describe, expect, test } from "bun:test";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import type { SecurityDataSource } from "@soc/sentinel-client";

import { InvestigationHarness, type InvestigationMetrics } from "../src/harness.ts";
import { SUBMISSION_DEADLINE_REMINDER, SUBMISSION_FOLLOW_UP } from "../src/instructions.ts";
import { createDefenderSourceBundle, createSentinelSourceBundle } from "../src/source-profile.ts";
import { createInvestigationTools } from "../src/tools/index.ts";
import {
  createFixtureSourceBundle,
  TEST_QUERY_GUIDANCE,
  TEST_SKILL,
  testSourceBundle,
  testSourceSet,
} from "./fixtures/source.ts";

/** Every `skill:` section change any system message in the transcript carries, in order. */
function skillSectionsSent(context: Context | undefined): string[] {
  return (context?.messages ?? []).flatMap((message) =>
    message.role === "system"
      ? Object.keys(message.sections ?? {}).filter((name) => name.startsWith("skill:"))
      : [],
  );
}

const SUMMARY = {
  tpPercent: 90,
  tpReason: "Observed malicious activity.",
  fpPercent: 10,
  fpReason: "Limited benign uncertainty remains.",
  whatHappened: "The account performed malicious activity after the alert.",
  impact: "confirmed-compromise" as const,
  keyEvidence: ["A decisive telemetry finding."],
  researchDone: ["Checked the relevant telemetry."],
};

const ALERT = {
  id: "alert-1",
  title: "Test alert",
  description: "Test description.",
  tactics: [],
  techniques: [],
  entities: [],
  native: null,
};

function createHarness(
  model: Model<Api>,
  streamFn: ReturnType<typeof fauxProvider>["provider"]["streamSimple"],
  timeoutMs?: number,
): InvestigationHarness {
  const source = {
    getSchema: async () => ({
      tables: [
        {
          name: "SecurityEvent",
          columns: [{ name: "TimeGenerated", type: "datetime" }],
        },
      ],
    }),
  } as unknown as SecurityDataSource;

  return new InvestigationHarness({
    securitySources: testSourceSet(source),
    webSearch: { search: async () => [] },
    webFetch: {
      fetchPage: async () => ({ url: "https://example.test", title: "", content: "" }),
    },
    model,
    streamFn,
    instructions: "Test instructions.",
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

describe("InvestigationHarness completion", () => {
  test("PRD-13 AC1 — loads the source's skill as a named section once, after the first activating tool use", async () => {
    const faux = fauxProvider();
    const contexts: Context[] = [];
    faux.setResponses([
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("get_security_schema", { tables: ["SecurityEvent"] }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("get_security_schema", { tables: ["SecurityEvent"] }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    const harness = createHarness(
      faux.getModel() as unknown as Model<Api>,
      faux.provider.streamSimple,
    );

    await harness.investigate(ALERT);

    expect(contexts.map((context) => getCurrentSystemPrompt(context.messages))).toEqual([
      "Test instructions.",
      `Test instructions.\n\n${TEST_SKILL.section}`,
      `Test instructions.\n\n${TEST_SKILL.section}`,
    ]);
    expect(getCurrentSystemPrompt(contexts[0]?.messages ?? [])).not.toContain(TEST_QUERY_GUIDANCE);
    // Sent once, as a named section — never repeated on a later turn, never appended `content`.
    expect(skillSectionsSent(contexts[2])).toEqual(["skill:fixtureql-query"]);
    expect(
      contexts[2]?.messages
        .slice(1)
        .filter((message) => message.role === "system" && message.content !== ""),
    ).toEqual([]);
    expect(JSON.stringify(contexts[0]?.messages)).toContain(
      "Investigate the following Fixture SIEM alert.",
    );
    expect(JSON.stringify(contexts[0]?.messages)).toContain(
      "These are the FixtureQL tables available for this investigation.",
    );
  });

  test("does not add query guidance to a web-only investigation", async () => {
    const faux = fauxProvider();
    let secondContext: Context | undefined;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("web_search", { query: "indicator" }), {
        stopReason: "toolUse",
      }),
      (context) => {
        secondContext = context;
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    const harness = createHarness(
      faux.getModel() as unknown as Model<Api>,
      faux.provider.streamSimple,
    );

    await harness.investigate(ALERT);

    expect(getCurrentSystemPrompt(secondContext?.messages ?? [])).toBe("Test instructions.");
    expect(skillSectionsSent(secondContext)).toEqual([]);
  });

  test("gives a prose-only completion one corrective turn to submit structurally", async () => {
    const faux = fauxProvider();
    let secondContext: Context | undefined;
    faux.setResponses([
      fauxAssistantMessage("I have completed the investigation."),
      (context) => {
        secondContext = context;
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    const harness = createHarness(
      faux.getModel() as unknown as Model<Api>,
      faux.provider.streamSimple,
    );
    let metrics: InvestigationMetrics | undefined;

    const result = await harness.investigate(ALERT, {
      onMetrics: (value) => (metrics = value),
    });

    expect(result).toEqual(SUMMARY);
    expect(secondContext?.messages.at(-1)).toMatchObject({
      role: "user",
      content: SUBMISSION_FOLLOW_UP,
    });
    expect(metrics?.turns).toBe(2);
    expect(metrics?.toolCalls["submit_investigation"]).toBe(1);
  });

  test("steers an active investigation toward submission before its hard timeout", async () => {
    const faux = fauxProvider();
    let secondContext: Context | undefined;
    faux.setResponses([
      async () => {
        await Bun.sleep(400);
        return fauxAssistantMessage(fauxToolCall("web_search", { query: "indicator" }), {
          stopReason: "toolUse",
        });
      },
      (context) => {
        secondContext = context;
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    const harness = createHarness(
      faux.getModel() as unknown as Model<Api>,
      faux.provider.streamSimple,
      500,
    );

    const result = await harness.investigate(ALERT);

    expect(result).toEqual(SUMMARY);
    expect(secondContext?.messages.at(-1)).toMatchObject({
      role: "user",
      content: SUBMISSION_DEADLINE_REMINDER,
    });
  });
});

describe("FixtureQL source contract", () => {
  test("investigates a native fixture alert through schema, query, guidance, and submission", async () => {
    const fixture = createFixtureSourceBundle();
    const faux = fauxProvider();
    const contexts: Context[] = [];
    const query =
      'MATCH IdentitySessions WHERE principal = "casey.admin" RETURN observed_at, principal, device_trust, action';
    faux.setResponses([
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("get_security_schema", { tables: ["IdentitySessions"] }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("query_security_data", { query, purpose: "check the alert" }),
          {
            stopReason: "toolUse",
          },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    let metrics: InvestigationMetrics | undefined;
    const harness = new InvestigationHarness({
      securitySources: testSourceSet(fixture.source),
      webSearch: { search: async () => [] },
      webFetch: {
        fetchPage: async () => ({ url: "https://example.test", title: "", content: "" }),
      },
      model: faux.getModel() as unknown as Model<Api>,
      streamFn: faux.provider.streamSimple,
      instructions: "Test instructions.",
    });

    const result = await harness.investigate(fixture.source.alert, {
      onMetrics: (value) => (metrics = value),
    });

    expect(result).toEqual(SUMMARY);
    expect(fixture.source.alert.native).toEqual(fixture.source.nativeAlert);
    expect(fixture.source.alert).toMatchObject({
      id: "fixture-alert-1",
      severity: "urgent",
      compromisedEntity: "casey.admin",
    });
    expect(fixture.source.queries).toEqual([query]);
    expect(contexts.map((context) => getCurrentSystemPrompt(context.messages))).toEqual([
      "Test instructions.",
      `Test instructions.\n\n${TEST_SKILL.section}`,
      `Test instructions.\n\n${TEST_SKILL.section}`,
    ]);
    const initialMessages = JSON.stringify(contexts[0]?.messages);
    expect(initialMessages).toContain("signalKey");
    expect(initialMessages).toContain("fixture-alert-1");
    expect(initialMessages).toContain("IdentitySessions");
    expect(JSON.stringify(contexts[1]?.messages)).toContain("IdentitySessions(observed_at:instant");
    expect(JSON.stringify(contexts[2]?.messages)).toContain("console_login");
    expect(metrics?.toolCalls).toMatchObject({
      get_security_schema: 1,
      query_security_data: 1,
      submit_investigation: 1,
    });
  });
});

function kqlClient(table: string, columns: string[], fail?: string): SecurityDataSource {
  return {
    getSchema: async () => ({
      tables: [{ name: table, columns: columns.map((name) => ({ name, type: "string" })) }],
    }),
    query: async () => {
      if (fail !== undefined) throw new Error(fail);
      return {
        tables: [{ name: "PrimaryResult", columns: [], rows: [] }],
        truncation: { truncated: false, returnedRows: 0, maxRows: 500 },
      };
    },
  } as unknown as SecurityDataSource;
}

describe("PRD-13 — two KQL sources sharing a skill", () => {
  const sentinelProfile = createSentinelSourceBundle({
    connector: "mock",
    baseUrl: "http://localhost:8787",
  }).profile;
  const defenderProfile = createDefenderSourceBundle({
    id: "defender",
    connector: "graph",
    tenantId: "tenant",
    clientId: "client",
    clientSecret: "secret",
  }).profile;

  function harness(
    faux: ReturnType<typeof fauxProvider>,
    defenderError?: string,
  ): InvestigationHarness {
    const sentinel = { client: kqlClient("SecurityEvent", ["Account"]), profile: sentinelProfile };
    const defender = {
      client: kqlClient("DeviceEvents", ["DeviceName", "Timestamp"], defenderError),
      profile: defenderProfile,
    };
    return new InvestigationHarness({
      securitySources: {
        sources: new Map([
          ["sentinel", sentinel],
          ["defender", defender],
        ]),
        primary: sentinel,
      },
      webSearch: { search: async () => [] },
      webFetch: {
        fetchPage: async () => ({ url: "https://example.test", title: "", content: "" }),
      },
      model: faux.getModel() as unknown as Model<Api>,
      streamFn: faux.provider.streamSimple,
      instructions: "Test instructions.",
    });
  }

  test("AC1 — the shared skill is sent once, each source skill once, as named sections", async () => {
    const faux = fauxProvider();
    const contexts: Context[] = [];
    faux.setResponses([
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("get_security_schema", { tables: ["SecurityEvent"] }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("get_security_schema", { tables: ["DeviceEvents"], source: "defender" }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);

    await harness(faux).investigate(ALERT);

    expect(skillSectionsSent(contexts[1])).toEqual([
      "skill:kql-investigation",
      "skill:sentinel-query",
    ]);
    expect(skillSectionsSent(contexts[2])).toEqual([
      "skill:kql-investigation",
      "skill:sentinel-query",
      "skill:defender-query",
    ]);
    const prompt = getCurrentSystemPrompt(contexts[2]?.messages ?? []);
    expect(prompt.split('<skill name="kql-investigation">')).toHaveLength(2);
    expect(prompt).toContain('<skill name="defender-query">');
  });

  test("AC21 — a table name passed as `source` is rejected by Pi, and the next turn can correct it", async () => {
    const faux = fauxProvider();
    const contexts: Context[] = [];
    faux.setResponses([
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("query_security_data", {
            query: "DeviceEvents | take 1",
            purpose: "check the alert",
            source: "DeviceEvents",
          }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(
          fauxToolCall("query_security_data", {
            query: "DeviceEvents | take 1",
            purpose: "check the alert",
            source: "defender",
          }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    let metrics: InvestigationMetrics | undefined;

    await harness(faux).investigate(ALERT, { onMetrics: (value) => (metrics = value) });

    const rejection = contexts[1]?.messages.findLast((message) => message.role === "toolResult");
    expect(rejection).toMatchObject({ isError: true });
    expect(JSON.stringify(rejection)).toContain(
      'Validation failed for tool \\"query_security_data\\":\\n  - source: must be equal to one of the allowed values',
    );
    const declared = JSON.stringify(contexts[0]?.messages[0]);
    expect(declared).toContain('Active security source id: \\"sentinel\\", \\"defender\\".');
    expect(declared).toContain('"enum":["sentinel","defender"]');
    expect(metrics?.queryOutcomes).toMatchObject({ tool_argument: 1, zero_rows: 1 });
  });

  test("D20 — a made-up column comes back with the real columns, and D18 counts it", async () => {
    const faux = fauxProvider();
    const contexts: Context[] = [];
    const engine =
      "'project' operator: Failed to resolve scalar expression named 'DeviceNme'. Fix semantic errors in your query.";
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall("query_security_data", {
          query: "DeviceEvents | project DeviceNme",
          purpose: "check the alert",
          source: "defender",
        }),
        { stopReason: "toolUse" },
      ),
      (context) => {
        contexts.push(context);
        return fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
          stopReason: "toolUse",
        });
      },
    ]);
    let metrics: InvestigationMetrics | undefined;

    await harness(faux, engine).investigate(ALERT, { onMetrics: (value) => (metrics = value) });

    const result = contexts[0]?.messages.findLast((message) => message.role === "toolResult");
    expect(JSON.stringify(result)).toContain(
      JSON.stringify(`${engine}\n\nColumns of DeviceEvents: DeviceName, Timestamp`).slice(1, -1),
    );
    expect(metrics?.queryOutcomes).toMatchObject({ unknown_column: 1, ok: 0 });
  });
});

describe("PRD-13 AC21 — one active source", () => {
  // §12 A4 replaced "the enum holds that id alone": with one source, `source` is not offered.
  test("Given one active source, Then neither tool offers a `source` argument", () => {
    const [schemaTool, queryTool] = createInvestigationTools({
      security: {
        primaryId: "sentinel",
        sources: new Map([
          ["sentinel", { ...testSourceBundle({} as SecurityDataSource), tables: new Map() }],
        ]),
      },
      webSearch: { search: async () => [] },
      webFetch: { fetchPage: async () => ({ url: "https://x.test", title: "", content: "" }) },
      onSubmit: () => undefined,
    });

    for (const tool of [schemaTool, queryTool]) {
      if (tool === undefined) throw new Error("both security tools are built");
      const { properties } = tool.parameters as { properties: object };
      expect(Object.keys(properties)).not.toContain("source");
      expect(tool.parameters).toMatchObject({ additionalProperties: false });
    }
  });
});
