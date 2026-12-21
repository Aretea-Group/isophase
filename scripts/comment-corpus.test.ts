import { describe, expect, test } from "bun:test";

import { checkSummary, rendererText, cleanCutOf } from "./comment-corpus.ts";

/**
 * The AC8 corpus checker's own rules (PRD-15 AC8). The corpus itself is local and never committed,
 * so these pin what the checker counts as a clean cut and that a clean summary passes every rule.
 */
const SUMMARY = {
  tpPercent: 20,
  tpReason: "One sign-in came from a new country [q2].",
  fpPercent: 80,
  fpReason: "The sign-ins match the user's travel. See https://example.test/trip for the booking.",
  whatHappened: "The user signed in from two countries within an hour.",
  impact: "none" as const,
  keyEvidence: ["SigninLogs: both sign-ins passed MFA [q1].", "AuditLogs: no role changes."],
  researchDone: ["Checked sign-ins and role changes."],
};

describe("comment-corpus", () => {
  test("a paragraph is its source whole, or cut at a sentence or at a word with an ellipsis", () => {
    const source = "Why: First sentence. Second sentence runs on.";
    expect(cleanCutOf(source, source)).toBe(true);
    expect(cleanCutOf("Why: First sentence.", source)).toBe(true);
    expect(cleanCutOf("Why: First sentence. Second…", source)).toBe(true);
    expect(cleanCutOf("Why: First sentence. Seco…", source)).toBe(false);
    expect(cleanCutOf("Why: First sentence. Second", source)).toBe(false);
    expect(cleanCutOf("Why: First sen", source)).toBe(false);
  });

  test("a clean summary passes every AC8 rule", () => {
    expect(checkSummary("alert-1", SUMMARY)).toEqual([]);
    expect(checkSummary("alert-1", { ...SUMMARY, tpPercent: 50, fpPercent: 50 })).toEqual([]);
    expect(checkSummary("alert-1", { ...SUMMARY, tpPercent: 90, fpPercent: 10 })).toEqual([]);
  });

  test("a forbidden word in the agent's own text is quoted, not reported (PRD-15 §12 A2)", () => {
    expect(
      checkSummary("alert-1", { ...SUMMARY, fpReason: "The alert has no determination." }),
    ).toEqual([]);
  });

  test("a forbidden word the renderer writes itself is in the text checked", () => {
    const own = rendererText(
      "[marker]\n\nAgent's assessment: TruePositive\n\nWhy: determination\n\nclosing",
    );
    expect(own).toContain("TruePositive");
    expect(own).not.toContain("determination");
  });
});
