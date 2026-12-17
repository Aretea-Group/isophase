import { describe, expect, test } from "bun:test";

import { classMeansByUnit, harmFamily, holm, pairUnits } from "./harm-check.ts";
import type { TracedInvestigation } from "./query-outcomes.ts";

/** PRD-13 AC18 — the pre-registered harm analysis (§6), on numbers worked by hand. */

describe("Holm's adjustment", () => {
  test("scales by m − rank and keeps the raw order", () => {
    // m = 4: sorted 0.01, 0.02, 0.03, 0.04 → 0.04, 0.06, 0.06 (monotone), 0.06.
    expect(holm([0.03, 0.01, 0.04, 0.02]).map((p) => Number(p.toFixed(4)))).toEqual([
      0.06, 0.04, 0.06, 0.06,
    ]);
  });

  test("caps at 1 and handles an empty family", () => {
    expect(holm([0.6, 0.9])).toEqual([1, 1]);
    expect(holm([])).toEqual([]);
  });
});

describe("the harm family", () => {
  test("a consistent rise in B on every scenario is harmful; no change is not", () => {
    const scenarios = Array.from({ length: 6 }, (_, index) => `s${index}`);
    const [worse, flat] = harmFamily([
      { name: "worse", pairs: scenarios.map((scenario) => ({ scenario, a: 0.1, b: 0.3 })) },
      { name: "flat", pairs: scenarios.map((scenario) => ({ scenario, a: 0.2, b: 0.2 })) },
    ]);
    // Six positive differences: only the all-positive assignment reaches the sum, p = 1/64.
    expect(worse?.p).toBeCloseTo(1 / 64, 10);
    expect(worse?.adjusted).toBeCloseTo(2 / 64, 10);
    expect(worse?.harmful).toBe(true);
    expect(flat?.p).toBe(1);
    expect(flat?.harmful).toBe(false);
  });

  test("an improvement in B is never harmful", () => {
    const [better] = harmFamily([
      {
        name: "better",
        pairs: Array.from({ length: 6 }, (_, index) => ({ scenario: `s${index}`, a: 0.4, b: 0.1 })),
      },
    ]);
    expect(better?.p).toBe(1);
    expect(better?.harmful).toBe(false);
  });
});

const call = (outcome: "ok" | "tool_argument") => ({
  turn: 1,
  source: undefined,
  query: "T",
  outcome,
});

describe("per-scenario class means", () => {
  const traces: TracedInvestigation[] = [
    { unit: "alert-1", calls: [call("tool_argument"), call("ok")] },
    { unit: "alert-1", calls: [call("ok")] },
    { unit: "alert-1", calls: [call("tool_argument"), call("tool_argument")] },
    { unit: "alert-2", calls: [call("ok")] },
  ];

  test("are means per investigation, by unit", () => {
    expect(classMeansByUnit(traces, "tool_argument")).toEqual(
      new Map([
        ["alert-1", 1],
        ["alert-2", 0],
      ]),
    );
  });

  test("pair only units both arms hold, labelled by scenario", () => {
    const a = new Map([
      ["alert-1", 1],
      ["alert-2", 0],
    ]);
    const b = new Map([["alert-1", 0.5]]);
    expect(pairUnits(a, b, (unit) => `scenario-of-${unit}`)).toEqual([
      { scenario: "scenario-of-alert-1", a: 1, b: 0.5 },
    ]);
  });
});
