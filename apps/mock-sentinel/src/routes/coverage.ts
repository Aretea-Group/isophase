import { apiError, CoverageResponse, isoDurationMs, type TableCoverageState } from "@soc/contracts";
import { Hono } from "hono";

import type { Config } from "../config.ts";
import { KustoError, KustoUnavailableError, type KustoClient } from "../kusto/client.ts";
import { isInternalTable } from "../telemetry/corpus.ts";
import { clrToKusto } from "../telemetry/verify.ts";

export interface CoverageRoutesOptions {
  config: Config;
  kusto: KustoClient;
}

/** Names this route will put into a query, bracket-quoted. Anything else stays `available` (D7). */
const SAFE_TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** The time column an age threshold reads: `TimeGenerated` when present, else the first datetime. */
function timeColumnOf(columns: readonly { name: string; type: string }[]): string | undefined {
  const datetimes = columns.filter((column) => column.type === "datetime");
  return (datetimes.find((column) => column.name === "TimeGenerated") ?? datetimes[0])?.name;
}

/**
 * `GET /coverage[?pruneAfter=<ISO 8601 duration>]` — which tables hold no rows (PRD-13 §4.1 D8).
 *
 * Computed inside the Kusto Emulator from one `union isfuzzy=true` of per-table legs, each of which
 * answers with a row whether or not its table holds anything: `T | take 1 | count`. A table is
 * `empty` only when its own leg reports 0; a missing leg leaves it `available`.
 *
 * Without a threshold, "empty" means no rows at all. With one, a table with a datetime column is
 * also `empty` when it has no row newer than the threshold; a table without one is never pruned by
 * age (D10). Tables are named one by one from the engine's own schema, internal `_` tables are left
 * out exactly as `/schema` leaves them out, and there is no wildcard union.
 */
export function coverageRoutes(options: CoverageRoutesOptions): Hono {
  const { config, kusto } = options;
  const app = new Hono();

  app.get("/coverage", async (c) => {
    const pruneAfter = c.req.query("pruneAfter");
    const thresholdMs = pruneAfter === undefined ? undefined : isoDurationMs(pruneAfter);
    if (pruneAfter !== undefined && thresholdMs === undefined) {
      return c.json(
        apiError(
          "bad_request",
          `pruneAfter must be an ISO 8601 duration of days, hours or minutes such as P90D; got "${pruneAfter}".`,
        ),
        400,
      );
    }

    try {
      const schema = await kusto.mgmt(
        `.show database ${config.KUSTO_DATABASE} schema`,
        config.KUSTO_DATABASE,
      );
      const tables = new Map<string, { name: string; type: string }[]>();
      for (const row of schema.rows) {
        const [, tableName, columnName, columnType] = row as (string | null)[];
        if (!tableName || isInternalTable(tableName)) continue;
        const columns = tables.get(tableName) ?? [];
        if (columnName)
          columns.push({ name: columnName, type: clrToKusto(String(columnType ?? "")) });
        tables.set(tableName, columns);
      }

      const states: Record<string, TableCoverageState> = {};
      for (const name of tables.keys()) states[name] = "available";

      const legs = [...tables]
        .filter(([name]) => SAFE_TABLE_NAME.test(name))
        .map(([name, columns]) => {
          const time = timeColumnOf(columns);
          const filter =
            thresholdMs !== undefined && time !== undefined
              ? ` | where ['${time}'] > ago(${Math.floor(thresholdMs / 1000)}s)`
              : "";
          return `(['${name}']${filter} | take 1 | count | extend Table = "${name}")`;
        });

      if (legs.length > 0) {
        const result = await kusto.query(
          config.KUSTO_DATABASE,
          `union isfuzzy=true ${legs.join(", ")} | project Table, Count`,
        );
        for (const [table, count] of result.rows as [unknown, unknown][]) {
          if (typeof table === "string" && table in states && Number(count) === 0) {
            states[table] = "empty";
          }
        }
      }

      return c.json(CoverageResponse.parse({ tables: states }), 200);
    } catch (error) {
      if (error instanceof KustoUnavailableError) {
        return c.json(apiError("upstream_unavailable", error.message), 503);
      }
      if (error instanceof KustoError) {
        return c.json(apiError("upstream_unavailable", error.message), 503);
      }
      throw error;
    }
  });

  return app;
}
