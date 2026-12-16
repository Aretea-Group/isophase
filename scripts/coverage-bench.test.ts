import { describe, expect, test } from "bun:test";

import {
  meanByUnit,
  onLower,
  turnZeroTables,
  wastedOnCoverage,
  zeroRows,
} from "./coverage-bench.ts";
import type { TracedInvestigation } from "./query-outcomes.ts";

/** PRD-13 §12 A4 — the Defender coverage comparison's measures, on cases worked by hand. */

const call = (query: string, outcome: "ok" | "zero_rows" | "unknown_table") => ({
  turn: 1,
  source: undefined,
  query,
  outcome,
});
const TABLES = {
  AlertInfo: "available",
  DeviceEvents: "empty",
  AADSignInEventsBeta: "inaccessible",
} as const;

describe("wasted calls on empty or inaccessible tables", () => {
  test("count failed or zero-row calls whose leading table is empty or inaccessible", () => {
    const investigation: TracedInvestigation = {
      unit: "a",
      calls: [
        call("DeviceEvents | take 5", "zero_rows"),
        call("let t = ago(1d); AADSignInEventsBeta | where Timestamp > t", "unknown_table"),
        call("AlertInfo | take 5", "zero_rows"),
        call("DeviceEvents | count", "ok"),
      ],
    };
    // The first two: zero rows on an empty table, a failure on an inaccessible one. A zero-row
    // call on an available table and a successful call on an empty one are not waste here.
    expect(wastedOnCoverage(investigation, TABLES)).toBe(2);
    expect(zeroRows(investigation)).toBe(2);
  });
});

describe("the one-sided comparison", () => {
  test("ON lower on every alert gives the exact sign-flip p", () => {
    const units = ["a", "b", "c", "d", "e"];
    const off = new Map(units.map((unit) => [unit, 3]));
    const on = new Map(units.map((unit) => [unit, 1]));
    const result = onLower(off, on);
    expect(result).toMatchObject({ units: 5, meanOff: 3, meanOn: 1 });
    expect(result.p).toBeCloseTo(1 / 32, 10);
  });

  test("means are taken per unit before the test", () => {
    const list: TracedInvestigation[] = [
      { unit: "a", calls: [call("AlertInfo", "zero_rows")] },
      { unit: "a", calls: [] },
      { unit: "b", calls: [call("AlertInfo", "zero_rows"), call("AlertInfo", "zero_rows")] },
    ];
    expect(meanByUnit(list, zeroRows)).toEqual(
      new Map([
        ["a", 0.5],
        ["b", 2],
      ]),
    );
  });
});

test("turn 0's available tables are read from the first user message", () => {
  const jsonl = [
    JSON.stringify({ type: "agent_start" }),
    JSON.stringify({
      type: "message_start",
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: 'x\n<available_tables source="defender">\nAlertInfo\nAlertEvidence\n</available_tables>\ny',
          },
        ],
      },
    }),
  ].join("\n");
  expect(turnZeroTables(jsonl)).toEqual(["AlertInfo", "AlertEvidence"]);
});
