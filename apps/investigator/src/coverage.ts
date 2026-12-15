import {
  isoDurationMs,
  type SecurityAlert,
  type SourceCoverage,
  type TableCoverageState,
} from "@soc/contracts";
import type { SecurityDataSource } from "@soc/sentinel-client";

import { coverageBlock, coverageLines } from "./coverage-text.ts";
import type { SecuritySourceProfile } from "./source-profile.ts";

/**
 * Schema coverage at investigation start (PRD-13 G3–G5, D8–D15, D21; ADR 016 §4–§5).
 *
 * Source-neutral by construction: it calls the connector's optional `getCoverage` and renders what
 * comes back. It never assembles KQL, never branches on source kind, and never hides a table the
 * connector could not prove empty.
 */

/** How long an investigation waits for coverage (D13). The call itself runs on and fills the cache. */
export const COVERAGE_BUDGET_MS = 20_000;

/** The operator's settings, as `INVESTIGATOR_SCHEMA_COVERAGE` and `…_PRUNE_AFTER` read them (D14). */
export interface SchemaCoverageSettings {
  enabled: boolean;
  /** ISO 8601 duration; a table with no rows newer than it also counts as empty (D10). */
  pruneAfter?: string;
}

/** Counters for one source on the per-alert result (D15). Never a table name. */
export interface SourceCoverageRecord {
  outcome: "applied" | "failed" | "off" | "unsupported";
  /** Present only when a threshold was set: whether this investigation used it. */
  agePrune?: "applied" | "skipped";
  available: number;
  empty: number;
  inaccessible: number;
  /** D21's notice was shown. */
  retentionNotice?: boolean;
}

export interface SourceCoverageView {
  record: SourceCoverageRecord;
  /** The names turn 0 lists for this source. */
  tableNames: string[];
  /** The `<table_coverage>` block, when it has lines. */
  coverageBlock?: string;
  /** What `get_security_schema` needs, when coverage applied. */
  states?: ReadonlyMap<string, TableCoverageState>;
  /** The threshold the empty states were measured against, when the age prune applied. */
  pruneAfter?: string;
}

/** `startTimeUtc ?? timeGenerated`, as milliseconds, or `undefined` with neither (D10). */
function alertTimeMs(alert: SecurityAlert): number | undefined {
  const value = alert.startTimeUtc ?? alert.timeGenerated;
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

function withinBudget<T>(promise: Promise<T>, budgetMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Coverage did not answer within ${budgetMs} ms.`)),
      budgetMs,
    );
  });
  // The call is not cancelled: it runs on and fills the connector's cache for the next
  // investigation (D13). Its late rejection must not surface as unhandled.
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Coverage for one source, ready to render.
 *
 * With the flag off, the view is exactly today's: every table listed, no block, no states. With it
 * on, any failure gives today's list too and records `failed` (D13) — only the retention notice,
 * which needs no coverage call, still renders (D21).
 */
export async function coverageForSource(input: {
  client: SecurityDataSource;
  profile: SecuritySourceProfile;
  sourceId: string;
  tableNames: readonly string[];
  alert: SecurityAlert;
  settings: SchemaCoverageSettings | undefined;
  budgetMs?: number;
  log?: (message: string) => void;
}): Promise<SourceCoverageView> {
  const { client, profile, sourceId, alert, settings } = input;
  const tableNames = [...input.tableNames];
  if (settings?.enabled !== true) {
    return {
      record: { outcome: "off", available: tableNames.length, empty: 0, inaccessible: 0 },
      tableNames,
    };
  }

  const now = Date.now();
  const alertAt = alertTimeMs(alert);
  const retentionMs =
    profile.retentionDays === undefined ? undefined : profile.retentionDays * 86_400_000;
  const retentionNotice =
    retentionMs !== undefined && alertAt !== undefined && now - alertAt > retentionMs;

  // D10's guard: the threshold is measured from now, so for an alert older than it — or with no
  // time at all — the age prune would hide the very window being investigated. Skip it instead.
  const thresholdMs =
    settings.pruneAfter === undefined ? undefined : isoDurationMs(settings.pruneAfter);
  const agePrune: SourceCoverageRecord["agePrune"] =
    settings.pruneAfter === undefined
      ? undefined
      : thresholdMs !== undefined && alertAt !== undefined && now - alertAt <= thresholdMs
        ? "applied"
        : "skipped";
  const pruneAfter = agePrune === "applied" ? settings.pruneAfter : undefined;

  const fallback = (outcome: "failed" | "unsupported"): SourceCoverageView => {
    const lines = coverageLines({
      inaccessible: [],
      empty: 0,
      ...(retentionNotice ? { retentionNoticeDays: profile.retentionDays } : {}),
    });
    const block = coverageBlock(sourceId, lines);
    return {
      record: {
        outcome,
        ...(agePrune === undefined ? {} : { agePrune }),
        available: tableNames.length,
        empty: 0,
        inaccessible: 0,
        ...(retentionNotice ? { retentionNotice: true } : {}),
      },
      tableNames,
      ...(block === undefined ? {} : { coverageBlock: block }),
    };
  };

  if (client.getCoverage === undefined) return fallback("unsupported");

  let coverage: SourceCoverage;
  try {
    coverage = await withinBudget(
      client.getCoverage(pruneAfter),
      input.budgetMs ?? COVERAGE_BUDGET_MS,
    );
  } catch (error) {
    input.log?.(
      `[investigator] coverage for ${sourceId} failed — listing every table: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return fallback("failed");
  }

  const states = new Map(Object.entries(coverage.tables));
  const listed = tableNames.filter((name) => {
    const state = states.get(name);
    return state !== "empty" && state !== "inaccessible";
  });
  const empty = tableNames.filter((name) => states.get(name) === "empty").length;
  const inaccessible = [...states]
    .filter(([name, state]) => state === "inaccessible" && !tableNames.includes(name))
    .map(([name]) => name)
    .toSorted((a, b) => a.localeCompare(b));
  const lines = coverageLines({
    inaccessible,
    empty,
    ...(pruneAfter === undefined ? {} : { pruneAfter }),
    ...(retentionNotice ? { retentionNoticeDays: profile.retentionDays } : {}),
  });
  const block = coverageBlock(sourceId, lines);

  return {
    record: {
      outcome: "applied",
      ...(agePrune === undefined ? {} : { agePrune }),
      available: listed.length,
      empty,
      inaccessible: inaccessible.length,
      ...(retentionNotice ? { retentionNotice: true } : {}),
    },
    tableNames: listed,
    ...(block === undefined ? {} : { coverageBlock: block }),
    states,
    ...(pruneAfter === undefined ? {} : { pruneAfter }),
  };
}
