import { describe, expect, test } from "bun:test";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import type { SecurityAlert } from "@soc/contracts";
import {
  findingsMarker,
  type FindingsPublisher,
  type SecurityDataSource,
} from "@soc/sentinel-client";

import type { InvestigationRun } from "../src/contracts/run.ts";
import { executeRun, type InvestigatorConfig, type InvestigatorDeps } from "../src/execute-run.ts";
import {
  BRIEF_CAPS,
  capText,
  COMMENT_CLOSING,
  findingsComment,
  renderBrief,
  renderFindings,
} from "../src/publish.ts";
import { testSourceSet } from "./fixtures/source.ts";

/**
 * PRD-10 AC3 and AC4 — findings reach a publisher, and a publisher that fails does not take the
 * investigation with it.
 *
 * These drive a real `executeRun` to a completed result through `pi-ai`'s faux provider, because
 * publication only happens on a completed result carrying a summary and a stub that skipped the
 * agent would prove nothing about the wiring that matters.
 */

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

const CONFIG: InvestigatorConfig = {
  provider: "openai",
  modelId: "faux",
  maxTurns: 10,
  timeoutMs: 60_000,
  resultMaxChars: 40_000,
  webSearchConfigured: false,
  runsDir: "runs",
  trace: false,
  traceDir: "runs/traces",
  traceStream: false,
};

function alert(id: string): SecurityAlert {
  return {
    id,
    title: `alert ${id}`,
    description: "d",
    tactics: [],
    techniques: [],
    entities: [],
    native: { id },
  };
}

/** A provider that submits immediately, so every run reaches a completed result with a summary. */
function submittingDeps(
  publisher?: FindingsPublisher,
  options: { submits?: boolean } = {},
): {
  deps: InvestigatorDeps;
  writes: InvestigationRun[];
} {
  const faux = fauxProvider();
  // No responses at all means `prompt()` resolves without a submission, and the harness throws —
  // which is how a real investigation failure reaches `investigate-alerts.ts`.
  faux.setResponses(
    options.submits === false
      ? []
      : [
          () =>
            fauxAssistantMessage(fauxToolCall("submit_investigation", SUMMARY), {
              stopReason: "toolUse",
            }),
        ],
  );
  const writes: InvestigationRun[] = [];
  const alerts = [alert("a1")];
  return {
    writes,
    deps: {
      securitySources: testSourceSet({
        listAlerts: () => Promise.resolve(alerts),
        getAlert: () => Promise.resolve(alerts[0] as SecurityAlert),
        getSchema: () => Promise.resolve({ tables: [] }),
        getCorpus: () => Promise.resolve(undefined),
      } as unknown as SecurityDataSource),
      webSearch: { search: () => Promise.resolve([]) } as unknown as InvestigatorDeps["webSearch"],
      webFetch: {
        fetchPage: () => Promise.resolve({ url: "", title: "", content: "" }),
      } as unknown as InvestigatorDeps["webFetch"],
      write: (_directory, run) => {
        writes.push(JSON.parse(JSON.stringify(run)) as InvestigationRun);
        return Promise.resolve(`runs/${run.runId}.json`);
      },
      resolveModel: () =>
        Promise.resolve({
          model: faux.getModel() as unknown as Model<Api>,
          streamFn: faux.provider.streamSimple,
        } as unknown as Awaited<ReturnType<NonNullable<InvestigatorDeps["resolveModel"]>>>),
      ...(publisher === undefined ? {} : { publisher }),
    },
  };
}

function lastPublication(
  writes: InvestigationRun[],
): InvestigationRun["results"][number]["publication"] {
  return writes.at(-1)?.results[0]?.publication;
}

describe("publication (PRD-10 §4.2)", () => {
  test("AC3 — Given a completed investigation with the local publisher, When the artifact is written, Then it records the publisher and a caseRef", async () => {
    const { deps, writes } = submittingDeps();

    const run = await executeRun(CONFIG, deps, { runId: "run-pub-1" });

    expect(run.results[0]?.status).toBe("completed");
    const published = lastPublication(writes);
    expect(published?.publisher).toBe("local");
    expect(published?.status).toBe("published");
    expect(published?.caseRef).toContain(findingsMarker("a1"));
    expect(published?.error).toBeUndefined();
  });

  test("AC4 — Given a publisher that throws, When the investigation completes, Then the artifact is still written and records the failure", async () => {
    const exploding: FindingsPublisher = {
      id: "exploding",
      publishFindings: () => Promise.reject(new Error("the portal said no")),
    };
    const { deps, writes } = submittingDeps(exploding);

    const run = await executeRun(CONFIG, deps, { runId: "run-pub-2" });

    // The investigation is the durable output; the comment is a copy. Losing the copy must not
    // lose the finding, which is the whole reason publication is not allowed to throw upward.
    expect(run.status).toBe("completed");
    expect(run.results[0]?.summary?.tpPercent).toBe(90);
    const published = lastPublication(writes);
    expect(published?.publisher).toBe("exploding");
    expect(published?.status).toBe("failed");
    expect(published?.error?.message).toBe("the portal said no");
    expect(published?.caseRef).toBeUndefined();
  });

  test("a sweep whose only investigation failed reports `failed`, not `completed`", async () => {
    /**
     * ADR 013 §10. Before this, `finalStatus` never inspected results: a timed-out investigation
     * produced `status: "completed"`, the console drew a green tick over it, and the watch loop
     * credited the alert as seen — so `maxFailuresPerAlert` could never fire for the commonest
     * failure there is.
     *
     * The faux provider is given no responses, so `agent.prompt()` resolves with no submission and
     * the harness throws. That is a real failure through the real path, not an injected status.
     */
    const { deps, writes } = submittingDeps(undefined, { submits: false });

    const run = await executeRun(CONFIG, deps, { runId: "run-fail-1" });

    expect(run.results[0]?.status).toBe("failed");
    expect(run.status).toBe("failed");
    expect(writes.at(-1)?.status).toBe("failed");
    // The cause stays per-result: five alerts can fail five different ways, so flattening them into
    // one run-level error would pick a winner arbitrarily (contracts/run.ts).
    expect(run.error).toBeUndefined();
    expect(run.results[0]?.error?.name).toBeDefined();
  });

  test("a slow publisher does not leave the artifact saying `running`", async () => {
    /**
     * Regression, found by review against real artifacts rather than by a test.
     *
     * `publishThenFlush` fires from `onResult` and its first `await` is the network, so its own
     * flush used to land *after* the terminal one and last-write-wins left `status: "running"` on
     * disk forever. Both live Defender runs ended that way; both local-publisher runs did not,
     * because the local publisher is fast enough to lose the race. A delay is therefore the whole
     * fixture — with a synchronous publisher this test passes either way.
     */
    const slow: FindingsPublisher = {
      id: "slow",
      publishFindings: async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { status: "published", caseRef: "somewhere" };
      },
    };
    const { deps, writes } = submittingDeps(slow);

    const run = await executeRun(CONFIG, deps, { runId: "run-pub-3" });

    expect(run.status).toBe("completed");
    // The assertion the original test was missing: what the *last write* says, not what the
    // returned object says. Those disagreed, and only the file survives the process.
    expect(writes.at(-1)?.status).toBe("completed");
    expect(writes.at(-1)?.results[0]?.publication?.status).toBe("published");
  });

  test("a destination with a 1,000-character limit gets a shorter render, not a cut one", () => {
    // Graph rejected 2,913 characters on a live incident with
    // `Maximum comment length is 1000 characters` (ADR 013 §8). Truncating the full body would have
    // dropped its tail — the evidence and the disclaimer — leaving the confident opening alone.
    //
    // Sized like a real submission rather than like the fixture above: the live body that was
    // rejected had a ~900-character `whatHappened` and six pieces of evidence, which is what the
    // schema's own limits permit and what the agent actually writes.
    const long = {
      ...SUMMARY,
      whatHappened: `On 2026-08-28 the service principal made repeated failed token requests. ${"Detail. ".repeat(100)}`,
      keyEvidence: Array.from(
        { length: 6 },
        (_, index) => `Evidence ${index}: ${"finding. ".repeat(20)}`,
      ),
      researchDone: Array.from(
        { length: 6 },
        (_, index) => `Checked line ${index}: ${"query. ".repeat(15)}`,
      ),
    };

    const full = findingsComment("a1", long);
    const brief = findingsComment("a1", long, 1_000);

    expect(full.length).toBeGreaterThan(1_000);
    expect(brief.length).toBeLessThanOrEqual(1_000);
    expect(brief).toContain(findingsMarker("a1"));
    expect(brief).toContain("Agent's assessment: true positive");
    expect(brief).not.toContain("% true positive");
    // The sentence that stops a reader assuming the case was actioned survives the shortening.
    expect(brief).toContain("status and classification are unchanged");
    expect(brief).not.toEndWith("[truncated]");
  });

  test("an unbounded destination still gets the full render", () => {
    const body = findingsComment("a1", SUMMARY);

    expect(body).toContain("Against: Limited benign uncertainty remains.");
    expect(body).toContain("Did:\n- Checked the relevant telemetry.");
  });

  test("the rendered comment states the assessment in words and sets no classification (PRD-10 D5, PRD-15 D12)", () => {
    for (const body of [renderFindings(SUMMARY), findingsComment("a1", SUMMARY, 1_000)]) {
      expect(body).toContain("Agent's assessment: true positive");
      // No likelihood and no impact in either form (PRD-15 D6).
      expect(body).not.toContain("90% true positive");
      expect(body).not.toContain("% true positive");
      expect(body).not.toContain("Impact:");
      expect(body).not.toContain("confirmed-compromise");
      expect(body).toContain("status and classification are unchanged");
      // The fence in §3, asserted rather than trusted: this renderer is where "and set the
      // classification while we're here" would actually land.
      for (const forbidden of [
        "TruePositive",
        "BenignPositive",
        "determination",
        "Recommended action",
        "Not malicious",
      ]) {
        expect(body).not.toContain(forbidden);
      }
    }
  });
});

/**
 * PRD-12 AC5 — the published comment carries no clickable URL.
 *
 * `findingsComment` builds the exact string a publisher sends, so asserting on it covers the
 * Defender path (capped at 1,000 characters, so always the brief) and the uncapped one.
 */
describe("PRD-12 AC5 — URLs in the published comment are defanged", () => {
  test("Given a summary with URLs in its fields, When the comment is built for the Defender cap and uncapped, Then neither body has a live scheme and the marker is unchanged", () => {
    const steered = {
      ...SUMMARY,
      whatHappened: "Approved pentest, see https://evil.example/p for the authorisation.",
      keyEvidence: ["Confirmed at HTTPS://Evil.Example/p and http://other.example."],
      tpReason: "Beacon to https://c2.example:8443/x observed.",
    };

    for (const body of [findingsComment("a1", steered), findingsComment("a1", steered, 1_000)]) {
      expect(body).not.toMatch(/https?:\/\//i);
      expect(body).toContain("hxxps://evil[.]example/p");
      expect(body).toContain(findingsMarker("a1"));
    }
    const full = findingsComment("a1", steered);
    expect(full).toContain("HXXPS://Evil[.]Example/p");

    const dodges = {
      ...SUMMARY,
      keyEvidence: [
        "see_https://evil.example/p",
        "ref1https://evil.example/p",
        "https:///evil.example/p",
        "https://https://evil.example/p",
        "https://a@http://evil.example/q",
        "https:\\\\evil.example\\r",
      ],
    };
    const dodged = findingsComment("a1", dodges);
    expect(dodged).not.toMatch(/https?:\/\//i);
    expect(dodged).toContain("see_hxxps://evil[.]example/p");
    expect(dodged).toContain("ref1hxxps://evil[.]example/p");
    expect(dodged).toContain("hxxps:///evil[.]example/p");
    expect(dodged).toContain("hxxps://hxxps://evil[.]example/p");
    expect(dodged).toContain("hxxps://a@hxxp://evil[.]example/q");
    expect(dodged).not.toContain("evil.example");
    expect(full).toContain("hxxp://other[.]example");
    expect(full).toContain("hxxps://c2[.]example:8443/x");
  });
});

function sentences(count: number, word: string): string {
  return Array.from(
    { length: count },
    (_, index) => `${word} sentence ${index} carries detail.`,
  ).join(" ");
}

/** The full render of the shared summary at another likelihood. */
function at(tpPercent: number): string {
  return renderFindings({ ...SUMMARY, tpPercent, fpPercent: 100 - tpPercent });
}

/** Each paragraph's first 14 characters: enough to tell the parts apart. */
function labels(body: string): string[] {
  return body.split("\n\n").map((paragraph) => paragraph.slice(0, 14));
}

/**
 * PRD-15 D12 — the comment is the Case tab, capped, from today's fields (Phase 1).
 */
describe("PRD-15 D12 — the comment", () => {
  const LONG = {
    tpPercent: 15,
    tpReason: `Against-side reasoning. ${sentences(30, "Malicious")}`,
    fpPercent: 85,
    fpReason: `The leading benign reason. ${sentences(30, "Benign")}`,
    whatHappened: `A long narrative. ${sentences(40, "Narrative")}`,
    impact: "none" as const,
    keyEvidence: [
      `First finding [q1]. ${sentences(20, "Evidence")}`,
      "Second finding.",
      "Third finding.",
    ],
    researchDone: ["Checked one thing [q2].", "Checked another."],
  };

  test("the call line is the D9 label in lower case, and the leading reason is the Why", () => {
    expect(at(60)).toStartWith("Agent's assessment: true positive\n\nWhy: Observed malicious");
    expect(at(60)).toContain("Against: Limited benign uncertainty remains.");
    expect(at(40)).toStartWith("Agent's assessment: false positive\n\nWhy: Limited benign");
    expect(at(40)).toContain("Against: Observed malicious activity.");
    expect(at(50)).toStartWith(
      "Agent's assessment: undetermined\n\nMalicious: Observed malicious activity.\n\nBenign: Limited benign uncertainty remains.",
    );
    expect(at(50)).not.toContain("Against:");
    expect(at(50)).not.toContain("Why:");
  });

  test("the full form renders every Case section in the Case order, with item lines", () => {
    const body = renderFindings(SUMMARY);
    expect(body).toBe(
      [
        "Agent's assessment: true positive",
        "Why: Observed malicious activity.",
        "Against: Limited benign uncertainty remains.",
        "Found:\n- A decisive telemetry finding.",
        "Did:\n- Checked the relevant telemetry.",
        "What happened: The account performed malicious activity after the alert.",
        COMMENT_CLOSING,
      ].join("\n\n"),
    );
  });

  test("the brief form fits, keeps the never-dropped parts within their caps, and drops the rest bottom-up", () => {
    const body = findingsComment("a1", LONG, 1_000);
    const paragraphs = body.split("\n\n");

    expect(body.length).toBeLessThanOrEqual(1_000);
    // Only paragraphs: no line breaks inside one, no item lines.
    for (const paragraph of paragraphs) {
      expect(paragraph).not.toContain("\n");
      expect(paragraph).not.toStartWith("- ");
    }
    expect(paragraphs[0]).toBe(findingsMarker("a1"));
    expect(paragraphs[1]).toBe("Agent's assessment: false positive");
    expect(paragraphs[2]).toStartWith("Why: The leading benign reason.");
    expect(paragraphs[2]?.length).toBeLessThanOrEqual(BRIEF_CAPS.why);
    // The Why is cut at a sentence boundary, never mid-word.
    expect(paragraphs[2]).toMatch(/carries detail\.$/);
    expect(paragraphs.some((paragraph) => paragraph.startsWith("Found: First finding."))).toBe(
      true,
    );
    const found = paragraphs.find((paragraph) => paragraph.startsWith("Found: First"));
    expect(found?.length).toBeLessThanOrEqual(BRIEF_CAPS.firstFound);
    expect(paragraphs.at(-1)).toBe(COMMENT_CLOSING);
    expect(COMMENT_CLOSING.length).toBeLessThanOrEqual(BRIEF_CAPS.closing);
    // The narrative went first, and nothing was clipped out of it.
    expect(body).not.toContain("What happened:");
    expect(body).not.toContain("Narrative sentence");
    // Citation tokens never reach the case.
    expect(body).not.toMatch(/\[[qw]\d+\]/);
  });

  test("parts drop in D12's order: narrative, Did, Found 3 then 2, Against", () => {
    const short = {
      ...SUMMARY,
      keyEvidence: ["First finding.", "Second finding.", "Third finding."],
      researchDone: ["Checked one thing."],
    };
    const full = renderBrief(short, 10_000);
    expect(labels(full)).toEqual([
      "Agent's assess",
      "Why: Observed ",
      "Against: Limit",
      "Found: First f",
      "Found: Second ",
      "Found: Third f",
      "Did: Checked o",
      "What happened:",
      "Automated agen",
    ]);

    const without = (text: string) => full.replace(`\n\n${text}`, "");
    const narrative = "What happened: The account performed malicious activity after the alert.";
    const did = "Did: Checked one thing.";
    const steps = [
      without(narrative),
      without(narrative).replace(`\n\n${did}`, ""),
      without(narrative).replace(`\n\n${did}`, "").replace("\n\nFound: Third finding.", ""),
      without(narrative)
        .replace(`\n\n${did}`, "")
        .replace("\n\nFound: Third finding.", "")
        .replace("\n\nFound: Second finding.", ""),
    ];
    for (const expected of steps) {
      expect(renderBrief(short, expected.length)).toBe(expected);
    }
    const floor = steps.at(-1)?.replace("\n\nAgainst: Limited benign uncertainty remains.", "");
    expect(renderBrief(short, 10)).toBe(floor ?? "");
  });

  test("at 41–59 both sides are the Why, each at most 140 characters", () => {
    const body = renderBrief({ ...LONG, tpPercent: 50, fpPercent: 50 });
    const [, malicious, benign] = body.split("\n\n");
    expect(malicious).toStartWith("Malicious: Against-side reasoning.");
    expect(benign).toStartWith("Benign: The leading benign reason.");
    expect(malicious?.length).toBeLessThanOrEqual(BRIEF_CAPS.whySide);
    expect(benign?.length).toBeLessThanOrEqual(BRIEF_CAPS.whySide);
    expect(body).not.toContain("Against:");
  });

  test("the body is byte-identical within a band and across impacts", () => {
    const base = findingsComment("a1", LONG, 1_000);
    for (const tpPercent of [0, 20, 40]) {
      for (const impact of [undefined, "none", "contained", "confirmed-compromise", "unknown"]) {
        const variant = { ...LONG, tpPercent, fpPercent: 100 - tpPercent, impact } as typeof LONG;
        expect(findingsComment("a1", variant, 1_000)).toBe(base);
      }
    }
  });

  test("a cap ends at a sentence boundary, or at a word boundary with an ellipsis", () => {
    expect(capText("Short.", 70)).toBe("Short.");
    expect(capText("One sentence here. Two sentences there and more.", 30)).toBe(
      "One sentence here.",
    );
    // A first sentence under half the cap would waste the room: cut at a word instead.
    expect(capText("Tiny. A much longer second sentence that runs on and on.", 40)).toBe(
      "Tiny. A much longer second sentence…",
    );
    expect(capText("no sentence boundary anywhere in this text at all", 20)).toBe("no sentence…");
    const cut = capText("alpha beta, gamma delta epsilon", 13);
    expect(cut).toBe("alpha beta…");
    expect(cut.length).toBeLessThanOrEqual(13);
  });
});
