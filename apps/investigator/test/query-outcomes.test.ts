import { describe, expect, test } from "bun:test";

import {
  classifyQueryOutcome,
  emptyOutcomeCounts,
  isFailure,
  QUERY_OUTCOME_CLASSES,
  queryArgument,
  type QueryOutcomeClass,
} from "../src/query-outcomes.ts";

function failed(query: string, text: string) {
  return classifyQueryOutcome({ query, isError: true, text });
}

function succeeded(query: string, rows: unknown[][], truncated = false, notice = "") {
  const text =
    JSON.stringify({
      tables: [{ name: "PrimaryResult", columns: [], rows }],
      truncation: { truncated, returnedRows: rows.length, maxRows: 500 },
    }) + notice;
  return classifyQueryOutcome({ query, isError: false, text });
}

/**
 * PRD-13 D18's rules, one case per class, in the message formats this system has captured. The
 * 46 pilot cases themselves stay outside version control (`.data/fixtures/query-errors.json`) and
 * are checked by `scripts/query-outcomes.test.ts` when present.
 */
describe("PRD-13 D18 — failed calls classify by the engine's message", () => {
  test("a time column the table lacks", () => {
    expect(
      failed(
        "OfficeActivity_CL | where TimeGenerated > ago(1d)",
        "SEM0100: Failed to resolve column or scalar expression named 'TimeGenerated'",
      ),
    ).toBe("no_time_column");
    expect(
      failed(
        "DeviceEvents | where Timestamp > ago(1d)",
        "'where' operator: Failed to resolve scalar expression named 'Timestamp'. Fix semantic errors in your query.",
      ),
    ).toBe("no_time_column");
  });

  test("a made-up column, in Defender's and Mock's wording", () => {
    expect(
      failed(
        "DeviceProcessEvents | project ProcessCommandline",
        "'project' operator: Failed to resolve scalar expression named 'ProcessCommandline'. Fix semantic errors in your query.",
      ),
    ).toBe("unknown_column");
    expect(
      failed(
        "SigninLogs | where UserPrincipalNme == 'x'",
        "Semantic error: SEM0100: 'where' operator: Failed to resolve scalar expression named 'UserPrincipalNme'",
      ),
    ).toBe("unknown_column");
  });

  test("the same message naming the leading table is an unknown table", () => {
    expect(
      failed(
        "DeviceInfo | take 1",
        "'take' operator: Failed to resolve table or column expression named 'DeviceInfo'. Fix semantic errors in your query.",
      ),
    ).toBe("unknown_table");
  });

  test("a resolve message whose name is not an identifier is syntax", () => {
    expect(
      failed(
        "SecurityAlert | summarize count() | order by count() desc",
        "The request had some invalid properties; A semantic error occurred; Failed to resolve scalar expression named 'count()'",
      ),
    ).toBe("syntax");
  });

  test("a wildcard argument", () => {
    expect(
      failed(
        "SecurityEvent | where tostring(*) has 'x'",
        "SEM0206: Function 'tostring' expects 1 argument",
      ),
    ).toBe("wildcard_argument");
    expect(failed("SecurityEvent | where * has 'x' | project A, *", "Missing expression")).toBe(
      "wildcard_argument",
    );
    expect(failed("SecurityEvent | project A", "Missing expression")).toBe("syntax");
  });

  test("a reserved word used as a name", () => {
    expect(
      failed(
        "T | summarize first=min(Timestamp)",
        "Syntax error: The name 'first' needs to be bracketed",
      ),
    ).toBe("reserved_word");
    expect(
      failed("T | summarize first=min(Timestamp)", "Query could not be parsed at 'first'"),
    ).toBe("reserved_word");
    expect(failed("T | summarize x=min(", "Query could not be parsed at ')'")).toBe("syntax");
  });

  test("a rejected tool argument, from Pi or from source routing", () => {
    expect(
      failed(
        "SecurityEvent | take 1",
        'Validation failed for tool "query_security_data":\n  - source: must be equal to one of the allowed values\n\nReceived arguments:\n{}',
      ),
    ).toBe("tool_argument");
    expect(
      failed(
        "SecurityEvent | take 1",
        'Unknown or inactive security source "SecurityEvent". Active sources: sentinel, defender.',
      ),
    ).toBe("tool_argument");
  });

  test("refusals, timeouts and throttling", () => {
    expect(
      failed(
        ".show tables",
        "Control commands are not permitted. Azure Sentinel queries must be read-only KQL.",
      ),
    ).toBe("refused");
    expect(
      failed(
        "externaldata(x:string)['https://x']",
        "externaldata is not permitted: it makes the backend reach an outside endpoint. Queries must read only…",
      ),
    ).toBe("refused");
    expect(failed("T", "POST https://x/query failed: The operation timed out.")).toBe("timeout");
    expect(failed("T", "Operation aborted")).toBe("timeout");
    expect(failed("T", "TooManyRequests: quota exceeded")).toBe("throttled");
  });

  test("unrecognised wording lands in `other`, visibly, never mislabelled (Q7)", () => {
    expect(failed("T", "Something the classifier has never seen.")).toBe("other");
  });

  test("a D20 `Columns of` suffix is ignored", () => {
    const message = "'project' operator: Failed to resolve scalar expression named 'Nope'.";
    expect(failed("T | project Nope", `${message}\n\nColumns of T: A, B`)).toBe(
      failed("T | project Nope", message),
    );
    // The suffix itself names a table; it must not be read as the message.
    expect(
      failed("T | take 1", "Operation aborted\n\nColumns of T: Failed to resolve scalar"),
    ).toBe("timeout");
  });
});

/**
 * The Kusto Emulator's own wording, captured through Mock Sentinel on 2026-12-15 (lab data only, no
 * tenant). Each is the engine's answer to the query beside it.
 */
const EMULATOR = "Request is invalid and cannot be processed: ";
const EMULATOR_CASES: [string, string, QueryOutcomeClass][] = [
  [
    "datatable(x:long)[1, 2] | summarize first=min(x)",
    "Syntax error: SYN0002: The name 'first' needs to be bracketed as ['first'] to be used in this context. [line:position=1:37]",
    "reserved_word",
  ],
  [
    "AuditLogsHunting_CL | project OperationNme",
    "Semantic error: SEM0100: 'project' operator: Failed to resolve scalar expression named 'OperationNme'",
    "unknown_column",
  ],
  [
    "AuditLogsHunting_CL | where TimeGenerated > ago(1d)",
    "Semantic error: SEM0100: 'where' operator: Failed to resolve column or scalar expression named 'TimeGenerated'",
    "no_time_column",
  ],
  [
    "NoSuch_CL | take 1",
    "Semantic error: SEM0100: 'take' operator: Failed to resolve table or column expression named 'NoSuch_CL'",
    "unknown_table",
  ],
  [
    'AuditLogsHunting_CL | where tostring(*) has "x"',
    "Semantic error: SEM0206: tostring(): argument #1 must be a scalar expression",
    "wildcard_argument",
  ],
  [
    'AuditLogsHunting_CL | where * has "x" | project OperationName, *',
    "Syntax error: SYN0002: Missing expression [line:position=1:63]",
    "wildcard_argument",
  ],
  [
    "AuditLogsHunting_CL | summarize count() | order by count() desc",
    "Semantic error: SEM0237: Function 'count' cannot be invoked in current context",
    "syntax",
  ],
  [
    "AuditLogsHunting_CL | summarize n=count(), by OperationName",
    "Syntax error: SYN0002: Missing expression: If the keyword 'by' is intended to be part of an expression it needs to be bracketted as ['by']. [line:position=1:43]",
    "syntax",
  ],
];

describe("PRD-13 D18 — the Kusto Emulator's wording", () => {
  test.each(EMULATOR_CASES)("%p", (query, message, expected) => {
    expect(failed(query, `${EMULATOR}${message}`)).toBe(expected);
  });
});

describe("PRD-13 D18 — successful calls", () => {
  test("rows returned", () => {
    expect(succeeded("T | take 1", [["a", 1]])).toBe("ok");
  });

  test("zero rows", () => {
    expect(succeeded("T | where x == 'y'", [])).toBe("zero_rows");
  });

  test("an aggregate without `by` returning one row of zeros is empty", () => {
    expect(succeeded("T | where x == 'y' | count", [[0]])).toBe("zero_rows");
    expect(succeeded("T | where x == 'y' | summarize n=count(), d=dcount(u)", [[0, 0]])).toBe(
      "zero_rows",
    );
    // With `by`, a zero is a real value in a real group.
    expect(succeeded("T | summarize n=countif(x) by User", [[0]])).toBe("ok");
    // A zero from a non-aggregate is data.
    expect(succeeded("T | project Failures", [[0]])).toBe("ok");
  });

  test("connector truncation, or the result-size budget, is truncated", () => {
    expect(succeeded("T", [["a"]], true)).toBe("truncated");
    expect(
      succeeded(
        "T",
        [["a"]],
        false,
        "\n\nNOTE: this result was too large to return in full (9 characters, limit 5).",
      ),
    ).toBe("truncated");
  });

  test("a result that is not a result is `other`", () => {
    expect(classifyQueryOutcome({ query: "T", isError: false, text: "not json" })).toBe("other");
  });
});

describe("counters", () => {
  test("every class starts at zero, and only three classes are not failures", () => {
    expect(emptyOutcomeCounts() as Record<string, number>).toEqual(
      Object.fromEntries(QUERY_OUTCOME_CLASSES.map((name) => [name, 0])),
    );
    expect(QUERY_OUTCOME_CLASSES.filter((name) => !isFailure(name))).toEqual([
      "ok",
      "zero_rows",
      "truncated",
    ]);
  });

  test("pre-`574f66c` traces carried the query as `kql`", () => {
    expect(queryArgument({ kql: "T | take 1" })).toBe("T | take 1");
    expect(queryArgument({ query: "T | count" })).toBe("T | count");
    expect(queryArgument({})).toBeUndefined();
    expect(queryArgument(null)).toBeUndefined();
  });
});
