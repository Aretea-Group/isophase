import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import {
  COVERAGE_FAILURE_BACKOFF_MS,
  EMPTY_CHECK_TTL_MS,
  INVENTORY_TTL_MS,
  TtlCache,
} from "../src/coverage-cache.ts";
import { DefenderClient, SentinelApiClient } from "../src/index.ts";

/**
 * PRD-13 AC13 — coverage caching (D12, D13) and the empty-check legs (D8), against local HTTP
 * servers standing in for Graph and Mock Sentinel. The clock is `setSystemTime`.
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

    await client.getCoverage();
    await client.getSchema();
    await client.getCoverage();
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
    await client.getCoverage();
    await client.getCoverage("P30D");
    expect(paths.toSorted()).toEqual(["/coverage", "/coverage?pruneAfter=P30D", "/schema"]);

    setSystemTime(new Date(START.getTime() + EMPTY_CHECK_TTL_MS + 1));
    await client.getCoverage();
    await client.getSchema();
    expect(paths.filter((path) => path === "/coverage")).toHaveLength(2);
    expect(paths.filter((path) => path === "/schema")).toHaveLength(1);
  });
});
