import { describe, expect, test } from "bun:test";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import { CITATION_MARKER, classifyQueryOutcome, withoutCitationPrefix } from "@soc/contracts";

import { InvestigationHarness, type InvestigationMetrics } from "../src/harness.ts";
import { DEFAULT_INSTRUCTIONS } from "../src/instructions.ts";
import { promptSurface } from "../src/provenance.ts";
import { EvaluatingFixtureSource, TEST_SOURCE_PROFILE, testSourceSet } from "./fixtures/source.ts";

/**
 * PRD-15 Phase 2 — citation ids, `purpose`, the new submit fields (D8, D11).
 *
 * Through the real harness, the real tools and FixtureQL rows evaluated in memory; only the model
 * is faux, as each test's tag says.
 */

const ROWS = 'MATCH IdentitySessions WHERE principal = "casey.admin" RETURN observed_at, action';
const COUNT = 'MATCH IdentitySessions WHERE principal = "casey.admin" RETURN principal | count';
const REJECTED = 'MATCH IdentitySessions WHERE principal = "casey.admin" RETURN device_trsut';
const PURPOSE = "casey.admin's console sessions";

const SUMMARY = {
  tpPercent: 20,
  tpReason: "The sessions came from an unmanaged device [q1].",
  fpPercent: 80,
  fpReason: "The sessions match routine administration [q1] [w1].",
  whatHappened: "casey.admin opened two console sessions.",
  impact: "none" as const,
  keyEvidence: ["IdentitySessions: two casey.admin console events [q1]."],
  researchDone: ["Listed casey.admin's sessions [q1] and counted them [q2]."],
  benignBasis: "authorised-activity" as const,
};

type Response = Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0][number];

function harness(faux: ReturnType<typeof fauxProvider>, source: EvaluatingFixtureSource) {
  return new InvestigationHarness({
    securitySources: testSourceSet(source),
    webSearch: {
      search: async () => [
        { title: "Casey", url: "https://example.test/casey", snippet: "A page about casey." },
      ],
    },
    webFetch: {
      fetchPage: async () => ({ url: "https://example.test/casey", title: "Casey", content: "x" }),
    },
    model: faux.getModel() as unknown as Model<Api>,
    streamFn: faux.provider.streamSimple,
    instructions: "Test instructions.",
  });
}

/** A faux tool call. Round-tripped through JSON, so a key set to `undefined` is absent. */
const call = (name: string, args: object): Response =>
  fauxAssistantMessage(fauxToolCall(name, JSON.parse(JSON.stringify(args)) as never), {
    stopReason: "toolUse",
  });

/** Every tool result the model received, in order, as text. */
function toolResults(context: Context | undefined): { text: string; isError: boolean }[] {
  return (context?.messages ?? [])
    .filter((message) => message.role === "toolResult")
    .map((message) => ({
      text: (message.content as { type: string; text?: string }[])
        .map((part) => part.text ?? "")
        .join(""),
      isError: message.isError === true,
    }));
}

async function investigate(responses: Response[]): Promise<{
  contexts: Context[];
  metrics: InvestigationMetrics | undefined;
  submitted: boolean;
}> {
  const faux = fauxProvider();
  const contexts: Context[] = [];
  faux.setResponses(
    responses.map((response) => (context: Context) => {
      contexts.push(context);
      return typeof response === "function"
        ? (response as (context: Context) => ReturnType<typeof fauxAssistantMessage>)(context)
        : response;
    }),
  );
  let metrics: InvestigationMetrics | undefined;
  const source = new EvaluatingFixtureSource();
  try {
    await harness(faux, source).investigate(source.alert, {
      onMetrics: (value) => (metrics = value),
    });
    return { contexts, metrics, submitted: true };
  } catch {
    return { contexts, metrics, submitted: false };
  }
}

describe("PRD-15 AC9 — citation ids lead the results", () => {
  test("Given a faux-model investigation, When it runs two successful queries, one failing query and one web call, Then the results begin [q1], [q2] and [w1], the failure has no id, a second investigation restarts at [q1], and prefixed results classify as unprefixed ones", async () => {
    const first = await investigate([
      call("query_security_data", { query: ROWS, purpose: PURPOSE }),
      call("query_security_data", { query: COUNT, purpose: "how many sessions" }),
      call("query_security_data", { query: REJECTED, purpose: "the device's trust" }),
      call("web_search", { query: "casey" }),
      call("web_fetch", { url: "https://example.test/casey" }),
      call("submit_investigation", SUMMARY),
    ]);
    const results = toolResults(first.contexts.at(-1));
    expect(results.map((result) => result.text.slice(0, 5))).toEqual([
      "[q1] ",
      "[q2] ",
      results[2]!.text.slice(0, 5),
      "[w1] ",
      "[w2] ",
    ]);
    // The failure carries no id: it is the engine's message, as written.
    expect(results[2]!.isError).toBe(true);
    expect(results[2]!.text).not.toMatch(/^\[[qw]\d+\]/);
    expect(results[2]!.text).toContain("FixtureQL FQ1002");

    // Prefixed, unprefixed and a pre-PRD trace's text all classify the same.
    for (const [query, result] of [
      [ROWS, results[0]!.text],
      [COUNT, results[1]!.text],
    ] as const) {
      const bare = withoutCitationPrefix(result);
      expect(bare).not.toBe(result);
      expect(classifyQueryOutcome({ query, isError: false, text: result })).toBe(
        classifyQueryOutcome({ query, isError: false, text: bare }),
      );
    }
    expect(classifyQueryOutcome({ query: COUNT, isError: false, text: results[1]!.text })).toBe(
      "ok",
    );

    // A second investigation numbers from q1 again: the registry is per investigation.
    const second = await investigate([
      call("query_security_data", { query: ROWS, purpose: PURPOSE }),
      call("submit_investigation", SUMMARY),
    ]);
    expect(toolResults(second.contexts.at(-1))[0]!.text.slice(0, 5)).toBe("[q1] ");
  });
});

describe("PRD-15 AC10 — the contract's validation is correctable (F3)", () => {
  const cases: [string, Response, Response][] = [
    [
      "omits purpose",
      call("query_security_data", { query: ROWS }),
      call("query_security_data", { query: ROWS, purpose: PURPOSE }),
    ],
    [
      'submits openQuestion.who: "ceo"',
      call("submit_investigation", {
        ...SUMMARY,
        openQuestion: { ask: "Was it planned?", who: "ceo" },
      }),
      call("submit_investigation", {
        ...SUMMARY,
        openQuestion: { ask: "Was it planned?", who: "admin" },
      }),
    ],
    [
      'submits wouldFlip[0].status: "maybe"',
      call("submit_investigation", {
        ...SUMMARY,
        wouldFlip: [{ expect: "a write by casey.admin", status: "maybe" }],
      }),
      call("submit_investigation", {
        ...SUMMARY,
        wouldFlip: [{ expect: "a write by casey.admin", status: "not-checked" }],
      }),
    ],
    [
      "submits at 20% without benignBasis",
      call("submit_investigation", { ...SUMMARY, benignBasis: undefined }),
      call("submit_investigation", SUMMARY),
    ],
    [
      "submits at 40% without benignBasis",
      call("submit_investigation", {
        ...SUMMARY,
        tpPercent: 40,
        fpPercent: 60,
        benignBasis: undefined,
      }),
      call("submit_investigation", { ...SUMMARY, tpPercent: 40, fpPercent: 60 }),
    ],
  ];
  for (const [name, wrong, right] of cases) {
    test(`Given a faux model that ${name}, When the call is validated, Then the model gets a correctable error and its corrected call succeeds`, async () => {
      const tail = right === undefined ? [] : [right];
      const submits = JSON.stringify(right).includes("submit_investigation");
      const run = await investigate([
        wrong,
        ...tail,
        ...(submits ? [] : [call("submit_investigation", SUMMARY)]),
      ]);
      expect(run.submitted).toBe(true);
      const results = toolResults(run.contexts.at(-1));
      expect(results[0]!.isError).toBe(true);
      // A submission that is accepted ends the run, so its own result is never shown back; the
      // run completing is the proof. A corrected query's result is the one after the error.
      if (!submits) expect(results[1]!.isError).toBe(false);
    });
  }

  for (const tp of [41, 60]) {
    test(`Given a submission at ${tp}% without benignBasis, When it is validated, Then it is accepted`, async () => {
      const run = await investigate([
        call("submit_investigation", {
          ...SUMMARY,
          tpPercent: tp,
          fpPercent: 100 - tp,
          benignBasis: undefined,
        }),
      ]);
      expect(run.submitted).toBe(true);
      expect(toolResults(run.contexts.at(-1))).toEqual([]);
    });
  }
});

describe("PRD-15 AC11 — citations resolve without another turn", () => {
  test("Given a faux model citing [q1], [w1] and [q9], When it submits, Then the run completes at once, citedQueries holds q1 and w1, and q9 and an unknown wouldFlip cite are unresolved", async () => {
    const run = await investigate([
      call("query_security_data", { query: ROWS, purpose: PURPOSE }),
      call("web_search", { query: "casey" }),
      call("submit_investigation", {
        ...SUMMARY,
        fpReason: "Routine administration [q1] [w1], and a further check [q9].",
        researchDone: ["Listed casey.admin's sessions [q1]."],
        wouldFlip: [{ expect: "a write by casey.admin", status: "not-seen", cite: "q7" }],
      }),
    ]);
    expect(run.submitted).toBe(true);
    // Three model turns: query, search, submit. The unknown ids cost no further turn.
    expect(run.contexts).toHaveLength(3);
    expect(run.metrics?.citations).toEqual({
      resolved: 2,
      unresolved: 2,
      unresolvedIds: ["q9", "q7"],
    });
    const q1 = run.metrics?.citedQueries?.find((entry) => entry.id === "q1");
    expect(q1).toEqual({
      id: "q1",
      // FixtureQL is not KQL, so no leading table is read off it: the source id stands in.
      source: "fixture",
      purpose: PURPOSE,
      kql: ROWS,
      outcome: "ok",
    });
    expect(run.metrics?.citedQueries?.find((entry) => entry.id === "w1")).toEqual({
      id: "w1",
      query: "casey",
    });
  });

  test("Given 40 cited calls, When the run is recorded, Then citedQueries holds at most 8+8 entries, no kql exceeds 2,000 characters, and no result appears", async () => {
    const long = `${ROWS}${" ".repeat(2_500)}`;
    const queries = Array.from({ length: 20 }, () =>
      call("query_security_data", { query: long, purpose: PURPOSE }),
    );
    const searches = Array.from({ length: 20 }, () => call("web_search", { query: "casey" }));
    const ids = [
      ...Array.from({ length: 20 }, (_, n) => `[q${n + 1}]`),
      ...Array.from({ length: 20 }, (_, n) => `[w${n + 1}]`),
    ].join(" ");
    const run = await investigate([
      ...queries,
      ...searches,
      call("submit_investigation", { ...SUMMARY, fpReason: `Everything ${ids}`.slice(0, 500) }),
    ]);
    const kept = run.metrics?.citedQueries ?? [];
    expect(kept.filter((entry) => entry.id.startsWith("q")).length).toBeLessThanOrEqual(8);
    expect(kept.filter((entry) => entry.id.startsWith("w")).length).toBeLessThanOrEqual(8);
    expect(kept.length).toBe(16);
    for (const entry of kept) expect((entry.kql ?? "").length).toBeLessThanOrEqual(2_000);
    // What was asked, never what came back.
    expect(JSON.stringify(kept)).not.toContain("console_login");
    expect(JSON.stringify(kept)).not.toContain("A page about casey");
  });

  test("Given the citation marker, When the prompt hash is computed, Then the marker is part of what it covers", () => {
    // The instructions render their example from CITATION_MARKER, and the prompt hash covers the
    // instructions byte for byte: a different marker is a different prompt, so a different hash.
    const example = `${CITATION_MARKER.open}q1${CITATION_MARKER.close}`;
    expect(DEFAULT_INSTRUCTIONS).toContain(example);
    const surface = JSON.stringify(promptSurface(TEST_SOURCE_PROFILE));
    expect(surface).toContain(example);
    // And the submit schema the hash also covers shows the model the same form.
    expect(surface).toContain(`${CITATION_MARKER.open}q3${CITATION_MARKER.close}`);
  });
});
