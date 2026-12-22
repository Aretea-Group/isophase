import { describe, expect, test } from "bun:test";

import { classifyQueryOutcome } from "../src/query-outcomes.ts";

/** The serialised result a `query_security_data` call returns, as the model receives it. */
function result(rows: unknown[][]): string {
  return JSON.stringify({
    tables: [{ name: "PrimaryResult", columns: [], rows }],
    truncation: { truncated: false, returnedRows: rows.length, maxRows: 500 },
  });
}

const SUMMARIZE =
  "SecurityEvent | where Computer =~ 'srv-dc01' | summarize total=count(), Ids=make_set(EventID), Last=max(TimeGenerated)";

describe("PRD-15 AC22 — an empty aggregate row is classed zero_rows", () => {
  test("Given a summarize without `by` whose one row is [0, [], [], null], When it is classified, Then the class is zero_rows", () => {
    // The shape the srv-dc01 run's SecurityEvent check returned, and which the agent itself
    // reported as zero rows. Before PRD-15 the `[]` cells made it `ok`.
    expect(
      classifyQueryOutcome({ query: SUMMARIZE, isError: false, text: result([[0, [], [], null]]) }),
    ).toBe("zero_rows");
    expect(
      classifyQueryOutcome({ query: SUMMARIZE, isError: false, text: result([[0, {}, null]]) }),
    ).toBe("zero_rows");
  });

  test("Given a row whose set holds a value, When it is classified, Then it stays ok", () => {
    expect(
      classifyQueryOutcome({ query: SUMMARIZE, isError: false, text: result([[0, ["a"]]]) }),
    ).toBe("ok");
  });

  test("Given a summarize … by with one zero row, When it is classified, Then it stays ok", () => {
    // A grouped aggregate returns no row at all when nothing matched, so a row is a real group.
    expect(
      classifyQueryOutcome({
        query: `${SUMMARIZE} by Computer`,
        isError: false,
        text: result([[0, [], [], null]]),
      }),
    ).toBe("ok");
  });
});
