/**
 * Query outcomes from Pi transcripts (PRD-13 §4.1 D18, D19, G7; Appendix B).
 *
 *   bun scripts/query-outcomes.ts --traces <dir> [--size [--informative 8]] [--replay]
 *   bun scripts/query-outcomes.ts --compare <dirA> <dirB>
 *   bun scripts/query-outcomes.ts --reclassify <runsDir>
 *
 * Applies the same classifier the investigator records on `InvestigationResult.queryOutcomes`, to
 * traces — including traces written before PRD-13, whose query argument was `kql` — and computes
 * G7's measure: after a failing turn, does the next call on the same table succeed?
 *
 * Reads only traces the operator points it at. Nothing here is written to disk, and nothing reads
 * the answer key.
 */
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";

import { columnRepair } from "../apps/investigator/src/tools/repairs.ts";
import {
  classifyQueryOutcome,
  emptyOutcomeCounts,
  engineMessage,
  isFailure,
  QUERY_OUTCOME_CLASSES,
  queryArgument,
  type QueryOutcomeClass,
} from "../packages/contracts/src/query-outcomes.ts";
import type { SchemaTable } from "../packages/contracts/src/schema.ts";
import { leadingTable } from "../packages/sentinel-client/src/query-text.ts";

const QUERY_TOOL = "query_security_data";

/** One `query_security_data` call as a trace records it. */
export interface TracedCall {
  turn: number;
  /** The `source` argument, or `undefined` for the primary — the trace does not say which that was. */
  source: string | undefined;
  query: string | undefined;
  outcome: QueryOutcomeClass;
}

/** One investigation's trace, reduced to its query calls. */
export interface TracedInvestigation {
  /** The alert the trace belongs to — the unit of every comparison (D19). */
  unit: string;
  calls: TracedCall[];
}

/** G7's follow-up after one failing turn. */
export type FollowUp = "succeeded" | "failed" | "abandoned";

function textOf(result: unknown): string {
  const content = (result as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { type: "text"; text: string } =>
        typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text",
    )
    .map((part) => part.text)
    .join("");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.+)$/i;

/** `<runId>-<alertId>.jsonl` → the alert id; any other name is its own unit. */
export function unitOf(path: string): string {
  const stem = basename(path).replace(/\.jsonl$/, "");
  return UUID.exec(stem)?.[1] ?? stem;
}

/**
 * Reduce a JSONL transcript to its query calls, by turn.
 *
 * Turns are counted from `turn_start`. A call belongs to the turn its `tool_execution_start` fell
 * in; parallel calls in one assistant turn therefore share a turn, which is what G7 needs — they
 * were written before any of their errors were seen.
 */
export function parseTrace(unit: string, jsonl: string): TracedInvestigation {
  const calls: TracedCall[] = [];
  const pending = new Map<string, { turn: number; source: string | undefined; query?: string }>();
  let turn = 0;

  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (event["type"] === "turn_start") {
      turn += 1;
      continue;
    }
    if (event["toolName"] !== QUERY_TOOL) continue;
    const id = String(event["toolCallId"] ?? "");
    if (event["type"] === "tool_execution_start") {
      const args = event["args"] as Record<string, unknown> | undefined;
      const source = typeof args?.["source"] === "string" ? args["source"] : undefined;
      const query = queryArgument(args);
      pending.set(id, { turn, source, ...(query === undefined ? {} : { query }) });
      continue;
    }
    if (event["type"] === "tool_execution_end") {
      const start = pending.get(id) ?? { turn, source: undefined };
      pending.delete(id);
      calls.push({
        turn: start.turn,
        source: start.source,
        query: start.query,
        outcome: classifyQueryOutcome({
          query: start.query,
          isError: event["isError"] === true,
          text: textOf(event["result"]),
        }),
      });
    }
  }
  return { unit, calls };
}

export function countOutcomes(
  investigations: readonly TracedInvestigation[],
): Record<QueryOutcomeClass, number> {
  const counts = emptyOutcomeCounts();
  for (const investigation of investigations) {
    for (const call of investigation.calls) counts[call.outcome] += 1;
  }
  return counts;
}

/**
 * G7's follow-up for every failing turn in one investigation.
 *
 * A failing turn is an assistant turn in which at least one call failed with `unknown_column`. Its
 * follow-up is the first call in a *later* turn to the same source with the same leading table;
 * the outcome is whether that call succeeded. No such call is "abandoned", reported separately.
 * When one turn fails on two tables, each table's follow-up is looked for and the turn counts as
 * succeeded only if every one that has a follow-up succeeded.
 */
export function followUps(investigation: TracedInvestigation): FollowUp[] {
  const failingTurns = new Map<number, Set<string>>();
  for (const call of investigation.calls) {
    if (call.outcome !== "unknown_column") continue;
    const key = `${call.source ?? ""}\u0000${leadingTable(call.query ?? "") ?? ""}`;
    const keys = failingTurns.get(call.turn) ?? new Set<string>();
    keys.add(key);
    failingTurns.set(call.turn, keys);
  }

  return [...failingTurns].map(([turn, keys]) => {
    const outcomes = [...keys].flatMap((key) => {
      const next = investigation.calls.find(
        (call) =>
          call.turn > turn &&
          `${call.source ?? ""}\u0000${leadingTable(call.query ?? "") ?? ""}` === key,
      );
      return next === undefined ? [] : [!isFailure(next.outcome)];
    });
    if (outcomes.length === 0) return "abandoned";
    return outcomes.every(Boolean) ? "succeeded" : "failed";
  });
}

/** Per unit: the share of failing turns whose follow-up succeeded, `undefined` with none. */
export function successShareByUnit(
  investigations: readonly TracedInvestigation[],
): Map<string, { share: number | undefined; failingTurns: number; abandoned: number }> {
  const byUnit = new Map<string, FollowUp[]>();
  for (const investigation of investigations) {
    byUnit.set(investigation.unit, [
      ...(byUnit.get(investigation.unit) ?? []),
      ...followUps(investigation),
    ]);
  }
  return new Map(
    [...byUnit].map(([unit, outcomes]) => {
      const judged = outcomes.filter((outcome) => outcome !== "abandoned");
      const succeeded = judged.filter((outcome) => outcome === "succeeded").length;
      return [
        unit,
        {
          share: judged.length === 0 ? undefined : succeeded / judged.length,
          failingTurns: outcomes.length,
          abandoned: outcomes.length - judged.length,
        },
      ];
    }),
  );
}

/**
 * Exact one-sided sign-flip permutation test that the mean difference exceeds zero (D19).
 *
 * Every assignment of signs to the per-unit differences is equally likely under the null; the
 * p-value is the share whose sum is at least the observed one. Exact up to 20 units; beyond that a
 * seeded Monte Carlo of 200,000 draws, so a re-run prints the same number.
 */
export function signFlipPValue(differences: readonly number[]): number {
  const n = differences.length;
  if (n === 0) return 1;
  const observed = differences.reduce((sum, value) => sum + value, 0);
  const epsilon = 1e-12;
  if (n <= 20) {
    let atLeast = 0;
    const total = 2 ** n;
    for (let mask = 0; mask < total; mask += 1) {
      let sum = 0;
      for (let index = 0; index < n; index += 1) {
        const value = differences[index] ?? 0;
        sum += mask & (1 << index) ? -value : value;
      }
      if (sum >= observed - epsilon) atLeast += 1;
    }
    return atLeast / total;
  }
  let seed = 0x2545f491;
  const random = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x100000000;
  };
  const draws = 200_000;
  let atLeast = 0;
  for (let draw = 0; draw < draws; draw += 1) {
    let sum = 0;
    for (const value of differences) sum += random() < 0.5 ? -value : value;
    if (sum >= observed - epsilon) atLeast += 1;
  }
  return (atLeast + 1) / (draws + 1);
}

/** G7's comparison of two arms over the units informative in both. */
export function compareArms(
  a: readonly TracedInvestigation[],
  b: readonly TracedInvestigation[],
): {
  informative: { unit: string; a: number; b: number }[];
  meanDifference: number | undefined;
  pValue: number;
} {
  const sharesA = successShareByUnit(a);
  const sharesB = successShareByUnit(b);
  const informative = [...sharesA].flatMap(([unit, fromA]) => {
    const fromB = sharesB.get(unit);
    return fromA.share === undefined || fromB?.share === undefined
      ? []
      : [{ unit, a: fromA.share, b: fromB.share }];
  });
  const differences = informative.map(({ a: left, b: right }) => right - left);
  return {
    informative: informative.toSorted((left, right) => left.unit.localeCompare(right.unit)),
    meanDifference:
      differences.length === 0
        ? undefined
        : differences.reduce((sum, value) => sum + value, 0) / differences.length,
    pValue: signFlipPValue(differences),
  };
}

/**
 * The smallest mean difference `informative` units could detect at α = 0.05 one-sided with 80%
 * power, from a measured per-unit standard deviation — a normal approximation, reported so a null
 * result is read correctly, never a bar the result must clear (D19).
 */
export function minimumDetectableEffect(sd: number, informative: number): number {
  const zAlpha = 1.6449;
  const zPower = 0.8416;
  return ((zAlpha + zPower) * Math.SQRT2 * sd) / Math.sqrt(informative);
}

export async function loadTraces(directory: string): Promise<TracedInvestigation[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".jsonl"))
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
  return Promise.all(
    files.map(async (file) => parseTrace(unitOf(file), await Bun.file(file).text())),
  );
}

function describeArm(investigations: readonly TracedInvestigation[]): string[] {
  const counts = countOutcomes(investigations);
  const calls = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const failed = QUERY_OUTCOME_CLASSES.filter(isFailure).reduce(
    (sum, name) => sum + counts[name],
    0,
  );
  const n = Math.max(investigations.length, 1);
  const turns = investigations.flatMap(followUps);
  const judged = turns.filter((outcome) => outcome !== "abandoned");
  return [
    `investigations ${investigations.length}, query calls ${calls}, failed ${failed} (${((failed / Math.max(calls, 1)) * 100).toFixed(1)}%)`,
    `failed per investigation ${(failed / n).toFixed(2)}`,
    `failing turns ${turns.length} (${(turns.length / n).toFixed(2)} per investigation), abandoned ${turns.length - judged.length}`,
    `follow-up success ${judged.filter((outcome) => outcome === "succeeded").length}/${judged.length}`,
    ...QUERY_OUTCOME_CLASSES.map(
      (name) =>
        `  ${name.padEnd(18)} ${String(counts[name]).padStart(5)}  ${(counts[name] / n).toFixed(2)}/inv`,
    ),
  ];
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1),
  );
}

/** One unknown-column case replayed through D20's repair offline (PRD-13 AC22). */
export interface RepairReplay {
  unit: string;
  table: string;
  unresolved: string;
  /** The repaired message starts with the engine's message, byte for byte. */
  preserved: boolean;
  /** Every column of the captured schema is appended, and nothing else. */
  complete: boolean;
  /**
   * The column the model's next successful query on that table used in its place: the one real
   * column that query names and the failed one did not. Absent when there is not exactly one.
   */
  meant?: string;
  /** 1-based position of `meant` in the appended list. */
  rank?: number;
}

/** `Only listed columns exist.\nT(a:string,b:datetime)` → the tables it describes. */
function schemaTables(text: string): SchemaTable[] {
  return text.split("\n").flatMap((line) => {
    const match = /^([A-Za-z_][\w-]*)\((.*)\)$/.exec(line.trim());
    if (match === null) return [];
    const columns = (match[2] ?? "")
      .split(",")
      .map((part) => part.split(":")[0]?.trim() ?? "")
      .filter((name) => name !== "")
      .map((name) => ({ name, type: "unknown" }));
    return [{ name: match[1] ?? "", columns }];
  });
}

function identifiers(query: string): Set<string> {
  return new Set(query.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? []);
}

/**
 * Replay D20's column repair over one trace (AC22).
 *
 * A case is a `query_security_data` call that failed with `unknown_column`, whose trace holds a
 * later successful query on the same source and leading table, and a `get_security_schema` result
 * for that table from the same source — the schema the source itself reported in that run.
 */
export function replayColumnRepairs(unit: string, jsonl: string): RepairReplay[] {
  const events = jsonl.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
  const argsById = new Map<string, Record<string, unknown>>();
  const schemas = new Map<string, SchemaTable>();
  const calls: { source: string; query: string; isError: boolean; text: string }[] = [];

  for (const event of events) {
    const id = String(event["toolCallId"] ?? "");
    if (event["type"] === "tool_execution_start") {
      argsById.set(id, (event["args"] ?? {}) as Record<string, unknown>);
      continue;
    }
    if (event["type"] !== "tool_execution_end") continue;
    const args = argsById.get(id) ?? {};
    const source = typeof args["source"] === "string" ? args["source"] : "";
    const text = textOf(event["result"]);
    const isError = event["isError"] === true;
    if (event["toolName"] === "get_security_schema" && !isError) {
      for (const table of schemaTables(text)) schemas.set(`${source}\u0000${table.name}`, table);
    }
    if (event["toolName"] === QUERY_TOOL) {
      calls.push({ source, query: queryArgument(args) ?? "", isError, text });
    }
  }

  return calls.flatMap((call, index) => {
    if (classifyQueryOutcome(call) !== "unknown_column") return [];
    const table = leadingTable(call.query);
    if (table === undefined) return [];
    const schema = schemas.get(`${call.source}\u0000${table}`);
    const next = calls
      .slice(index + 1)
      .find(
        (later) =>
          later.source === call.source &&
          leadingTable(later.query) === table &&
          !isFailure(classifyQueryOutcome(later)),
      );
    if (schema === undefined || next === undefined) return [];

    const engine = engineMessage(call.text);
    const repaired = columnRepair(engine, call.query, new Map([[table, schema]])) ?? engine;
    const appended = repaired.slice(engine.length).split(": ").slice(1).join(": ").split(", ");
    const columns = schema.columns.map((column) => column.name);
    const before = identifiers(call.query);
    const candidates = [...identifiers(next.query)].filter(
      (name) => columns.includes(name) && !before.has(name),
    );
    const meant = candidates.length === 1 ? candidates[0] : undefined;
    const rank = meant === undefined ? -1 : appended.indexOf(meant);
    return [
      {
        unit,
        table,
        unresolved: unresolvedNameOf(engine),
        preserved: repaired.startsWith(engine),
        complete: appended.length === columns.length && columns.every((c) => appended.includes(c)),
        ...(meant === undefined ? {} : { meant }),
        ...(rank === -1 ? {} : { rank: rank + 1 }),
      },
    ];
  });
}

function unresolvedNameOf(message: string): string {
  return /named '([^']*)'/.exec(message)?.[1] ?? "";
}

export async function loadReplays(directory: string): Promise<RepairReplay[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".jsonl"))
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
  const replays = await Promise.all(
    files.map(async (file) => replayColumnRepairs(unitOf(file), await Bun.file(file).text())),
  );
  return replays.flat();
}

/** One run whose recorded counts and re-classified trace disagree. */
export interface Reclassified {
  runId: string;
  alertId: string;
  /** Re-classified minus recorded, per class, non-zero entries only. */
  delta: Partial<Record<QueryOutcomeClass, number>>;
}

/**
 * Recorded `queryOutcomes` against the same run's trace classified today (PRD-15 AC22).
 *
 * Every artifact written before PRD-15 counted its query outcomes with the classifier of its day,
 * and its trace holds the calls those counts came from. Re-classifying the trace with the current
 * rule and diffing it against the record shows exactly what a classifier change moved — on the
 * real corpus, not on cases written to agree with it. Runs without a trace, or without recorded
 * counts, are skipped and counted.
 */
export async function reclassify(
  runsDir: string,
): Promise<{ compared: number; skipped: number; runs: Reclassified[] }> {
  const traceDir = join(runsDir, "traces");
  const runs: Reclassified[] = [];
  let compared = 0;
  let skipped = 0;
  for (const name of (await readdir(runsDir)).filter((file) => file.endsWith(".json")).toSorted()) {
    // A sequential walk keeps one artifact and one trace in memory at a time.
    // eslint-disable-next-line no-await-in-loop
    const artifact = (await Bun.file(join(runsDir, name)).json()) as {
      runId?: string;
      results?: { alertId?: string; queryOutcomes?: Record<string, number> }[];
    };
    for (const result of artifact.results ?? []) {
      const trace = Bun.file(join(traceDir, `${artifact.runId}-${result.alertId}.jsonl`));
      // eslint-disable-next-line no-await-in-loop
      if (result.queryOutcomes === undefined || !(await trace.exists())) {
        skipped += 1;
        continue;
      }
      compared += 1;
      // eslint-disable-next-line no-await-in-loop
      const counts = countOutcomes([parseTrace(result.alertId ?? "", await trace.text())]);
      const delta: Partial<Record<QueryOutcomeClass, number>> = {};
      for (const outcome of QUERY_OUTCOME_CLASSES) {
        const change = counts[outcome] - (result.queryOutcomes[outcome] ?? 0);
        if (change !== 0) delta[outcome] = change;
      }
      if (Object.keys(delta).length > 0) {
        runs.push({ runId: artifact.runId ?? "", alertId: result.alertId ?? "", delta });
      }
    }
  }
  return { compared, skipped, runs };
}

/** Whether a run's change is only `ok` steps becoming `zero_rows` — the PRD-15 D4 fix. */
export function onlyOkToZeroRows(delta: Partial<Record<QueryOutcomeClass, number>>): boolean {
  const keys = Object.keys(delta);
  return (
    keys.every((key) => key === "ok" || key === "zero_rows") &&
    (delta.ok ?? 0) === -(delta.zero_rows ?? 0) &&
    (delta.zero_rows ?? 0) > 0
  );
}

async function main(argv: readonly string[]): Promise<void> {
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(name);
    return at === -1 ? undefined : argv[at + 1];
  };

  const compare = argv.indexOf("--compare");
  if (compare !== -1) {
    const [dirA, dirB] = [argv[compare + 1], argv[compare + 2]];
    if (dirA === undefined || dirB === undefined)
      throw new Error("--compare needs two directories.");
    const [a, b] = await Promise.all([loadTraces(dirA), loadTraces(dirB)]);
    console.info(`Arm A (${dirA})`, ...describeArm(a).map((line) => `\n  ${line}`));
    console.info(`Arm B (${dirB})`, ...describeArm(b).map((line) => `\n  ${line}`));
    const result = compareArms(a, b);
    console.info(
      `\nG7 — informative units: ${result.informative.length} (pre-registered minimum 8)`,
      ...result.informative.map(
        (row) => `\n  ${row.unit}  A ${row.a.toFixed(2)}  B ${row.b.toFixed(2)}`,
      ),
      `\n  mean difference B − A: ${result.meanDifference?.toFixed(3) ?? "n/a"}`,
      `\n  one-sided sign-flip p: ${result.pValue.toFixed(4)}`,
    );
    return;
  }

  const runsDir = flag("--reclassify");
  if (runsDir !== undefined) {
    const { compared, skipped, runs } = await reclassify(runsDir);
    const moved = runs.filter((run) => onlyOkToZeroRows(run.delta));
    const other = runs.filter((run) => !onlyOkToZeroRows(run.delta));
    const steps = moved.reduce((sum, run) => sum + (run.delta.zero_rows ?? 0), 0);
    console.info(
      `reclassify ${runsDir}: ${compared} results compared, ${skipped} skipped (no trace or no counts)\n` +
        `  ${steps} steps moved ok → zero_rows, in ${moved.length} results\n` +
        `  ${other.length} results changed in any other way`,
      ...other.map((run) => `\n    ${run.runId} ${run.alertId} ${JSON.stringify(run.delta)}`),
    );
    if (other.length > 0) process.exitCode = 1;
    return;
  }

  const traces = flag("--traces");
  if (traces === undefined) {
    throw new Error(
      "Usage: bun scripts/query-outcomes.ts --traces <dir> [--size [--informative N]] | --compare <dirA> <dirB>",
    );
  }
  const investigations = await loadTraces(traces);
  console.info(...describeArm(investigations).map((line) => `${line}\n`));

  if (argv.includes("--replay")) {
    const replays = await loadReplays(traces);
    const paired = replays.filter((replay) => replay.rank !== undefined);
    const ranks = new Map<number, number>();
    for (const replay of paired)
      ranks.set(replay.rank ?? 0, (ranks.get(replay.rank ?? 0) ?? 0) + 1);
    console.info(
      `AC22 replay: ${replays.length} case(s); engine message preserved in ${replays.filter((r) => r.preserved).length}; ` +
        `every column appended in ${replays.filter((r) => r.complete).length}; ` +
        `paired with a meant column in ${paired.length}\n` +
        `rank of the meant column: ${
          [...ranks]
            .toSorted(([a], [b]) => a - b)
            .map(([rank, n]) => `#${rank}×${n}`)
            .join(", ") || "none"
        }`,
      ...replays.map(
        (r) =>
          `\n  ${r.table}.${r.unresolved} → ${r.meant ?? "(unpaired)"}${r.rank === undefined ? "" : ` #${r.rank}`}`,
      ),
    );
  }

  if (argv.includes("--size")) {
    const shares = [...successShareByUnit(investigations).values()].flatMap(({ share }) =>
      share === undefined ? [] : [share],
    );
    const sd = standardDeviation(shares);
    const informative = Number(flag("--informative") ?? 8);
    console.info(
      `follow-up success per unit: n ${shares.length}, SD ${sd.toFixed(3)}\n` +
        `smallest detectable mean difference at ${informative} informative units ` +
        `(α 0.05 one-sided, 80% power, normal approximation): ${minimumDetectableEffect(sd, informative).toFixed(3)}`,
    );
  }
}

if (import.meta.main) {
  try {
    await main(Bun.argv.slice(2));
  } catch (error) {
    console.error(`[query-outcomes] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
