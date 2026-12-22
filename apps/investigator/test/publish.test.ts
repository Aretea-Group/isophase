import { describe, expect, test } from "bun:test";

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import { stripCitations, type SecurityAlert } from "@soc/contracts";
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
  defangUrls,
  findingsComment,
  middleElide,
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

/** `paragraph` is `source` whole, or a prefix of it ending at a sentence boundary or in "…". */
function cleanCut(paragraph: string, source: string): boolean {
  if (paragraph === source) return true;
  if (paragraph.endsWith("…")) {
    const kept = paragraph.slice(0, -1);
    return source.startsWith(kept) && /[\s,;:–—-]/.test(source.charAt(kept.length));
  }
  return (
    /[.!?]["')\]”’]*$/.test(paragraph) &&
    source.startsWith(paragraph) &&
    /\s/.test(source.charAt(paragraph.length))
  );
}

/** What a published field reads before any cap: citation tokens stripped, URLs defanged. */
function asPublished(text: string): string {
  return defangUrls(stripCitations(text));
}

/** A value of exactly `length` characters with no word boundary, led by `head`. */
function value(head: string, length = 128): string {
  return `${head}${"x".repeat(length - head.length)}`;
}

/**
 * PRD-15 AC16 — the brief (Defender) comment carries the Phase 2 fields within its 1,000 characters.
 */
describe("PRD-15 AC16 — Given a summary with every field at maximum, URLs in each new published field, and affected and source entities, When it is rendered for a Defender incident", () => {
  const URL_REASON = "The page at https://evil.example/r1 was only documentation.";
  const MAX = {
    tpPercent: 20,
    tpReason: `${URL_REASON} ${sentences(18, "Malicious")}`,
    fpPercent: 80,
    fpReason: `The leading benign reason, see https://lead.example/a. ${sentences(18, "Benign")}`,
    whatHappened: `A long narrative. ${sentences(20, "Narrative")}`,
    impact: "none" as const,
    keyEvidence: [
      `SigninLogs [q1]: the first finding, at https://ev.example/1. ${sentences(14, "Evidence")}`,
      "Second finding [q2].",
      "Third finding.",
    ],
    researchDone: ["Checked one thing [q3].", "Checked another."],
    benignBasis: "authorised-activity",
    // Each `expect` at its 36-character cap (D5), one carrying a URL.
    wouldFlip: [
      { expect: "beacon to https://c2.example/beacon", status: "not-seen", cite: "q4" },
      { expect: "a sign-in from the attacker address", status: "not-checked" },
      { expect: "mailbox rules created by the account", status: "not-checked" },
    ],
    // `ask` at its 85-character cap, with a URL.
    openQuestion: {
      ask: "Did the user open https://share.example/doc on purpose after the change was approved?",
      who: "asset-owner",
    },
    // 8 entities at the 128-character cap: three affected, three the source.
    entities: [
      { value: value("https://victim.example/"), kind: "other", role: "affected" },
      { value: value("attacker-a-"), kind: "ip", role: "source" },
      { value: value("victim-two-"), kind: "account", role: "affected" },
      { value: value("attacker-b-"), kind: "domain", role: "source" },
      { value: value("victim-three-"), kind: "host", role: "affected" },
      { value: value("attacker-c-"), kind: "ip", role: "source" },
      { value: value("targeted-"), kind: "account", role: "involved" },
      { value: value("clean-"), kind: "host", state: "clean" },
    ],
  };
  /** The same summary, short enough that every droppable part is kept at 10,000 characters. */
  const SHORT = {
    ...MAX,
    tpReason: URL_REASON,
    fpReason: "The leading benign reason.",
    whatHappened: "A short narrative.",
    keyEvidence: ["First finding.", "Second finding.", "Third finding."],
    researchDone: ["Checked one thing."],
    entities: MAX.entities.map((entity) => ({ ...entity, value: entity.value.slice(0, 30) })),
  };
  const body = findingsComment("a1", MAX, 1_000);
  const paragraphs = body.split("\n\n");

  test("it is at most 1,000 characters", () => {
    expect(body.length).toBeLessThanOrEqual(1_000);
    expect(body).not.toMatch(/\[[qw]\d+\]/);
    for (const paragraph of paragraphs) expect(paragraph).not.toContain("\n");
  });

  test("the never-dropped parts are within their caps", () => {
    const [, call, affected, why] = paragraphs;
    expect(call).toBe("Agent's assessment: benign positive — authorised activity");
    expect(call?.length).toBeLessThanOrEqual(BRIEF_CAPS.call);
    expect(affected).toStartWith("Affected: ");
    expect(affected?.length).toBeLessThanOrEqual(BRIEF_CAPS.affected);
    expect(why).toStartWith("Why: The leading benign reason");
    expect(why?.length).toBeLessThanOrEqual(BRIEF_CAPS.why);
    const found = paragraphs.find((paragraph) => paragraph.startsWith("Found: SigninLogs"));
    expect(found?.length).toBeLessThanOrEqual(BRIEF_CAPS.firstFound);
    expect(paragraphs.at(-1)).toBe(COMMENT_CLOSING);
    expect(COMMENT_CLOSING.length).toBeLessThanOrEqual(BRIEF_CAPS.closing);
  });

  test("drops follow D12: narrative, Did, Found 3 and 2, Against, Would flip, open question", () => {
    const full = renderBrief(SHORT, 10_000);
    expect(labels(full)).toEqual([
      "Agent's assess",
      "Affected: hxxp",
      "Why: The leadi",
      "Against: The p",
      "Would flip: be",
      "Still open (as",
      "Found: First f",
      "Found: Second ",
      "Found: Third f",
      "Did: Checked o",
      "What happened:",
      "Automated agen",
    ]);
    const order = [
      "What happened:",
      "Did:",
      "Found: Third",
      "Found: Second",
      "Against:",
      "Would flip:",
      "Still open",
    ];
    let kept = full.split("\n\n");
    for (const next of order) {
      kept = kept.filter((paragraph) => !paragraph.startsWith(next));
      const expected = kept.join("\n\n");
      expect(renderBrief(SHORT, expected.length)).toBe(expected);
    }
    // Nothing else ever drops: the floor is the never-dropped parts.
    expect(labels(renderBrief(SHORT, 10))).toEqual([
      "Agent's assess",
      "Affected: hxxp",
      "Why: The leadi",
      "Found: First f",
      "Automated agen",
    ]);
    // At the maximum, the narrative, Did, both later Found items and Against are gone first.
    expect(body).not.toContain("What happened:");
    expect(body).not.toContain("Did:");
    expect(body).not.toContain("Found: Second");
    expect(body).not.toContain("Against:");
  });

  test("each capped part is a prefix ending at a sentence boundary or in …", () => {
    const why = paragraphs.find((paragraph) => paragraph.startsWith("Why: ")) ?? "";
    const found = paragraphs.find((paragraph) => paragraph.startsWith("Found: ")) ?? "";
    expect(why).not.toBe(`Why: ${asPublished(MAX.fpReason)}`);
    expect(cleanCut(why, `Why: ${asPublished(MAX.fpReason)}`)).toBe(true);
    expect(cleanCut(found, `Found: ${asPublished(MAX.keyEvidence[0] ?? "")}`)).toBe(true);
    // At 41–59 both sides are cut the same way.
    const undetermined = findingsComment("a1", { ...MAX, tpPercent: 50, fpPercent: 50 }, 1_000);
    const [, , , malicious, benign] = undetermined.split("\n\n");
    expect(cleanCut(malicious ?? "", `Malicious: ${asPublished(MAX.tpReason)}`)).toBe(true);
    expect(cleanCut(benign ?? "", `Benign: ${asPublished(MAX.fpReason)}`)).toBe(true);
  });

  test("every URL is defanged", () => {
    for (const rendered of [body, renderBrief(SHORT, 10_000), renderFindings(SHORT)]) {
      expect(rendered).not.toMatch(/https?:\/\//i);
    }
    const kept = renderBrief(SHORT, 10_000);
    expect(kept).toContain("hxxps://c2[.]example/beacon");
    expect(kept).toContain("hxxps://share[.]example/doc");
    expect(kept).toContain("hxxps://victim[.]example/");
    expect(kept).toContain("hxxps://evil[.]example/r1");
    expect(body).toContain("Affected: hxxps://victim[.]example/");
  });

  test("only affected entities are on the Affected line", () => {
    for (const rendered of [body, renderBrief(SHORT, 10_000)]) {
      const line = rendered.split("\n\n").find((p) => p.startsWith("Affected: ")) ?? "";
      expect(line).not.toContain("attacker-");
      expect(line).not.toContain("targeted-");
      expect(line).not.toContain("clean-");
    }
    // Every affected entity is on it when there is room: 30-character values all fit.
    expect(renderBrief(SHORT, 10_000)).toContain(
      `Affected: hxxps://victim[.]example/xxxxxxx · victim-two-xxxxxxxxxxxxxxxxxxx · victim-three-xxxxxxxxxxxxxxxxx`,
    );
  });

  test("with no affected entity, there is no Affected line — not even from the alert's compromisedEntity", () => {
    const none = MAX.entities.filter((entity) => entity.role !== "affected");
    const rendered = findingsComment("a1", { ...MAX, entities: none }, 1_000, {
      alert: { compromisedEntity: "victim-two" },
    });
    expect(rendered).not.toContain("Affected");
    expect(rendered).not.toContain("victim-two");
    expect(findingsComment("a1", { ...MAX, entities: undefined }, 1_000)).not.toContain("Affected");
  });

  test("three affected 128-character values show each shortened to 48, as many as fit, then +k more, within 120", () => {
    const line = paragraphs[2] ?? "";
    const first = middleElide("hxxps://victim[.]example/" + "x".repeat(105), 48);
    expect(first.length).toBe(48);
    expect(first).toContain("…");
    const second = middleElide("victim-two-" + "x".repeat(117), 48);
    // "Affected: " is three characters shorter than the "Compromised: " it replaced (§12 A6), so a
    // second value now fits.
    expect(line).toBe(`Affected: ${first} · ${second} · +1 more`);
    expect(line.length).toBeLessThanOrEqual(120);
  });

  test("the call line reads the benignBasis label in lower case", () => {
    expect(paragraphs[1]).toBe("Agent's assessment: benign positive — authorised activity");
    const nothing = findingsComment("a1", { ...MAX, benignBasis: "nothing-found" }, 1_000);
    expect(nothing.split("\n\n")[1]).toBe(
      "Agent's assessment: likely benign — nothing malicious found",
    );
    const misfire = findingsComment("a1", { ...MAX, benignBasis: "rule-misfire" }, 1_000);
    expect(misfire.split("\n\n")[1]).toBe("Agent's assessment: false positive — rule misfire");
  });

  test("Would flip, when kept, reads <expect> (not seen) or <expect> (not checked) per item", () => {
    const line = renderBrief(SHORT, 10_000)
      .split("\n\n")
      .find((paragraph) => paragraph.startsWith("Would flip: "));
    expect(line).toBe(
      "Would flip: beacon to hxxps://c2[.]example/beacon (not seen); " +
        "a sign-in from the attacker address (not checked); " +
        "mailbox rules created by the account (not checked)",
    );
  });

  test("the body is byte-identical when tpPercent/fpPercent change within the band and when impact changes", () => {
    for (const tpPercent of [0, 20, 40]) {
      for (const impact of [undefined, "none", "contained", "confirmed-compromise", "unknown"]) {
        const variant = { ...MAX, tpPercent, fpPercent: 100 - tpPercent, impact } as typeof MAX;
        expect(findingsComment("a1", variant, 1_000)).toBe(body);
      }
    }
    expect(body).not.toMatch(/\d+%/);
    expect(body).not.toContain("Impact");
  });
});

/**
 * PRD-15 §12 A3 — the full (Sentinel) form renders every Case section, and adds Looked at from what
 * the result holds: no trace reaches the comment, so line 1 is the cited queries' windows only.
 */
describe("PRD-15 §12 A3 — the full form's Case sections and its Looked at line", () => {
  const SUMMARY_15 = {
    ...SUMMARY,
    tpPercent: 15,
    fpPercent: 85,
    benignBasis: "nothing-found",
    wouldFlip: [
      { expect: "shadow deletes elsewhere", status: "not-checked" },
      { expect: "srv-dc01 logon events", status: "not-seen", cite: "q2" },
    ],
    openQuestion: { ask: "Was a cleanup scheduled that night?", who: "asset-owner" },
    entities: [
      { value: "jliu", kind: "account", role: "unknown" },
      { value: "188.21.237.101", kind: "ip", role: "source" },
      { value: "srv-dc01", kind: "host", role: "involved" },
      { value: "win11a", kind: "host", role: "affected" },
    ],
  };
  const FACTS = {
    alert: { startTimeUtc: "2026-12-11T23:01:43Z" },
    queryOutcomes: { ok: 7, zero_rows: 1, unknown_column: 2 },
    citedQueries: [
      {
        id: "q1",
        source: "sentinel",
        kql: "SecurityEvent | where TimeGenerated between (datetime(2026-12-11 22:45) .. datetime(2026-12-12 01:00)) | where Computer == 'srv-dc01'",
        outcome: "zero_rows",
      },
      {
        id: "q2",
        source: "sentinel",
        kql: "CrowdStrikeDetections | where Hostname == 'srv-dc01'",
        outcome: "ok",
      },
      { id: "w1", query: "vssadmin delete shadows" },
    ],
  };

  test("an artifact from before §12 A6 publishes its old labels as roles, never as a compromise", () => {
    const legacy = {
      ...SUMMARY_15,
      entities: [
        { value: "jliu", kind: "account", state: "unknown" },
        { value: "188.21.237.101", kind: "ip", state: "attacker-controlled" },
        { value: "win11a", kind: "host", state: "compromised" },
      ],
    };
    const full = renderFindings(legacy, FACTS);
    expect(full).toContain(
      "Entities:\n- win11a (affected)\n- 188.21.237.101 (source)\n- jliu (unknown)",
    );
    expect(renderBrief(legacy)).toContain("\n\nAffected: win11a\n\n");
    for (const text of [full, renderBrief(legacy)])
      expect(text.toLowerCase()).not.toContain("compromise");
  });

  test("it renders every section in the Case order, with Looked at from the result", () => {
    expect(renderFindings(SUMMARY_15, FACTS)).toBe(
      [
        "Agent's assessment: likely benign — nothing malicious found",
        "Entities:\n- win11a (affected)\n- 188.21.237.101 (source)\n- srv-dc01 (involved)\n- jliu (unknown)",
        // One line per source the cited queries read (§12 A7), then the run's totals.
        "Looked at:\n- cited: SecurityEvent: 1 check · 22:45–01:00 · 1 empty\n- cited: CrowdStrikeDetections: 1 check · any time\n- 10 checks · 1 empty · 2 failed in all",
        "Why: Limited benign uncertainty remains.",
        "Against: Observed malicious activity.",
        "Would flip:\n- shadow deletes elsewhere (not checked)\n- srv-dc01 logon events (not seen)",
        "Still open (asset-owner): Was a cleanup scheduled that night?",
        "Found:\n- A decisive telemetry finding.",
        "Did:\n- Checked the relevant telemetry.",
        "What happened: The account performed malicious activity after the alert.",
        COMMENT_CLOSING,
      ].join("\n\n"),
    );
  });

  test("findingsComment passes the result through to the full form, and the brief has no Looked at", () => {
    expect(findingsComment("a1", SUMMARY_15, undefined, FACTS)).toContain("Looked at:");
    expect(findingsComment("a1", SUMMARY_15, 1_000, FACTS)).not.toContain("Looked at");
  });

  test("without an alert time every window carries its date; each line is omitted without its source", () => {
    const dated = renderFindings(SUMMARY_15, { ...FACTS, alert: {} });
    expect(dated).toContain("- cited: SecurityEvent: 1 check · Dec 11 22:45–01:00 · 1 empty");
    // Alone, the totals are the whole of Looked at: no "in all".
    expect(renderFindings(SUMMARY_15, { queryOutcomes: FACTS.queryOutcomes })).toContain(
      "Looked at:\n- 10 checks · 1 empty · 2 failed\n\n",
    );
    expect(renderFindings(SUMMARY_15, { citedQueries: FACTS.citedQueries })).toContain(
      "Looked at:\n- cited: SecurityEvent: 1 check · Dec 11 22:45–01:00 · 1 empty\n- cited: CrowdStrikeDetections: 1 check · any time\n\n",
    );
    expect(renderFindings(SUMMARY_15)).not.toContain("Looked at");
    // A summary from before Phase 2 renders none of the new sections.
    const old = renderFindings(SUMMARY);
    for (const label of ["Entities:", "Looked at:", "Would flip:", "Still open", "Affected"]) {
      expect(old).not.toContain(label);
    }
  });
});
