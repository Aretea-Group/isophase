import { describe, expect, test } from "bun:test";

import type { SchemaTable } from "@soc/contracts";
import { SentinelApiError, type SecurityDataSource } from "@soc/sentinel-client";

import { createGetSecuritySchemaTool } from "../src/tools/get-security-schema.ts";
import { createQuerySecurityDataTool } from "../src/tools/query-security-data.ts";
import {
  byCloseness,
  CLOSEST_TABLE_LIMIT,
  columnRepair,
  editDistance,
  unknownTableMessage,
} from "../src/tools/repairs.ts";
import { TEST_SOURCE_PROFILE } from "./fixtures/source.ts";

const DEVICE_EVENTS: SchemaTable = {
  name: "DeviceProcessEvents",
  columns: [
    { name: "Timestamp", type: "datetime" },
    { name: "DeviceId", type: "string" },
    { name: "DeviceName", type: "string" },
    { name: "FileName", type: "string" },
    { name: "ProcessCommandLine", type: "string" },
    { name: "InitiatingProcessFileName", type: "string" },
  ],
};
const TABLES = new Map([[DEVICE_EVENTS.name, DEVICE_EVENTS]]);

/** Graph passes the Kusto engine's text through verbatim (`defender.test.ts`, PRD-8's probe). */
const DEFENDER_UNKNOWN_COLUMN =
  "'project' operator: Failed to resolve scalar expression named 'ProcessCommandline'. Fix semantic errors in your query.";
/** Azure joins its nested diagnostics with "; " (`azure.test.ts`); a constructed message. */
const AZURE_UNKNOWN_COLUMN =
  "The request had some invalid properties; A semantic error occurred; Failed to resolve scalar expression named 'DeviceID'";
/**
 * Captured from a live Azure Monitor workspace on 2026-12-17: PRD-13 AC6's trace, the model
 * projecting `Status` from `AlertInfo`. The engine's own text, before the repair appended anything.
 */
const AZURE_UNKNOWN_COLUMN_LIVE =
  "The request had some invalid properties; A semantic error occurred.; 'project' operator: Failed to resolve scalar expression named 'Status'";
const AZURE_COUNT_CALL =
  "The request had some invalid properties; A semantic error occurred; Failed to resolve scalar expression named 'count()'";

describe("edit distance", () => {
  test("is case-insensitive and symmetric", () => {
    expect(editDistance("DeviceID", "DeviceId")).toBe(0);
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(editDistance("sitting", "kitten")).toBe(3);
    expect(editDistance("", "abc")).toBe(3);
  });

  test("orders closest first and breaks ties by name", () => {
    expect(byCloseness("FileNme", ["ProcessCommandLine", "FileName", "DeviceName"])).toEqual([
      "FileName",
      "DeviceName",
      "ProcessCommandLine",
    ]);
  });
});

describe("PRD-13 AC11 — an unknown table gets the five closest names, never the inventory", () => {
  const inventory = Array.from({ length: 833 }, (_, index) => `Table${index}_CL`).concat([
    "SigninLogs",
    "SecurityEvent",
    "SecurityAlert",
  ]);

  test("at most five, closest first", () => {
    const message = unknownTableMessage(["SignInLogs"], inventory);
    expect(message).toStartWith("Unknown table(s): SignInLogs. Closest table names: SigninLogs, ");
    const listed = message.split("Closest table names: ")[1]?.split(", ") ?? [];
    expect(listed).toHaveLength(CLOSEST_TABLE_LIMIT);
    expect(message).not.toContain("Table832_CL");
  });

  test("two typos each get their closest match before the list fills", () => {
    const message = unknownTableMessage(["SignInLogs", "SecurityEvnt"], inventory);
    const listed = message.split("Closest table names: ")[1]?.split(", ") ?? [];
    expect(listed.slice(0, 2)).toEqual(["SigninLogs", "SecurityEvent"]);
  });

  test("through get_security_schema", async () => {
    const tables = new Map(inventory.map((name) => [name, { name, columns: [] }]));
    const tool = createGetSecuritySchemaTool(
      {
        primaryId: "fixture",
        sources: new Map([["fixture", { client: {} as never, profile: {} as never, tables }]]),
      },
      "Describe.",
    );

    const error = await tool
      .execute("call", { tables: ["SecurityAlerts"] })
      .catch((caught: unknown) => caught);

    expect(String(error)).toContain("Closest table names: SecurityAlert,");
    expect(String(error).split(", ").length).toBeLessThanOrEqual(CLOSEST_TABLE_LIMIT);
  });
});

describe("PRD-13 AC20 (unit) — an unresolved column gets the leading table's real columns", () => {
  test("Defender's payload: the engine message first, byte for byte, then every column", () => {
    const repaired = columnRepair(
      DEFENDER_UNKNOWN_COLUMN,
      "DeviceProcessEvents | project ProcessCommandline",
      TABLES,
    );

    expect(repaired).toBe(
      `${DEFENDER_UNKNOWN_COLUMN}\n\nColumns of DeviceProcessEvents: ProcessCommandLine, DeviceName, DeviceId, FileName, Timestamp, InitiatingProcessFileName`,
    );
  });

  test("Azure's payload produces the same shape", () => {
    const repaired = columnRepair(
      AZURE_UNKNOWN_COLUMN,
      "DeviceProcessEvents | where DeviceID == 'x'",
      TABLES,
    );

    expect(repaired).toStartWith(`${AZURE_UNKNOWN_COLUMN}\n\nColumns of DeviceProcessEvents: `);
    expect(repaired?.split(": ").at(-1)?.split(", ")).toHaveLength(DEVICE_EVENTS.columns.length);
    expect(repaired).toContain("Columns of DeviceProcessEvents: DeviceId, ");
  });

  test("the live Azure wording is recognised and repaired the same way", () => {
    const repaired = columnRepair(
      AZURE_UNKNOWN_COLUMN_LIVE,
      "DeviceProcessEvents | project Status, DeviceId",
      TABLES,
    );
    expect(repaired).toStartWith(
      `${AZURE_UNKNOWN_COLUMN_LIVE}\n\nColumns of DeviceProcessEvents: `,
    );
    expect(repaired?.split(": ").at(-1)?.split(", ")).toHaveLength(DEVICE_EVENTS.columns.length);
  });

  test("a time column the table lacks is repaired too, with every column listed", () => {
    const repaired = columnRepair(
      "Failed to resolve scalar expression named 'TimeGenerated'",
      "DeviceProcessEvents | where TimeGenerated > ago(1d)",
      TABLES,
    );
    // Plain edit distance, as D20 specifies: `FileName` is nearer `TimeGenerated` than `Timestamp`
    // is. The list is complete, so the right column is always in it; AC22's replay measures where.
    expect(repaired).toContain("\n\nColumns of DeviceProcessEvents: FileName, Timestamp, ");
  });

  test("a one-line `let x = …; T | …` query gets T's columns", () => {
    expect(
      columnRepair(
        DEFENDER_UNKNOWN_COLUMN,
        "let since = ago(1d); DeviceProcessEvents | where Timestamp > since | project ProcessCommandline",
        TABLES,
      ),
    ).toContain("Columns of DeviceProcessEvents: ");
  });

  test("no list when the leading table cannot be identified", () => {
    expect(
      columnRepair(
        DEFENDER_UNKNOWN_COLUMN,
        "union DeviceProcessEvents, DeviceEvents | project ProcessCommandline",
        TABLES,
      ),
    ).toBeUndefined();
  });

  test("no list when the unresolved name is not an identifier", () => {
    expect(
      columnRepair(
        AZURE_COUNT_CALL,
        "DeviceProcessEvents | summarize count() | order by count() desc",
        TABLES,
      ),
    ).toBeUndefined();
  });

  test("no list for an unknown table, nor for a table the schema does not hold", () => {
    const unknownTable =
      "'take' operator: Failed to resolve table or column expression named 'DeviceInfo'. Fix semantic errors in your query.";
    expect(columnRepair(unknownTable, "DeviceInfo | take 1", TABLES)).toBeUndefined();
    expect(
      columnRepair(DEFENDER_UNKNOWN_COLUMN, "DeviceEvents | project ProcessCommandline", TABLES),
    ).toBeUndefined();
  });

  test("other failures are left alone", () => {
    expect(columnRepair("Syntax error: unexpected token", "DeviceProcessEvents |", TABLES)).toBe(
      undefined,
    );
  });
});

function failingTool(error: Error) {
  const client = {
    query: async () => {
      throw error;
    },
  } as unknown as SecurityDataSource;
  return createQuerySecurityDataTool(
    {
      primaryId: "fixture",
      sources: new Map([["fixture", { client, profile: TEST_SOURCE_PROFILE, tables: TABLES }]]),
    },
    "Query.",
    "KQL.",
  );
}

describe("query_security_data applies the repair and nothing else", () => {
  test("a repaired error keeps the connector error as its cause", async () => {
    const original = new SentinelApiError("query_error", 400, DEFENDER_UNKNOWN_COLUMN);
    const thrown = await failingTool(original)
      .execute("call", {
        query: "DeviceProcessEvents | project ProcessCommandline",
        purpose: "test",
      })
      .catch((caught: unknown) => caught);

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toStartWith(`${DEFENDER_UNKNOWN_COLUMN}\n\nColumns of `);
    expect((thrown as Error).cause).toBe(original);
  });

  test("an error with nothing to append is rethrown as the very same object", async () => {
    const original = new SentinelApiError("rate_limited", 429, "Too many requests");
    const thrown = await failingTool(original)
      .execute("call", { query: "DeviceProcessEvents | take 1", purpose: "test" })
      .catch((caught: unknown) => caught);

    expect(thrown).toBe(original);
  });
});
