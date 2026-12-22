import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import { classifyQueryOutcome, isFailure } from "@soc/contracts";

import { InvestigationHarness } from "../src/harness.ts";
import { computePromptHash, computeSubmissionHash } from "../src/provenance.ts";
import { createSentinelSourceBundle } from "../src/source-profile.ts";
import { createTracer } from "../src/trace.ts";
import { EvaluatingFixtureSource, TEST_SOURCE_PROFILE, testSourceSet } from "./fixtures/source.ts";

/**
 * PRD-15 AC6 — the harness records each query call's outcome class as a model-invisible trace
 * event (D4), and the event moves no hash.
 *
 * Proven at Phase 1 against the values computed at ab2cece, the commit before the event existed:
 * `51aeaf96c5a5` (fixture), `f763a152bd38` (Sentinel) and `ea3bd1aa7e31` (submission). Phase 2
 * then moved all three by design (D7, D8, D9, D11), and §12 A6 again (entities carry a role, from
 * `ee19b30cc9d8` / `1b613d9e32fa` / `0aacb1480a74`), so the pins below are A6's.
 * The event goes to the trace sink only; if it leaked into a prompt or a tool schema, these would
 * move without a prompt edit.
 */
const BASELINE = {
  fixturePromptHash: "742b703a43ee",
  sentinelPromptHash: "d8988c29887c",
  submissionHash: "adc1b8e6078a",
};

const SUMMARY = {
  tpPercent: 20,
  benignBasis: "authorised-activity" as const,
  tpReason: "The console sessions came from an unmanaged device.",
  fpPercent: 80,
  fpReason: "The sessions match the account's routine administration.",
  whatHappened: "casey.admin opened console sessions from an unmanaged device.",
  impact: "none" as const,
  keyEvidence: ["IdentitySessions: two casey.admin console events."],
  researchDone: ["Counted and listed casey.admin's sessions."],
};

const EMPTY_COUNT = 'MATCH IdentitySessions WHERE principal = "nobody" RETURN principal | count';
const ROWS = 'MATCH IdentitySessions WHERE principal = "casey.admin" RETURN observed_at, action';
const REJECTED = 'MATCH IdentitySessions WHERE principal = "casey.admin" RETURN device_trsut';
const REJECTION =
  "FixtureQL FQ1002: unknown column 'device_trsut'; available columns: observed_at, principal, device_trust, action.";

let traceDir: string | undefined;
afterEach(() => {
  if (traceDir !== undefined) rmSync(traceDir, { recursive: true, force: true });
  traceDir = undefined;
});

describe("PRD-15 AC6 — query_step trace events", () => {
  test("Given a faux-model investigation over FixtureQL, When the model makes an empty count(), a query that returns rows, a query the engine rejects and a call that fails argument validation, Then the trace carries one query_step per call with outcomes zero_rows, ok, the engine error's class and tool_argument, and promptHash is unchanged", async () => {
    const source = new EvaluatingFixtureSource();
    const faux = fauxProvider();
    const calls = [
      fauxToolCall("query_security_data", { query: EMPTY_COUNT, purpose: "check the sessions" }),
      fauxToolCall("query_security_data", { query: ROWS, purpose: "check the sessions" }),
      fauxToolCall("query_security_data", { query: REJECTED, purpose: "check the sessions" }),
      // No `query` at all: Pi rejects it against the TypeBox schema before the tool runs.
      fauxToolCall("query_security_data", { kql: ROWS }),
    ];
    faux.setResponses([
      ...calls.map((call) => fauxAssistantMessage(call, { stopReason: "toolUse" })),
      fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
        stopReason: "toolUse",
      }),
    ]);
    traceDir = mkdtempSync(join(tmpdir(), "query-step-"));
    const tracer = createTracer({
      runId: "run-ac6",
      alertId: source.alert.id,
      dir: traceDir,
      console: false,
    });
    const harness = new InvestigationHarness({
      securitySources: testSourceSet(source),
      webSearch: { search: async () => [] },
      webFetch: {
        fetchPage: async () => ({ url: "https://example.test", title: "", content: "" }),
      },
      model: faux.getModel() as unknown as Model<Api>,
      streamFn: faux.provider.streamSimple,
      instructions: "Test instructions.",
    });

    await harness.investigate(source.alert, { onEvent: tracer.onEvent });

    // The engine ran three of the four; the fourth never reached it.
    expect(source.queries).toEqual([EMPTY_COUNT, ROWS, REJECTED]);

    const events = readFileSync(tracer.path, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const steps = events.filter((event) => event["type"] === "query_step");
    const ends = events.filter(
      (event) =>
        event["type"] === "tool_execution_end" && event["toolName"] === "query_security_data",
    );

    const engineClass = classifyQueryOutcome({ query: REJECTED, isError: true, text: REJECTION });
    expect(isFailure(engineClass)).toBe(true);
    expect(steps.map((step) => step["outcome"])).toEqual([
      "zero_rows",
      "ok",
      engineClass,
      "tool_argument",
    ]);
    // One per call, keyed to the call it classifies, and nothing beyond the three fields.
    expect(steps.map((step) => step["toolCallId"])).toEqual(calls.map((call) => call.id));
    expect(ends.map((end) => end["toolCallId"])).toEqual(calls.map((call) => call.id));
    // Nothing beyond the class, and from Phase 2 the citation id a successful call was given.
    expect(steps.map((step) => step["citationId"])).toEqual(["q1", "q2", undefined, undefined]);
    for (const step of steps) {
      expect(
        Object.keys(step)
          .filter((key) => key !== "citationId")
          .toSorted(),
      ).toEqual(["at", "outcome", "toolCallId", "type"]);
    }
    // The rejection reached the model as the engine wrote it.
    expect(JSON.stringify(ends[2])).toContain(REJECTION);

    // Model-invisible: no hash moves.
    expect(computePromptHash(TEST_SOURCE_PROFILE)).toBe(BASELINE.fixturePromptHash);
    expect(
      computePromptHash(
        createSentinelSourceBundle({ connector: "mock", baseUrl: "http://localhost:8787" }).profile,
      ),
    ).toBe(BASELINE.sentinelPromptHash);
    expect(computeSubmissionHash()).toBe(BASELINE.submissionHash);
  });
});
