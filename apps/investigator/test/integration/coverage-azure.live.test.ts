import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

import type { SecurityAlert } from "@soc/contracts";
import { securitySourceConfigSetFromEnv, type SecurityDataSource } from "@soc/sentinel-client";

/**
 * PRD-13 AC6 and AC12 — schema coverage against a real Azure Monitor workspace, with a real model.
 *
 * One alert, three investigations in one process over one source set:
 * - **AC6**, the default run: no threshold.
 * - **AC12, applied:** `P30D`, the threshold the criterion names. The alert must be younger than it.
 * - **AC12, skipped:** a threshold shorter than the alert's age, which D10's guard must skip.
 *   §12 A5 replaced "an alert older than 30 days" with this, so the guard is proven on the alert
 *   the workspace holds instead of waiting for one to age.
 *
 * Nothing is named for one workspace. The answer key is the test's own direct `take 1` over every
 * table `/metadata` lists, time-unbounded and then filtered on `TimeGenerated`. It never reads
 * `Usage`, so it does not share the connector's candidate path.
 *
 * Gated twice, because it spends model tokens: `AZURE_SENTINEL_LIVE_TEST=true` and
 * `INVESTIGATOR_LIVE_RUN_TEST=true`, with `AZURE_LOG_ANALYTICS_WORKSPACE_ID`, an Azure identity
 * holding `Log Analytics Reader`, and the model key. Every call is a read. Artifacts and traces go
 * under `.data/` (PRD-8 D10).
 *
 *   AZURE_SENTINEL_LIVE_TEST=true INVESTIGATOR_LIVE_RUN_TEST=true \
 *     bun test apps/investigator/test/integration/coverage-azure.live.test.ts
 */
setDefaultTimeout(45 * 60_000);

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const APPLIED_THRESHOLD = "P30D";
const LEGS_PER_QUERY = 200;
const SOURCE = "sentinel";

const enabled =
  process.env["AZURE_SENTINEL_LIVE_TEST"] === "true" &&
  process.env["INVESTIGATOR_LIVE_RUN_TEST"] === "true" &&
  process.env["AZURE_LOG_ANALYTICS_WORKSPACE_ID"] !== undefined;

if (!enabled) {
  console.info(
    "[coverage-azure] live run skipped — set AZURE_SENTINEL_LIVE_TEST=true, INVESTIGATOR_LIVE_RUN_TEST=true and AZURE_LOG_ANALYTICS_WORKSPACE_ID.",
  );
}

/**
 * Each table's `take 1 | count`, optionally only over rows newer than `windowSeconds` on
 * `TimeGenerated`. Tables without that column are left out of a windowed check.
 */
async function directCounts(
  client: SecurityDataSource,
  tables: readonly { name: string; columns: readonly { name: string }[] }[],
  windowSeconds?: number,
): Promise<Map<string, number>> {
  const eligible = tables.filter(
    (table) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(table.name) &&
      (windowSeconds === undefined || table.columns.some((c) => c.name === "TimeGenerated")),
  );
  const batches = Array.from({ length: Math.ceil(eligible.length / LEGS_PER_QUERY) }, (_, i) =>
    eligible.slice(i * LEGS_PER_QUERY, (i + 1) * LEGS_PER_QUERY),
  );
  const filter =
    windowSeconds === undefined ? "" : ` | where TimeGenerated > ago(${windowSeconds}s)`;
  const answers = await Promise.all(
    batches.map((batch) =>
      client.query(
        `union isfuzzy=true ${batch
          .map((t) => `(${t.name}${filter} | take 1 | count | extend Table = "${t.name}")`)
          .join(", ")} | project Table, Count`,
      ),
    ),
  );
  const counts = new Map<string, number>();
  for (const answer of answers) {
    const table = answer.tables[0];
    if (table === undefined) continue;
    const at = (name: string) => table.columns.findIndex((column) => column.name === name);
    for (const row of table.rows) counts.set(String(row[at("Table")]), Number(row[at("Count")]));
  }
  // The answer key must be complete, or "no table with rows is pruned" proves nothing.
  expect(counts.size).toBe(eligible.length);
  return counts;
}

interface TurnZero {
  listed: string[];
  coverage: string[];
}

async function turnZero(tracePath: string): Promise<TurnZero> {
  const text = await Bun.file(tracePath).text();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const event = JSON.parse(line) as {
      type: string;
      message?: { role: string; content: { type: string; text?: string }[] };
    };
    if (event.type !== "message_start" || event.message?.role !== "user") continue;
    const body = event.message.content.map((part) => part.text ?? "").join("");
    const between = (open: string, close: string): string[] => {
      const start = body.indexOf(open);
      if (start === -1) return [];
      const end = body.indexOf(close, start);
      return body
        .slice(start + open.length, end)
        .split("\n")
        .filter((entry) => entry !== "");
    };
    return {
      listed: between(`<available_tables source="${SOURCE}">`, "</available_tables>"),
      coverage: between(`<table_coverage source="${SOURCE}">`, "</table_coverage>"),
    };
  }
  throw new Error(`no turn 0 in ${tracePath}`);
}

/** The count on turn 0's empty-tables line, by the line's fixed ending. */
function emptyCount(lines: readonly string[], suffix: string): number | undefined {
  const line = lines.find((entry) => entry.endsWith(suffix));
  return line === undefined ? undefined : Number(line.split(" ")[0]);
}

const alertTime = (alert: SecurityAlert): number =>
  Date.parse(alert.startTimeUtc ?? alert.timeGenerated ?? "");

describe.skipIf(!enabled)("PRD-13 AC6, AC12 — coverage on a live Azure workspace", () => {
  test("default, applied and skipped thresholds on one alert", async () => {
    // Imported here so the gate above decides before `env.ts` validates the environment.
    const { env } = await import("../../src/env.ts");
    const { createSecuritySources } = await import("../../src/source-profile.ts");
    const { executeRun } = await import("../../src/execute-run.ts");
    const { BraveSearchClient } = await import("../../src/clients/brave.ts");
    const { HttpWebFetchClient } = await import("../../src/clients/fetch.ts");
    const { createGetSecuritySchemaTool } = await import("../../src/tools/get-security-schema.ts");

    // The Azure workspace alone, whatever `.env` selects.
    const securitySources = createSecuritySources(
      securitySourceConfigSetFromEnv({
        ...env,
        SECURITY_SOURCES: SOURCE,
        PRIMARY_ALERT_SOURCE: SOURCE,
        SENTINEL_CONNECTOR: "azure",
      }),
    );
    const { client, profile } = securitySources.primary;

    // The newest alert the applied threshold can apply to, old enough for a shorter one to skip.
    const now = Date.now();
    const alert = (await client.listAlerts())
      .filter((candidate) => {
        const age = now - alertTime(candidate);
        return age > 2 * HOUR_MS && age < 30 * DAY_MS;
      })
      .toSorted((a, b) => alertTime(b) - alertTime(a))[0];
    if (alert === undefined) {
      throw new Error("the workspace needs an alert between 2 hours and 30 days old");
    }
    const ageMs = now - alertTime(alert);
    const skippedThreshold = `PT${Math.max(1, Math.floor(ageMs / HOUR_MS / 2))}H`;

    // The answer key.
    const schema = await client.getSchema();
    const anyAge = await directCounts(client, schema.tables);
    const recent = await directCounts(client, schema.tables, 30 * 86_400);
    const holdsRows = new Set([...anyAge].filter(([, count]) => count > 0).map(([name]) => name));
    const stale = [...holdsRows].filter((name) => recent.get(name) === 0);
    console.info(
      `[AC6/AC12] alert ${alert.id}, ${(ageMs / DAY_MS).toFixed(1)} days old; ${schema.tables.length} tables, ${holdsRows.size} hold rows, ${stale.length} none newer than 30 days (${stale.join(", ")}); skipped threshold ${skippedThreshold}`,
    );
    // AC12 needs a table the applied threshold should prune.
    expect(stale.length).toBeGreaterThan(0);

    const root = join(import.meta.dir, "../../../../.data/runs-prd13-ac6-ac12");
    const investigate = async (pruneAfter: string | undefined) => {
      const runId = Bun.randomUUIDv7();
      const config = {
        provider: env.INVESTIGATOR_PROVIDER,
        modelId: env.INVESTIGATOR_MODEL,
        thinkingLevel: env.INVESTIGATOR_THINKING_LEVEL,
        maxTurns: env.INVESTIGATOR_MAX_TURNS,
        timeoutMs: env.INVESTIGATOR_TIMEOUT_MS,
        resultMaxChars: env.INVESTIGATOR_RESULT_MAX_CHARS,
        schemaCoverage: { enabled: true, ...(pruneAfter === undefined ? {} : { pruneAfter }) },
        webSearchConfigured: env.BRAVE_API_KEY !== undefined,
        runsDir: root,
        trace: true,
        traceDir: join(root, "traces"),
        traceStream: false,
      };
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
      const result = run.results[0];
      expect(result?.status).toBe("completed");
      const record = result?.schemaCoverage?.[SOURCE];
      const turn = await turnZero(join(config.traceDir, `${runId}-${alert.id}.jsonl`));
      console.info(
        `[AC6/AC12] threshold ${pruneAfter ?? "none"}: ${JSON.stringify(record)}; turn 0 lists ${turn.listed.length}; coverage: ${turn.coverage.join(" | ")}`,
      );
      return { record, turn };
    };

    // AC6 — the default run.
    const plain = await investigate(undefined);
    expect(plain.record?.outcome).toBe("applied");
    expect(plain.record?.agePrune).toBeUndefined();
    const listed = new Set(plain.turn.listed);
    // Every table holding rows at any age is listed, so no table with rows is pruned.
    for (const name of holdsRows) expect(listed.has(name)).toBe(true);
    // The rest are counted, and the artifact's counts are turn 0's.
    const pruned = schema.tables.length - listed.size;
    expect(pruned).toBeGreaterThan(0);
    expect(plain.record?.available).toBe(listed.size);
    expect(plain.record?.empty).toBe(pruned);
    expect(
      emptyCount(
        plain.turn.coverage,
        "further tables hold no rows; get_security_schema still describes them.",
      ),
    ).toBe(pruned);
    // No permissions deny list in `/metadata` (§4.4 F4): nothing is inaccessible.
    expect(plain.record?.inaccessible).toBe(0);

    // AC6 — `get_security_schema` on an empty table: its columns, then the empty-state line.
    const coverage = await client.getCoverage?.();
    if (coverage === undefined) throw new Error("the Azure connector reports coverage");
    const emptyTable = schema.tables.find((table) => coverage.tables[table.name] === "empty");
    if (emptyTable === undefined) throw new Error("no empty table to describe");
    const tool = createGetSecuritySchemaTool(
      {
        sources: new Map([
          [
            SOURCE,
            {
              client,
              profile,
              tables: new Map(schema.tables.map((table) => [table.name, table])),
              coverage: { states: new Map(Object.entries(coverage.tables)) },
            },
          ],
        ]),
        primaryId: SOURCE,
      },
      profile.schemaToolDescription,
    );
    const described = await tool.execute("ac6", { tables: [emptyTable.name] });
    const text = described.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    expect(text).toContain(`${emptyTable.name}(`);
    expect(text.endsWith(`\n${emptyTable.name}: holds no rows.`)).toBe(true);

    // AC12 — with the threshold applied, every stale table is counted on the threshold line, though
    // the default run listed it.
    const applied = await investigate(APPLIED_THRESHOLD);
    expect(applied.record?.outcome).toBe("applied");
    expect(applied.record?.agePrune).toBe("applied");
    const appliedListed = new Set(applied.turn.listed);
    for (const name of stale) {
      expect(listed.has(name)).toBe(true);
      expect(appliedListed.has(name)).toBe(false);
    }
    // Nothing with a recent row is pruned.
    for (const [name, count] of recent) if (count > 0) expect(appliedListed.has(name)).toBe(true);
    expect(applied.record?.empty).toBe(schema.tables.length - appliedListed.size);
    expect(
      emptyCount(
        applied.turn.coverage,
        `further tables hold no rows newer than ${APPLIED_THRESHOLD}; get_security_schema still describes them.`,
      ),
    ).toBe(applied.record?.empty);

    // AC12 — an alert older than the threshold: the age prune is skipped and the stale tables are
    // listed again, exactly as in the default run.
    const skipped = await investigate(skippedThreshold);
    expect(skipped.record?.outcome).toBe("applied");
    expect(skipped.record?.agePrune).toBe("skipped");
    expect(skipped.turn.listed.toSorted()).toEqual(plain.turn.listed.toSorted());
    for (const name of stale) expect(skipped.turn.listed).toContain(name);
    expect(skipped.turn.coverage.some((line) => line.includes("newer than"))).toBe(false);
  });
});
