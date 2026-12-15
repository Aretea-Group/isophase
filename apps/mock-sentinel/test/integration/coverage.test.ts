import { beforeAll, describe, expect, test } from "bun:test";

import { CoverageResponse } from "@soc/contracts";

import { createApp } from "../../src/app.ts";
import { ConfigSchema } from "../../src/config.ts";
import { KustoClient } from "../../src/kusto/client.ts";
import { bootstrap } from "../../src/telemetry/bootstrap.ts";

/**
 * PRD-13 AC5 — `GET /coverage` computed inside the Kusto Emulator, over the lab plus tables this
 * test creates in its own database: one empty, one holding rows but no datetime column.
 *
 *   bun run infra:up
 */
const endpoint = Bun.env["KUSTO_ENDPOINT"] ?? "http://localhost:8080";
const database = "SentinelLabCoverage";
const kusto = new KustoClient({ endpoint, timeoutMs: 60_000 });
const config = ConfigSchema.parse({ KUSTO_DATABASE: database, QUERY_MAX_ROWS: "500" });

const reachable = await kusto.isReachable();
if (!reachable) {
  console.warn(`[integration] skipping coverage: no Kusto Emulator at ${endpoint}.`);
}

describe.skipIf(!reachable)("PRD-13 AC5 — Mock Sentinel coverage over the Kusto Emulator", () => {
  const app = createApp({ config, kusto });
  let labTables: string[] = [];
  let withoutDatetime: string[] = [];

  beforeAll(async () => {
    await bootstrap({ client: kusto, database, reset: true });
    const schema = (await (await app.request("/schema")).json()) as {
      tables: { name: string; columns: { type: string }[] }[];
    };
    labTables = schema.tables.map((table) => table.name);
    withoutDatetime = schema.tables
      .filter((table) => !table.columns.some((column) => column.type === "datetime"))
      .map((table) => table.name);
    await kusto.mgmt(
      ".create table CoverageEmpty_CL (TimeGenerated: datetime, Value: string)",
      database,
    );
    await kusto.mgmt('.set-or-append CoverageNoTime_CL <| print Value = "row"', database);
  }, 300_000);

  async function coverage(pruneAfter?: string) {
    const path = pruneAfter === undefined ? "/coverage" : `/coverage?pruneAfter=${pruneAfter}`;
    const response = await app.request(path);
    expect(response.status).toBe(200);
    return CoverageResponse.parse(await response.json()).tables;
  }

  test("Given no threshold, Then the empty table is empty, every lab table available, and _CorpusManifest nowhere", async () => {
    const tables = await coverage();

    expect(tables["CoverageEmpty_CL"]).toBe("empty");
    expect(tables["CoverageNoTime_CL"]).toBe("available");
    expect(labTables.length).toBeGreaterThan(20);
    for (const table of labTables)
      expect({ table, state: tables[table] }).toEqual({ table, state: "available" });
    expect(Object.keys(tables).some((name) => name.startsWith("_"))).toBe(false);
    expect(JSON.stringify(tables)).not.toContain("_CorpusManifest");
  });

  test("Given a threshold shorter than a lab table's age, Then that table is empty; a table with no datetime column stays available", async () => {
    // The oldest lab table, by the age of its newest row.
    const ages = await kusto.query(
      database,
      `union withsource=T ${labTables.map((name) => `['${name}']`).join(", ")} ` +
        "| where isnotnull(TimeGenerated) | summarize newest = max(TimeGenerated) by T " +
        "| extend ageDays = datetime_diff('day', now(), newest) | top 1 by ageDays desc",
    );
    const [table, , ageDays] = ages.rows[0] as [string, string, number];
    expect(ageDays).toBeGreaterThan(2);
    const threshold = `P${Math.floor(ageDays / 2)}D`;

    const tables = await coverage(threshold);

    expect({ table, state: tables[table] }).toEqual({ table, state: "empty" });
    expect(tables["CoverageNoTime_CL"]).toBe("available");
    // The lab's own tables without a datetime column are never pruned by age either.
    expect(withoutDatetime.length).toBeGreaterThan(0);
    for (const name of withoutDatetime) {
      expect({ name, state: tables[name] }).toEqual({ name, state: "available" });
    }
  });

  test("a threshold that is not an ISO 8601 duration is refused", async () => {
    const response = await app.request("/coverage?pruneAfter=P1Y");
    expect(response.status).toBe(400);
  });
});
