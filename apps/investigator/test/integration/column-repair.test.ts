import { describe, expect, test } from "bun:test";

import { SentinelApiClient } from "@soc/sentinel-client";

import { createQuerySecurityDataTool } from "../../src/tools/query-security-data.ts";
import { TEST_SOURCE_PROFILE } from "../fixtures/source.ts";

/**
 * PRD-13 AC20 against the Kusto Emulator: the engine's own unknown-column message, unedited, then
 * the leading table's real columns from the schema Mock Sentinel reports.
 *
 * Requires a running Mock Sentinel backed by a bootstrapped Kusto Emulator:
 *   bun run infra:up && bun run data:bootstrap && bun run dev:mock-sentinel
 */
const baseUrl = Bun.env["SENTINEL_BASE_URL"] ?? "http://localhost:8787";
const client = new SentinelApiClient({ baseUrl, timeoutMs: 60_000 });

const reachable = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) })
  .then((res) => res.ok)
  .catch(() => false);
if (!reachable) {
  console.warn(`[integration] skipping column repair: no Mock Sentinel at ${baseUrl}.`);
}

const TABLE = "AuditLogsHunting_CL";

describe.skipIf(!reachable)("PRD-13 AC20 — the column repair over the Kusto Emulator", async () => {
  const schema = reachable ? await client.getSchema() : { tables: [] };
  const tables = new Map(schema.tables.map((table) => [table.name, table]));
  const tool = createQuerySecurityDataTool(
    {
      primaryId: "sentinel",
      sources: new Map([["sentinel", { client, profile: TEST_SOURCE_PROFILE, tables }]]),
    },
    "Query.",
    "KQL.",
  );

  async function failure(query: string): Promise<{ repaired: string; engine: string }> {
    const engine = await client.query(query).then(
      () => "",
      (error: unknown) => (error as Error).message,
    );
    const repaired = await tool.execute("call", { query, purpose: "test" }).then(
      () => "",
      (error: unknown) => (error as Error).message,
    );
    expect(engine).not.toBe("");
    return { repaired, engine };
  }

  test("the engine message comes first, unchanged, then every column, closest first", async () => {
    const { repaired, engine } = await failure(`${TABLE} | project OperationNme`);
    expect(engine).toContain("Failed to resolve");
    expect(repaired).toStartWith(`${engine}\n\nColumns of ${TABLE}: OperationName, `);
    const listed = repaired.split(`Columns of ${TABLE}: `)[1]?.split(", ") ?? [];
    expect(listed.toSorted()).toEqual(
      (tables.get(TABLE)?.columns ?? []).map((column) => column.name).toSorted(),
    );
  });

  test("a one-line `let x = …; T | …` query gets T's columns", async () => {
    const { repaired } = await failure(`let n = 5; ${TABLE} | project OperationNme | take n`);
    expect(repaired).toContain(`\n\nColumns of ${TABLE}: OperationName, `);
  });

  test("no list when the leading table cannot be identified, or the name is `count()`", async () => {
    const union = await failure(`union ${TABLE} | project OperationNme`);
    expect(union.repaired).toBe(union.engine);
    const count = await failure(`${TABLE} | summarize count() | order by count() desc`);
    expect(count.repaired).toBe(count.engine);
  });
});
