/**
 * The Defender coverage comparison (PRD-13 §12 A4; AC19 for Defender, AC24), as §6 pre-registers it.
 *
 *   bun scripts/coverage-bench.ts --snapshot <dir>      # freeze alerts and table states (read-only)
 *   bun scripts/coverage-bench.ts --compare <dir>       # score <dir>/off against <dir>/on
 *
 * `--snapshot` lists the tenant's alerts over the last year and runs the connector's own coverage
 * check once. It writes `alerts.json` and `coverage.json` under `<dir>`, which must sit under
 * `.data/`: both hold live tenant data. `--compare` reads the two arms' transcripts and scores every
 * query against that frozen snapshot, so all draws are judged by the same table states.
 *
 * A query is "against" an `empty` or `inaccessible` table when its leading table, by the same
 * statement-aware rule the column repair uses, is in that state.
 */
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

import type { TableCoverageState } from "../packages/contracts/src/coverage.ts";
import { isFailure } from "../packages/contracts/src/query-outcomes.ts";
import {
  createSecurityClient,
  defenderClientConfigFromEnv,
} from "../packages/sentinel-client/src/factory.ts";
import { leadingTable } from "../packages/sentinel-client/src/query-text.ts";
import { parseTrace, signFlipPValue, unitOf, type TracedInvestigation } from "./query-outcomes.ts";

export const RETENTION_MS = 30 * 86_400_000;

export interface Snapshot {
  takenAt: string;
  alerts: { id: string; createdAt: string; title: string }[];
  tables: Record<string, TableCoverageState>;
}

/** Wasted calls per investigation: failed or zero-row, against an empty or inaccessible table. */
export function wastedOnCoverage(
  investigation: TracedInvestigation,
  tables: Readonly<Record<string, TableCoverageState>>,
): number {
  return investigation.calls.filter((call) => {
    const table = call.query === undefined ? undefined : leadingTable(call.query);
    const state = table === undefined ? undefined : tables[table];
    const wasted = isFailure(call.outcome) || call.outcome === "zero_rows";
    return wasted && (state === "empty" || state === "inaccessible");
  }).length;
}

export function zeroRows(investigation: TracedInvestigation): number {
  return investigation.calls.filter((call) => call.outcome === "zero_rows").length;
}

/** Per-unit mean of a measure over that unit's investigations. */
export function meanByUnit(
  investigations: readonly TracedInvestigation[],
  measure: (investigation: TracedInvestigation) => number,
): Map<string, number> {
  const grouped = Map.groupBy(investigations, (investigation) => investigation.unit);
  return new Map(
    [...grouped].map(([unit, group]) => [
      unit,
      group.reduce((sum, investigation) => sum + measure(investigation), 0) / group.length,
    ]),
  );
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function only(
  investigations: readonly TracedInvestigation[],
  units: ReadonlySet<string>,
): TracedInvestigation[] {
  return investigations.filter((investigation) => units.has(investigation.unit));
}

function perInvestigation(
  list: readonly TracedInvestigation[],
  measure: (investigation: TracedInvestigation) => number,
): string {
  return mean(list.map(measure)).toFixed(2);
}

/**
 * One-sided: is ON lower than OFF? The sign-flip test on OFF − ON per unit, over units in both.
 */
export function onLower(
  off: ReadonlyMap<string, number>,
  on: ReadonlyMap<string, number>,
): { units: number; meanOff: number; meanOn: number; p: number } {
  const pairs = [...off].flatMap(([unit, left]) => {
    const right = on.get(unit);
    return right === undefined ? [] : [{ off: left, on: right }];
  });
  return {
    units: pairs.length,
    meanOff: mean(pairs.map((pair) => pair.off)),
    meanOn: mean(pairs.map((pair) => pair.on)),
    p: signFlipPValue(pairs.map((pair) => pair.off - pair.on)),
  };
}

/** The tables of a turn-0 `<available_tables>` block, from a transcript's first user message. */
export function turnZeroTables(jsonl: string): string[] {
  for (const line of jsonl.split("\n")) {
    if (line === "") continue;
    const event = JSON.parse(line) as {
      type: string;
      message?: { role: string; content: { type: string; text?: string }[] };
    };
    if (event.type !== "message_start" || event.message?.role !== "user") continue;
    const text = event.message.content.map((part) => part.text ?? "").join("");
    const block = /<available_tables[^>]*>\n([\s\S]*?)\n<\/available_tables>/.exec(text)?.[1];
    return block === undefined ? [] : block.split("\n").filter(Boolean);
  }
  return [];
}

async function snapshot(dir: string): Promise<void> {
  if (!dir.includes(".data"))
    throw new Error("the snapshot holds live tenant data: write it under .data/");
  const env = Bun.env;
  const config = defenderClientConfigFromEnv({
    DEFENDER_TENANT_ID: env["DEFENDER_TENANT_ID"],
    DEFENDER_CLIENT_ID: env["DEFENDER_CLIENT_ID"],
    DEFENDER_CLIENT_SECRET: env["DEFENDER_CLIENT_SECRET"],
    DEFENDER_ALERT_WINDOW: "P365D",
  });
  if (config === undefined) throw new Error("set the DEFENDER_* credential group in .env");
  const client = createSecurityClient({ id: "defender", ...config });
  if (client.getCoverage === undefined) throw new Error("the Defender connector reports coverage");
  const [alerts, coverage] = await Promise.all([client.listAlerts(), client.getCoverage()]);
  const frozen: Snapshot = {
    takenAt: new Date().toISOString(),
    alerts: alerts
      .map((alert) => ({ id: alert.id, createdAt: alert.timeGenerated ?? "", title: alert.title }))
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
    tables: coverage.tables,
  };
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "snapshot.json"), `${JSON.stringify(frozen, null, 2)}\n`);
  const states = Object.values(frozen.tables);
  console.info(
    `[coverage-bench] ${frozen.alerts.length} alerts; tables: ${states.filter((s) => s === "available").length} available, ${states.filter((s) => s === "empty").length} empty, ${states.filter((s) => s === "inaccessible").length} inaccessible`,
  );
}

/**
 * An arm's transcripts, without those of runs whose coverage did not apply: such a draw saw
 * flag-off context, so it measures the other arm (D15, and §6's pre-registration).
 */
async function loadArm(
  armDir: string,
): Promise<{ investigations: TracedInvestigation[]; left: string[] }> {
  const artifacts = await Array.fromAsync(
    new Bun.Glob("*.json").scan({ cwd: armDir, absolute: true }),
  );
  const runs = (await Promise.all(artifacts.map((file) => Bun.file(file).json()))) as {
    runId: string;
    config?: { schemaCoverage?: boolean };
    results: { schemaCoverage?: Record<string, { outcome: string }> }[];
  }[];
  const left = runs
    .filter(
      (run) =>
        run.config?.schemaCoverage === true &&
        !run.results.every((result) =>
          Object.values(result.schemaCoverage ?? {}).every(
            (record) => record.outcome === "applied",
          ),
        ),
    )
    .map((run) => run.runId);
  const files = await Array.fromAsync(
    new Bun.Glob("*.jsonl").scan({ cwd: join(armDir, "traces"), absolute: true }),
  );
  const kept = files.filter((file) => !left.some((runId) => basename(file).startsWith(runId)));
  const investigations = await Promise.all(
    kept.map(async (file) => parseTrace(unitOf(file), await Bun.file(file).text())),
  );
  return { investigations, left };
}

async function compare(dir: string): Promise<void> {
  const frozen = (await Bun.file(join(dir, "snapshot.json")).json()) as Snapshot;
  const [offArm, onArm] = await Promise.all([loadArm(join(dir, "off")), loadArm(join(dir, "on"))]);
  const off = offArm.investigations;
  const on = onArm.investigations;
  console.info(
    `Left out — ON draws whose coverage did not apply: ${onArm.left.length} (${onArm.left.join(", ") || "none"})`,
  );
  const takenAt = Date.parse(frozen.takenAt);
  const aged = new Set(
    frozen.alerts
      .filter((alert) => takenAt - Date.parse(alert.createdAt) > RETENTION_MS)
      .map((alert) => alert.id),
  );

  console.info(`OFF: ${off.length} investigations; ON: ${on.length} investigations`);
  for (const [label, list] of [
    ["OFF", off],
    ["ON", on],
  ] as const) {
    console.info(
      `  ${label}: calls ${perInvestigation(list, (i) => i.calls.length)}/inv, failed ${perInvestigation(list, (i) => i.calls.filter((c) => isFailure(c.outcome)).length)}/inv, zero_rows ${perInvestigation(list, zeroRows)}/inv, wasted on empty/inaccessible ${perInvestigation(list, (i) => wastedOnCoverage(i, frozen.tables))}/inv`,
    );
  }

  const wasted = (i: TracedInvestigation) => wastedOnCoverage(i, frozen.tables);
  const ac19 = onLower(meanByUnit(off, wasted), meanByUnit(on, wasted));
  console.info(
    `\nAC19 (Defender) — wasted calls on empty/inaccessible tables, alert as unit: ${ac19.units} alerts, OFF ${ac19.meanOff.toFixed(2)} → ON ${ac19.meanOn.toFixed(2)}, one-sided p ${ac19.p.toFixed(4)} — ${ac19.p < 0.05 ? "falls significantly" : "not significant"}`,
  );

  const available = Object.entries(frozen.tables)
    .filter(([, state]) => state === "available")
    .map(([name]) => name);
  const files = await Array.fromAsync(
    new Bun.Glob("*.jsonl").scan({ cwd: join(dir, "on", "traces"), absolute: true }),
  );
  let missing = 0;
  const scored = files.filter(
    (path) => !onArm.left.some((runId) => basename(path).startsWith(runId)),
  );
  for (const file of scored) {
    // eslint-disable-next-line no-await-in-loop -- one transcript at a time is the whole loop
    const listed = new Set(turnZeroTables(await Bun.file(file).text()));
    missing += available.filter((name) => !listed.has(name)).length;
  }
  console.info(
    `AC19 (Defender) — tables holding data missing from a flag-on turn 0: ${missing} across ${scored.length} transcripts (${available.length} available)`,
  );

  const ac24 = onLower(meanByUnit(only(off, aged), zeroRows), meanByUnit(only(on, aged), zeroRows));
  console.info(
    `AC24 — zero-row calls per investigation, ${ac24.units} alerts older than 30 days: OFF ${ac24.meanOff.toFixed(2)} → ON ${ac24.meanOn.toFixed(2)}, one-sided p ${ac24.p.toFixed(4)} (reported, not gated)`,
  );

  const situation = (unit: string): string =>
    frozen.alerts
      .find((alert) => alert.id === unit)
      ?.title.replaceAll(
        /active |in a registry (value|key) |process |was detected.*|was (blocked|prevented).*/g,
        "",
      )
      .trim() ?? unit;
  const bySituation = (list: TracedInvestigation[]) =>
    list.map((investigation) => ({
      unit: situation(investigation.unit),
      calls: investigation.calls,
    }));
  const grouped = onLower(
    meanByUnit(bySituation(off), wasted),
    meanByUnit(bySituation(on), wasted),
  );
  console.info(
    `Reported — the AC19 measure with the situation as unit: ${grouped.units} situations, OFF ${grouped.meanOff.toFixed(2)} → ON ${grouped.meanOn.toFixed(2)}, p ${grouped.p.toFixed(4)} (smallest possible p with ${grouped.units} units: ${(1 / 2 ** grouped.units).toFixed(4)})`,
  );
}

if (import.meta.main) {
  const argv = Bun.argv.slice(2);
  const at = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  try {
    const snap = at("--snapshot");
    const cmp = at("--compare");
    if (snap !== undefined) await snapshot(snap);
    else if (cmp !== undefined) await compare(cmp);
    else throw new Error("Usage: --snapshot <dir> | --compare <dir>");
  } catch (error) {
    console.error(`[coverage-bench] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
