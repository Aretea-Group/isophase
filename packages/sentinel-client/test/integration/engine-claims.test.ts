import { describe, expect, test } from "bun:test";

import { SentinelApiClient, SentinelApiError } from "../../src/index.ts";

/**
 * PRD-13 AC14: every engine claim the query skills or the coverage design (D8) rely on, executed.
 *
 * A skill that tells the model `first` is rejected, or a coverage leg that assumes an empty table
 * still answers with a row, is only as true as the engine. These run through Mock Sentinel — the
 * only path to the Kusto Emulator (`AGENTS.md` §9) — over `datatable` literals, so they hold for
 * any bootstrap and need no table created for them.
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
  console.warn(`[integration] skipping engine claims: no Mock Sentinel at ${baseUrl}.`);
}

async function rejected(query: string): Promise<SentinelApiError> {
  const failure = await client.query(query).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SentinelApiError);
  return failure as SentinelApiError;
}

describe.skipIf(!reachable)("PRD-13 AC14 — engine claims behind the skills and D8", () => {
  test("`first` as a name is rejected while `FirstSeen` is accepted", async () => {
    const error = await rejected("datatable(x:long)[1, 2] | summarize first=min(x)");
    expect(error.code).toBe("query_error");
    const accepted = await client.query("datatable(x:long)[1, 2] | summarize FirstSeen=min(x)");
    expect(accepted.tables[0]?.rows).toEqual([[1]]);
  });

  test("`order by count()` is rejected while a named aggregate is accepted", async () => {
    const error = await rejected(
      "datatable(x:long)[1, 1, 2] | summarize count() by x | order by count() desc",
    );
    // Measured: the emulator answers SEM0237 ("Function 'count' cannot be invoked in current
    // context"), where Azure's captured payload says "Failed to resolve scalar expression named
    // 'count()'". Both are rejections, and D18 classifies both as `syntax`.
    expect(error.code).toBe("query_error");
    const accepted = await client.query(
      "datatable(x:long)[1, 1, 2] | summarize total=count() by x | order by total desc",
    );
    expect(accepted.tables[0]?.rows[0]).toEqual([1, 2]);
  });

  test("D8's `take 1 | count` leg answers with a row of 0 for an empty table", async () => {
    const result = await client.query(
      'datatable(x:long)[] | take 1 | count | extend Table = "Empty"',
    );
    expect(result.tables[0]?.rows).toEqual([[0, "Empty"]]);
  });

  test("`union isfuzzy=true` drops an unresolvable leg without failing", async () => {
    const result = await client.query(
      'union isfuzzy=true (datatable(x:long)[1] | take 1 | count | extend Table = "Present"), ' +
        '(NoSuchTable_PRD13 | take 1 | count | extend Table = "NoSuchTable_PRD13")',
    );
    expect(result.tables[0]?.rows).toEqual([[1, "Present"]]);
  });

  test("an aggregate without `by` over no rows returns one row of 0, not zero rows", async () => {
    const result = await client.query("datatable(x:long)[1] | where x == 2 | summarize n=count()");
    expect(result.tables[0]?.rows).toEqual([[0]]);
  });
});
