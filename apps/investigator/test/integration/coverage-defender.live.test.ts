import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

import { securitySourceConfigSetFromEnv } from "@soc/sentinel-client";

/**
 * PRD-13 AC7 — schema coverage against a real Defender tenant, with a real model.
 *
 * Two investigations run in one process over one source set, as a watch loop runs them, with the
 * flag on. The alerts are the two oldest the tenant holds beyond its 30-day retention (§12 A3), so
 * each turn 0 also carries D21's notice. Nothing is named for one tenant: the candidates are the
 * connector's own, and "resolved" is whatever this tenant's inventory answers.
 *
 * Gated twice, because it spends model tokens as well as hunting quota: `DEFENDER_LIVE_TEST=true`
 * and `INVESTIGATOR_LIVE_RUN_TEST=true`, with the `DEFENDER_*` group and the model key in `.env`.
 * Advanced hunting is read-only. Artifacts and traces go under `.data/` (PRD-8 D10).
 *
 *   DEFENDER_LIVE_TEST=true INVESTIGATOR_LIVE_RUN_TEST=true \
 *     bun test apps/investigator/test/integration/coverage-defender.live.test.ts
 */
setDefaultTimeout(30 * 60_000);

const RETENTION_MS = 30 * 86_400_000;
const enabled =
  process.env["DEFENDER_LIVE_TEST"] === "true" &&
  process.env["INVESTIGATOR_LIVE_RUN_TEST"] === "true" &&
  process.env["DEFENDER_CLIENT_SECRET"] !== undefined;

if (!enabled) {
  console.info(
    "[coverage-defender] live run skipped — set DEFENDER_LIVE_TEST=true, INVESTIGATOR_LIVE_RUN_TEST=true and the DEFENDER_* group.",
  );
}

/** Counts the hunting requests that are inventory calls (`getschema` unions). */
function countInventoryCalls(): { count: () => number; restore: () => void } {
  const original = globalThis.fetch;
  let inventory = 0;
  globalThis.fetch = Object.assign(
    (input: string | Request | URL, init?: RequestInit) => {
      if (typeof init?.body === "string" && init.body.includes("getschema")) inventory += 1;
      return original(input, init);
    },
    { preconnect: original.preconnect.bind(original) },
  );
  return {
    count: () => inventory,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function turnZero(tracePath: string): Promise<string> {
  return Bun.file(tracePath)
    .text()
    .then((text) => {
      for (const line of text.split("\n")) {
        if (line === "") continue;
        const event = JSON.parse(line) as {
          type: string;
          message?: { role: string; content: { type: string; text?: string }[] };
        };
        if (event.type === "message_start" && event.message?.role === "user") {
          return event.message.content.map((part) => part.text ?? "").join("");
        }
      }
      throw new Error(`no turn 0 in ${tracePath}`);
    });
}

describe.skipIf(!enabled)("PRD-13 AC7 — coverage on the live Defender tenant", () => {
  const counter = enabled ? countInventoryCalls() : undefined;
  afterAll(() => counter?.restore());

  test("two aged alerts in one process: not-queryable tables named, applied, one inventory call", async () => {
    // Imported here so the gate above decides before `env.ts` validates the environment.
    const { env } = await import("../../src/env.ts");
    const { createSecuritySources } = await import("../../src/source-profile.ts");
    const { executeRun } = await import("../../src/execute-run.ts");
    const { BraveSearchClient } = await import("../../src/clients/brave.ts");
    const { HttpWebFetchClient } = await import("../../src/clients/fetch.ts");

    // Defender alone, whatever `.env` selects, with a year's window so the listing reaches alerts
    // past retention; the runs themselves are by id.
    const sourceConfig = securitySourceConfigSetFromEnv({
      ...env,
      SECURITY_SOURCES: "defender",
      PRIMARY_ALERT_SOURCE: "defender",
      DEFENDER_ALERT_WINDOW: "P365D",
    });
    const securitySources = createSecuritySources(sourceConfig);
    const client = securitySources.primary.client;

    const aged = (await client.listAlerts())
      .filter((alert) => {
        const created = alert.timeGenerated === undefined ? NaN : Date.parse(alert.timeGenerated);
        return Date.now() - created > RETENTION_MS;
      })
      .toSorted((a, b) => Date.parse(a.timeGenerated ?? "") - Date.parse(b.timeGenerated ?? ""))
      .slice(0, 2);
    expect(aged).toHaveLength(2);

    const root = join(import.meta.dir, "../../../../.data/runs-prd13-ac7");
    const config = {
      provider: env.INVESTIGATOR_PROVIDER,
      modelId: env.INVESTIGATOR_MODEL,
      thinkingLevel: env.INVESTIGATOR_THINKING_LEVEL,
      maxTurns: env.INVESTIGATOR_MAX_TURNS,
      timeoutMs: env.INVESTIGATOR_TIMEOUT_MS,
      resultMaxChars: env.INVESTIGATOR_RESULT_MAX_CHARS,
      schemaCoverage: { enabled: true },
      webSearchConfigured: env.BRAVE_API_KEY !== undefined,
      runsDir: root,
      trace: true,
      traceDir: join(root, "traces"),
      traceStream: false,
    };

    const runs = [];
    for (const alert of aged) {
      const runId = Bun.randomUUIDv7();
      // In turn on purpose: the second must find the first one's cached inventory.
      // eslint-disable-next-line no-await-in-loop
      const run = await executeRun(
        config,
        {
          securitySources,
          // As the CLI builds them, so the runs are the CLI's runs.
          webSearch: new BraveSearchClient({
            apiKey: env.BRAVE_API_KEY ?? "",
            timeoutMs: env.BRAVE_TIMEOUT_MS,
            count: env.BRAVE_RESULT_COUNT,
          }),
          webFetch: new HttpWebFetchClient({ timeoutMs: env.WEB_FETCH_TIMEOUT_MS }),
        },
        { runId, alertId: alert.id, log: (line) => console.info(line) },
      );
      runs.push({ run, trace: join(config.traceDir, `${runId}-${alert.id}.jsonl`) });
    }
    const inventoryCalls = counter?.count();

    // The tenant's answer, from the same cached client the runs used.
    const resolved = new Set((await client.getSchema()).tables.map((table) => table.name));
    const coverage = await client.getCoverage?.();
    if (coverage === undefined) throw new Error("the Defender connector reports coverage");
    const candidates = Object.keys(coverage.tables);
    const unresolved = candidates.filter((name) => !resolved.has(name));

    for (const { run, trace } of runs) {
      const result = run.results[0];
      expect(result?.status).toBe("completed");
      const record = result?.schemaCoverage?.["defender"];
      expect(record?.outcome).toBe("applied");
      expect(record?.inaccessible).toBe(unresolved.length);
      expect(record?.retentionNotice).toBe(true);

      // eslint-disable-next-line no-await-in-loop
      const text = await turnZero(trace);
      const line = text.split("\n").find((l) => l.startsWith("Not queryable in this tenant: "));
      const named = new Set(
        (line ?? "").slice("Not queryable in this tenant: ".length).split(", ").filter(Boolean),
      );
      // Every candidate that did not resolve is named; no resolved table is.
      expect([...named].toSorted()).toEqual(unresolved.toSorted());
      for (const name of resolved) expect(named.has(name)).toBe(false);

      console.info(
        `[AC7] ${result?.alertId}: ${JSON.stringify(record)}; ${resolved.size} resolved, ${unresolved.length} not queryable; trace ${trace}`,
      );
    }

    // Two investigations, one inventory between them (D12's six-hour cache).
    expect(inventoryCalls).toBe(1);
  });
});
