import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import {
  COVERAGE_FAILURE_BACKOFF_MS,
  EMPTY_CHECK_TTL_MS,
  INVENTORY_TTL_MS,
  TtlCache,
} from "../src/coverage-cache.ts";
import { AzureSentinelClient, DefenderClient, SentinelApiClient } from "../src/index.ts";

/**
 * PRD-13 AC13 — coverage caching (D12, D13) and the empty-check legs (D8), against local HTTP
 * servers standing in for Graph, Azure Monitor and Mock Sentinel. The clock is `setSystemTime`.
 */

const START = new Date("2026-12-15T12:00:00Z");
const credential = {
  getToken: async () => ({ token: "t", expiresOnTimestamp: Date.now() + 86_400_000 }),
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  setSystemTime();
});

interface Hunt {
  query: string;
}

/** A Graph stand-in: `getschema` unions and `take 1 | count` unions, answered by the test. */
function graph(answer: {
  schema: () => Record<string, string[]>;
  counts: () => Record<string, number> | "fail";
}): { client: DefenderClient; hunts: Hunt[] } {
  const hunts: Hunt[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = (await request.json()) as { Query: string };
      hunts.push({ query: body.Query });
      if (body.Query.includes("getschema")) {
        const results = Object.entries(answer.schema()).flatMap(([table, columns]) =>
          columns.map((name, ordinal) => ({
            SourceTable: table,
            ColumnName: name,
            ColumnType: "string",
            ColumnOrdinal: ordinal,
          })),
        );
        return Response.json({ schema: [], results });
      }
      const counts = answer.counts();
      if (counts === "fail") {
        return Response.json(
          { error: { code: "TooManyRequests", message: "Too many requests" } },
          { status: 429 },
        );
      }
      return Response.json({
        schema: [],
        results: Object.entries(counts).map(([Table, Count]) => ({ Table, Count })),
      });
    },
  });
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (input: string | Request | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return original(url.replace("https://graph.microsoft.com/v1.0", server.url.origin), init);
    },
    { preconnect: original.preconnect.bind(original) },
  );
  cleanups.push(() => {
    globalThis.fetch = original;
    server.stop();
  });
  return { client: new DefenderClient({ credential }), hunts };
}

describe("PRD-13 AC13 — the cache itself", () => {
  test("concurrent callers share one request", async () => {
    let calls = 0;
    const cache = new TtlCache<number>({ ttlMs: 1_000 });
    const load = async () => {
      calls += 1;
      await Bun.sleep(5);
      return calls;
    };
    const values = await Promise.all([cache.get("k", load), cache.get("k", load)]);
    expect(values).toEqual([1, 1]);
    expect(calls).toBe(1);
  });

  test("a failure is not cached, and with a backoff it is not re-issued until the backoff ends", async () => {
    setSystemTime(START);
    let calls = 0;
    const cache = new TtlCache<number>({ ttlMs: 60_000, failureBackoffMs: 300_000 });
    const failing = async (): Promise<number> => {
      calls += 1;
      throw new Error("429");
    };
    await expect(cache.get("k", failing)).rejects.toThrow("429");
    setSystemTime(new Date(START.getTime() + 299_000));
    await expect(cache.get("k", failing)).rejects.toThrow("429");
    expect(calls).toBe(1);
    setSystemTime(new Date(START.getTime() + 300_001));
    expect(await cache.get("k", async () => 7)).toBe(7);
  });

  test("the lifetimes are the PRD's", () => {
    expect(INVENTORY_TTL_MS).toBe(6 * 3_600_000);
    expect(EMPTY_CHECK_TTL_MS).toBe(3_600_000);
    expect(COVERAGE_FAILURE_BACKOFF_MS).toBe(300_000);
  });
});

describe("PRD-13 AC13 — Defender coverage", () => {
  test("Given cached coverage, When each lifetime passes, Then the next request refetches that call only", async () => {
    setSystemTime(START);
    const { client, hunts } = graph({
      schema: () => ({ DeviceEvents: ["Timestamp", "DeviceName"], AlertInfo: ["Timestamp"] }),
      counts: () => ({ DeviceEvents: 0, AlertInfo: 3 }),
    });
    const kinds = () => hunts.map((hunt) => (hunt.query.includes("getschema") ? "inv" : "empty"));

    expect((await client.getCoverage()).cache).toEqual({ inventory: "miss", emptyCheck: "miss" });
    await client.getSchema();
    expect((await client.getCoverage()).cache).toEqual({ inventory: "hit", emptyCheck: "hit" });
    expect(kinds()).toEqual(["inv", "empty"]);

    setSystemTime(new Date(START.getTime() + EMPTY_CHECK_TTL_MS + 1));
    await client.getCoverage();
    expect(kinds()).toEqual(["inv", "empty", "empty"]);

    setSystemTime(new Date(START.getTime() + INVENTORY_TTL_MS + 1));
    await client.getCoverage();
    expect(kinds()).toEqual(["inv", "empty", "empty", "inv", "empty"]);
  });

  test("inventory and inaccessible come from the same response", async () => {
    setSystemTime(START);
    let schemaCalls = 0;
    const { client } = graph({
      schema: (): Record<string, string[]> => {
        schemaCalls += 1;
        // The second inventory resolves a table the first did not: coverage must not mix them.
        return schemaCalls === 1
          ? { AlertInfo: ["Timestamp"] }
          : { AlertInfo: ["Timestamp"], EmailEvents: ["Timestamp"] };
      },
      counts: () => ({ AlertInfo: 1, EmailEvents: 1 }),
    });

    const first = await client.getCoverage();
    expect(first.tables["EmailEvents"]).toBe("inaccessible");
    expect((await client.getSchema()).tables.map((table) => table.name)).toEqual(["AlertInfo"]);

    setSystemTime(new Date(START.getTime() + INVENTORY_TTL_MS + 1));
    const second = await client.getCoverage();
    expect(second.tables["EmailEvents"]).toBe("available");
    expect((await client.getSchema()).tables.map((table) => table.name)).toEqual([
      "AlertInfo",
      "EmailEvents",
    ]);
  });

  test("a missing leg leaves its table available, and a leg reporting 0 makes it empty", async () => {
    setSystemTime(START);
    const { client } = graph({
      schema: () => ({
        AlertInfo: ["Timestamp"],
        DeviceEvents: ["Timestamp"],
        IdentityInfo: ["Timestamp"],
      }),
      // `isfuzzy` dropped IdentityInfo's leg.
      counts: () => ({ AlertInfo: 2, DeviceEvents: 0 }),
    });

    const coverage = await client.getCoverage();

    expect(coverage.tables["AlertInfo"]).toBe("available");
    expect(coverage.tables["DeviceEvents"]).toBe("empty");
    expect(coverage.tables["IdentityInfo"]).toBe("available");
    // Every candidate the union did not resolve is inaccessible; no resolved one is.
    expect(coverage.tables["AADSignInEventsBeta"]).toBe("inaccessible");
    expect(
      Object.entries(coverage.tables).filter(([, state]) => state === "inaccessible"),
    ).toHaveLength(38);
  });

  test("by default the legs carry no time filter; a threshold filters only tables with Timestamp", async () => {
    setSystemTime(START);
    const { client, hunts } = graph({
      schema: () => ({ AlertInfo: ["Timestamp"], ExposureGraphNodes: ["NodeId"] }),
      counts: () => ({ AlertInfo: 1, ExposureGraphNodes: 1 }),
    });

    await client.getCoverage();
    await client.getCoverage("P7D");

    const [plain, aged] = hunts.filter((hunt) => !hunt.query.includes("getschema"));
    expect(plain?.query).toBe(
      'union isfuzzy=true (AlertInfo | take 1 | count | extend Table = "AlertInfo"), (ExposureGraphNodes | take 1 | count | extend Table = "ExposureGraphNodes") | project Table, Count',
    );
    expect(aged?.query).toContain("(AlertInfo | where Timestamp > ago(604800s) | take 1 | count");
    expect(aged?.query).toContain("(ExposureGraphNodes | take 1 | count");
  });

  test("a threshold beyond retention is capped at 30 days", async () => {
    setSystemTime(START);
    const { client, hunts } = graph({
      schema: () => ({ AlertInfo: ["Timestamp"] }),
      counts: () => ({ AlertInfo: 1 }),
    });
    await client.getCoverage("P90D");
    expect(hunts.at(-1)?.query).toContain(`ago(${30 * 86_400}s)`);
  });

  test("a failed empty check is not cached and not re-issued for five minutes", async () => {
    setSystemTime(START);
    let fail = true;
    const { client, hunts } = graph({
      schema: () => ({ AlertInfo: ["Timestamp"] }),
      counts: () => (fail ? "fail" : { AlertInfo: 1 }),
    });
    const emptyChecks = () => hunts.filter((hunt) => !hunt.query.includes("getschema")).length;

    await expect(client.getCoverage()).rejects.toThrow();
    await expect(client.getCoverage()).rejects.toThrow();
    expect(emptyChecks()).toBe(1);

    fail = false;
    setSystemTime(new Date(START.getTime() + COVERAGE_FAILURE_BACKOFF_MS + 1));
    expect((await client.getCoverage()).tables["AlertInfo"]).toBe("available");
    expect(emptyChecks()).toBe(2);
  });
});

describe("PRD-13 AC13 — Mock Sentinel coverage and schema", () => {
  test("schema and coverage are each fetched once inside their lifetimes, keyed by threshold", async () => {
    setSystemTime(START);
    const paths: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        paths.push(`${url.pathname}${url.search}`);
        if (url.pathname === "/schema") {
          return Response.json({ database: "Lab", tables: [{ name: "T", columns: [] }] });
        }
        return Response.json({ tables: { T: "available" } });
      },
    });
    cleanups.push(() => server.stop());
    const client = new SentinelApiClient({ baseUrl: server.url.origin });

    await Promise.all([client.getSchema(), client.getSchema(), client.getCoverage()]);
    expect((await client.getCoverage()).cache).toEqual({ emptyCheck: "hit" });
    await client.getCoverage("P30D");
    expect(paths.toSorted()).toEqual(["/coverage", "/coverage?pruneAfter=P30D", "/schema"]);

    setSystemTime(new Date(START.getTime() + EMPTY_CHECK_TTL_MS + 1));
    await client.getCoverage();
    await client.getSchema();
    expect(paths.filter((path) => path === "/coverage")).toHaveLength(2);
    expect(paths.filter((path) => path === "/schema")).toHaveLength(1);
  });
});

/** An Azure Monitor stand-in: `/metadata`, the `Usage` query and `take 1 | count` batches. */
function azureMonitor(answer: {
  tables: { name: string; timespanColumn?: string }[];
  usage: () => string[] | "fail";
  /**
   * A leg's count, `undefined` to drop it as `isfuzzy` would, "fail" to fail its whole batch, or
   * "partial" to answer 200 with the other legs' rows and an error beside them.
   */
  count: (table: string) => number | undefined | "fail" | "partial";
}): { client: AzureSentinelClient; queries: string[]; metadataCalls: () => number } {
  const queries: string[] = [];
  let metadataCalls = 0;
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (new URL(request.url).pathname.endsWith("/metadata")) {
        metadataCalls += 1;
        return Response.json({
          tables: answer.tables.map((table) => ({ ...table, columns: [] })),
          workspaces: [{ id: "ws", name: "ws", resourceId: "/ws" }],
        });
      }
      const { query } = (await request.json()) as { query: string };
      queries.push(query);
      const failure = Response.json(
        { error: { code: "TooManyRequests", message: "Too many requests" } },
        { status: 429 },
      );
      if (query.startsWith("Usage")) {
        const usage = answer.usage();
        if (usage === "fail") return failure;
        return Response.json({
          tables: [
            {
              name: "PrimaryResult",
              columns: [{ name: "DataType", type: "string" }],
              rows: usage.map((name) => [name]),
            },
          ],
        });
      }
      const legs = [...query.matchAll(/extend Table = "(\w+)"/g)].map((match) => match[1] ?? "");
      const counts = legs.map((table) => [table, answer.count(table)] as const);
      if (counts.some(([, count]) => count === "fail")) return failure;
      const partial = counts.some(([, count]) => count === "partial");
      return Response.json({
        ...(partial ? { error: { code: "PartialError", message: "Some legs failed" } } : {}),
        tables: [
          {
            name: "PrimaryResult",
            columns: [
              { name: "Table", type: "string" },
              { name: "Count", type: "long" },
            ],
            rows: counts.flatMap(([table, count]) =>
              typeof count === "number" ? [[table, count]] : [],
            ),
          },
        ],
      });
    },
  });
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (input: string | Request | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return original(url.replace("https://api.loganalytics.azure.com", server.url.origin), init);
    },
    { preconnect: original.preconnect.bind(original) },
  );
  cleanups.push(() => {
    globalThis.fetch = original;
    server.stop();
  });
  return {
    client: new AzureSentinelClient({ credential, workspaceId: "ws" }),
    queries,
    metadataCalls: () => metadataCalls,
  };
}

const confirmations = (queries: string[]) => queries.filter((query) => query.startsWith("union"));

describe("PRD-13 AC13 — Azure coverage", () => {
  test("`Usage` only proposes: its tables stay available, and a candidate is empty only when its leg reports 0", async () => {
    setSystemTime(START);
    const { client, queries } = azureMonitor({
      tables: [
        { name: "SigninLogs", timespanColumn: "TimeGenerated" },
        { name: "Usage", timespanColumn: "TimeGenerated" },
        { name: "Anomalies", timespanColumn: "TimeGenerated" },
        { name: "AzureActivity", timespanColumn: "TimeGenerated" },
        { name: "Heartbeat", timespanColumn: "TimeGenerated" },
      ],
      usage: () => ["SigninLogs"],
      // `Usage` does not name itself, though it holds rows; Heartbeat's leg was dropped.
      count: (table) =>
        new Map([
          ["Usage", 1],
          ["Anomalies", 1],
          ["AzureActivity", 0],
        ]).get(table),
    });

    const coverage = await client.getCoverage();

    expect(coverage.tables).toEqual({
      SigninLogs: "available",
      Usage: "available",
      Anomalies: "available",
      AzureActivity: "empty",
      Heartbeat: "available",
    });
    expect(queries[0]).toBe("Usage | distinct DataType");
    // SigninLogs, which `Usage` names, gets no leg; every other table does, time-unbounded.
    expect(confirmations(queries)).toEqual([
      'union isfuzzy=true (Usage | take 1 | count | extend Table = "Usage"), (Anomalies | take 1 | count | extend Table = "Anomalies"), (AzureActivity | take 1 | count | extend Table = "AzureActivity"), (Heartbeat | take 1 | count | extend Table = "Heartbeat") | project Table, Count',
    ]);
  });

  test("a threshold filters `Usage` and each leg on its timespanColumn; a table without one is never pruned by age", async () => {
    setSystemTime(START);
    const { client, queries } = azureMonitor({
      tables: [
        { name: "Anomalies", timespanColumn: "TimeGenerated" },
        { name: "Watchlist", timespanColumn: "LastUpdatedTimeUTC" },
        { name: "NoClock" },
        { name: "BadClock", timespanColumn: "Time Generated" },
      ],
      usage: () => [],
      count: () => 0,
    });

    const coverage = await client.getCoverage("P30D");

    const window = `ago(${30 * 86_400}s)`;
    expect(queries[0]).toBe(`Usage | where TimeGenerated > ${window} | distinct DataType`);
    const [confirmation] = confirmations(queries);
    expect(confirmation).toContain(`(Anomalies | where TimeGenerated > ${window} | take 1 | count`);
    expect(confirmation).toContain(
      `(Watchlist | where LastUpdatedTimeUTC > ${window} | take 1 | count`,
    );
    // No usable time column: the unbounded leg, so only "no rows at all" can prune it.
    expect(confirmation).toContain('(NoClock | take 1 | count | extend Table = "NoClock")');
    expect(confirmation).toContain('(BadClock | take 1 | count | extend Table = "BadClock")');
    expect(Object.values(coverage.tables)).toEqual(["empty", "empty", "empty", "empty"]);
  });

  test("candidates go in batches of 200; a failed batch leaves its own tables available", async () => {
    setSystemTime(START);
    const names = Array.from({ length: 450 }, (_, index) => `T${index}`);
    const { client, queries } = azureMonitor({
      tables: [...names.map((name) => ({ name })), { name: "Bad-Name" }],
      usage: () => [],
      // The second batch (T200–T399) fails; every answered leg reports 0.
      count: (table) =>
        Number(table.slice(1)) >= 200 && Number(table.slice(1)) < 400 ? "fail" : 0,
    });

    const coverage = await client.getCoverage();

    expect(confirmations(queries)).toHaveLength(3);
    expect(coverage.tables["T0"]).toBe("empty");
    expect(coverage.tables["T250"]).toBe("available");
    expect(coverage.tables["T449"]).toBe("empty");
    // A name that fails the identifier check is never interpolated, and stays available.
    expect(queries.some((query) => query.includes("Bad-Name"))).toBe(false);
    expect(coverage.tables["Bad-Name"]).toBe("available");
  });

  test("a 200 carrying an error is a failed batch: even its legs that reported 0 stay available", async () => {
    setSystemTime(START);
    const names = Array.from({ length: 250 }, (_, index) => `T${index}`);
    const { client } = azureMonitor({
      tables: names.map((name) => ({ name })),
      usage: () => [],
      // The first batch (T0–T199) answers 200 with a partial error; the second is clean.
      count: (table) => (table === "T5" ? "partial" : 0),
    });

    const coverage = await client.getCoverage();

    expect(coverage.tables["T0"]).toBe("available");
    expect(coverage.tables["T199"]).toBe("available");
    expect(coverage.tables["T200"]).toBe("empty");
  });

  test("when every batch fails, coverage fails, is not cached, and is not re-issued for five minutes", async () => {
    setSystemTime(START);
    let fail = true;
    const { client, queries } = azureMonitor({
      tables: [{ name: "Anomalies", timespanColumn: "TimeGenerated" }],
      usage: () => [],
      count: () => (fail ? "fail" : 1),
    });

    await expect(client.getCoverage()).rejects.toThrow();
    await expect(client.getCoverage()).rejects.toThrow();
    expect(confirmations(queries)).toHaveLength(1);

    fail = false;
    setSystemTime(new Date(START.getTime() + COVERAGE_FAILURE_BACKOFF_MS + 1));
    expect((await client.getCoverage()).tables["Anomalies"]).toBe("available");
    expect(confirmations(queries)).toHaveLength(2);
  });

  test("a failed `Usage` query fails coverage without issuing a confirmation", async () => {
    setSystemTime(START);
    const { client, queries } = azureMonitor({
      tables: [{ name: "Anomalies", timespanColumn: "TimeGenerated" }],
      usage: () => "fail",
      count: () => 0,
    });
    await expect(client.getCoverage()).rejects.toThrow();
    expect(confirmations(queries)).toHaveLength(0);
  });

  test("Given cached coverage, When each lifetime passes, Then the next request refetches that call only", async () => {
    setSystemTime(START);
    const { client, queries, metadataCalls } = azureMonitor({
      tables: [{ name: "Anomalies", timespanColumn: "TimeGenerated" }],
      usage: () => [],
      count: () => 0,
    });
    const usageCalls = () => queries.filter((query) => query.startsWith("Usage")).length;

    const [cold] = await Promise.all([
      client.getCoverage(),
      client.getCoverage(),
      client.getSchema(),
    ]);
    expect(cold.cache).toEqual({ inventory: "miss", emptyCheck: "miss" });
    expect((await client.getCoverage()).cache).toEqual({ inventory: "hit", emptyCheck: "hit" });
    expect((await client.getCoverage("P30D")).cache).toEqual({
      inventory: "hit",
      emptyCheck: "miss",
    });
    expect([metadataCalls(), usageCalls()]).toEqual([1, 2]);

    setSystemTime(new Date(START.getTime() + EMPTY_CHECK_TTL_MS + 1));
    expect((await client.getCoverage()).cache).toEqual({ inventory: "hit", emptyCheck: "miss" });
    expect([metadataCalls(), usageCalls()]).toEqual([1, 3]);

    setSystemTime(new Date(START.getTime() + INVENTORY_TTL_MS + 1));
    await client.getCoverage();
    expect([metadataCalls(), usageCalls()]).toEqual([2, 4]);
  });

  test("a malformed threshold is refused before any request", async () => {
    const { client, queries, metadataCalls } = azureMonitor({
      tables: [],
      usage: () => [],
      count: () => 0,
    });
    await expect(client.getCoverage("P1M")).rejects.toThrow(/ISO 8601 duration/);
    expect([metadataCalls(), queries.length]).toEqual([0, 0]);
  });
});
