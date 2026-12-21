/**
 * The lab harm check (PRD-13 §4.1 D19, AC18), computed exactly as §6 pre-registered it.
 *
 *   bun scripts/harm-check.ts <armADir> <armBDir>
 *
 * Each arm directory holds that arm's run artifacts (`*.json`) and its transcripts (`traces/`).
 * The unit is the scenario, through its starting alert. Every test is one-sided, asking whether
 * B is worse, by the exact sign-flip test on the per-scenario differences B − A. Holm's
 * correction runs over the whole family.
 *
 * It lives in `scripts/` because accuracy reads the answer key (`fixtures/scenarios/`) through
 * `evaluate`'s own scoring. Nothing is written.
 */
import { join } from "node:path";

import { InvestigationRun } from "../apps/investigator/src/contracts/run.ts";
import {
  isFailure,
  QUERY_OUTCOME_CLASSES,
  type QueryOutcomeClass,
} from "../packages/contracts/src/query-outcomes.ts";
import { loadScenarios } from "../apps/mock-sentinel/src/scenarios/scenarios.ts";
import { buildReport, type Cell } from "./evaluate/report.ts";
import { baseRate, type Verdict } from "./evaluate/scoring.ts";
import {
  countOutcomes,
  loadTraces,
  signFlipPValue,
  type TracedInvestigation,
} from "./query-outcomes.ts";

export const HARM_ALPHA = 0.05;
/** The classes whose totals must fall in B (AC18), read on totals and never gated on a p. */
export const LOWER_IN_B: readonly QueryOutcomeClass[] = ["tool_argument", "reserved_word"];

export interface PairedValue {
  scenario: string;
  a: number;
  b: number;
}

export interface HarmTest {
  name: string;
  pairs: PairedValue[];
  meanDifference: number;
  p: number;
  /** Holm-adjusted p over the whole family. */
  adjusted: number;
  harmful: boolean;
}

/**
 * Holm's step-down adjustment: sort ascending, scale the i-th smallest (0-based) by m − i, and
 * carry the running maximum so the adjusted values keep the raw order.
 */
export function holm(pValues: readonly number[]): number[] {
  const m = pValues.length;
  const order = pValues.map((p, index) => ({ p, index })).toSorted((x, y) => x.p - y.p);
  const adjusted: number[] = Array.from({ length: m }, () => 1);
  let running = 0;
  for (const [rank, { p, index }] of order.entries()) {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    adjusted[index] = running;
  }
  return adjusted;
}

/** One-sided sign-flip tests on B − A for each family member, then Holm over the family. */
export function harmFamily(members: readonly { name: string; pairs: PairedValue[] }[]): HarmTest[] {
  const raw = members.map(({ name, pairs }) => {
    const differences = pairs.map(({ a, b }) => b - a);
    return {
      name,
      pairs,
      meanDifference:
        differences.length === 0
          ? 0
          : differences.reduce((sum, value) => sum + value, 0) / differences.length,
      p: signFlipPValue(differences),
    };
  });
  const adjusted = holm(raw.map(({ p }) => p));
  return raw.map((test, index): HarmTest => {
    const value = adjusted[index] ?? 1;
    return {
      name: test.name,
      pairs: test.pairs,
      meanDifference: test.meanDifference,
      p: test.p,
      adjusted: value,
      harmful: value < HARM_ALPHA,
    };
  });
}

/** Mean count of one class per investigation, per unit. */
export function classMeansByUnit(
  investigations: readonly TracedInvestigation[],
  outcome: QueryOutcomeClass,
): Map<string, number> {
  const byUnit = Map.groupBy(investigations, (investigation) => investigation.unit);
  return new Map(
    [...byUnit].map(([unit, group]) => [unit, countOutcomes(group)[outcome] / group.length]),
  );
}

/** Pair two per-unit maps over the units both hold, labelled by scenario. */
export function pairUnits(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
  scenarioOf: (unit: string) => string,
): PairedValue[] {
  return [...a]
    .flatMap(([unit, left]) => {
      const right = b.get(unit);
      return right === undefined ? [] : [{ scenario: scenarioOf(unit), a: left, b: right }];
    })
    .toSorted((x, y) => x.scenario.localeCompare(y.scenario));
}

async function loadArmRuns(directory: string): Promise<InvestigationRun[]> {
  const files = await Array.fromAsync(
    new Bun.Glob("*.json").scan({ cwd: directory, absolute: true }),
  );
  const runs = await Promise.all(
    files.map(async (file) => InvestigationRun.safeParse(await Bun.file(file).json())),
  );
  const parsed = runs.flatMap((result) => (result.success ? [result.data] : []));
  // An artifact still being written is not a draw yet, and its partial config would read as a
  // second condition. Left out, and said so.
  const running = parsed.filter((run) => run.status === "running").length;
  if (running > 0)
    console.warn(`[harm-check] ${directory}: ${running} run(s) still running, left out`);
  return parsed.filter((run) => run.status !== "running");
}

function cellsOf(runs: InvestigationRun[], report: ReturnType<typeof buildReport>): Cell[] {
  if (report.conditions.length !== 1) {
    throw new Error(
      `an arm must be one condition; found ${report.conditions.length} in ${runs.length} runs.`,
    );
  }
  return report.conditions[0]?.cells ?? [];
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

function describeArm(label: string, cells: Cell[], traces: TracedInvestigation[]): string[] {
  const counts = countOutcomes(traces);
  const calls = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const failed = QUERY_OUTCOME_CLASSES.filter(isFailure).reduce((sum, c) => sum + counts[c], 0);
  const draws = cells.flatMap((cell) => cell.draws);
  const n = Math.max(traces.length, 1);
  return [
    `${label}: ${draws.length} draws, ${cells.reduce((sum, cell) => sum + cell.failed, 0)} failed draws, ${traces.length} traces`,
    `  Brier (mean cell score) ${mean(cells.map((cell) => cell.score.score)).toFixed(4)}, band accuracy ${cells.filter((cell) => cell.bandPass).length}/${cells.length}`,
    `  query calls ${calls} (${(calls / n).toFixed(2)}/inv), failed ${failed} (${((failed / Math.max(calls, 1)) * 100).toFixed(1)}%, ${(failed / n).toFixed(2)}/inv)`,
    `  zero_rows ${(counts.zero_rows / n).toFixed(2)}/inv, truncated ${(counts.truncated / n).toFixed(2)}/inv`,
    `  turns ${mean(draws.flatMap((d) => (d.turns === undefined ? [] : [d.turns]))).toFixed(2)}/inv, cost $${draws.reduce((sum, d) => sum + (d.costUsd ?? 0), 0).toFixed(2)} total`,
    `  classes: ${QUERY_OUTCOME_CLASSES.filter((c) => counts[c] > 0)
      .map((c) => `${c} ${counts[c]}`)
      .join(", ")}`,
  ];
}

function scoreBy(cells: Cell[]): Map<string, number> {
  return new Map(cells.map((cell) => [cell.scenarioId, cell.score.score]));
}

async function main(argv: readonly string[]): Promise<void> {
  const [dirA, dirB] = argv;
  if (dirA === undefined || dirB === undefined) {
    throw new Error("Usage: bun scripts/harm-check.ts <armADir> <armBDir>");
  }
  const scenarios = await loadScenarios();
  const rate = baseRate(
    scenarios
      .map((scenario) => scenario.verdict)
      .filter((verdict): verdict is Verdict =>
        ["true-positive", "false-positive", "inconclusive"].includes(verdict),
      ),
  );
  const map = (await Bun.file(
    join(import.meta.dir, "../fixtures/benchmark-map.generated.json"),
  ).json()) as { scenarioId: string; alertId: string }[];
  const scenarioOf = (unit: string): string =>
    map.find((entry) => entry.alertId === unit)?.scenarioId ?? unit;

  const [runsA, runsB, tracesA, tracesB] = await Promise.all([
    loadArmRuns(dirA),
    loadArmRuns(dirB),
    loadTraces(join(dirA, "traces")),
    loadTraces(join(dirB, "traces")),
  ]);
  const cellsA = cellsOf(runsA, buildReport({ runs: runsA, scenarios, baseRate: rate }));
  const cellsB = cellsOf(runsB, buildReport({ runs: runsB, scenarios, baseRate: rate }));

  console.info(describeArm("Arm A", cellsA, tracesA).join("\n"));
  console.info(describeArm("Arm B", cellsB, tracesB).join("\n"));

  const accuracy = pairUnits(scoreBy(cellsA), scoreBy(cellsB), (scenario) => scenario);

  const totalsA = countOutcomes(tracesA);
  const totalsB = countOutcomes(tracesB);
  const observed = QUERY_OUTCOME_CLASSES.filter(isFailure).filter(
    (name) => totalsA[name] + totalsB[name] > 0,
  );
  const family = harmFamily([
    { name: "accuracy (Brier, higher is worse)", pairs: accuracy },
    ...observed.map((name) => ({
      name: `class ${name} per investigation`,
      pairs: pairUnits(
        classMeansByUnit(tracesA, name),
        classMeansByUnit(tracesB, name),
        scenarioOf,
      ),
    })),
  ]);

  console.info(
    `\nHarm family: ${family.length} tests, Holm at α = ${HARM_ALPHA}, one-sided B worse`,
  );
  for (const test of family) {
    console.info(
      `  ${test.name}: ${test.pairs.length} scenarios, mean B − A ${test.meanDifference.toFixed(4)}, p ${test.p.toFixed(4)}, Holm ${test.adjusted.toFixed(4)}${test.harmful ? "  HARMFUL" : ""}`,
    );
  }
  const unobserved = QUERY_OUTCOME_CLASSES.filter(isFailure).filter((n) => !observed.includes(n));
  console.info(`  not observed in either arm (not tested): ${unobserved.join(", ") || "none"}`);
  console.info(
    family.some((test) => test.harmful)
      ? `  harm clause: FAILS — significant after Holm: ${family
          .filter((test) => test.harmful)
          .map((test) => test.name)
          .join("; ")}`
      : "  harm clause: holds — no corrected test significant",
  );

  console.info("\nLower in B (totals over all draws; p reported, not gated):");
  for (const name of LOWER_IN_B) {
    const reverse = signFlipPValue(
      pairUnits(classMeansByUnit(tracesA, name), classMeansByUnit(tracesB, name), scenarioOf).map(
        ({ a, b }) => a - b,
      ),
    );
    const verdict =
      totalsA[name] === 0
        ? "untestable (0 in A)"
        : totalsB[name] < totalsA[name]
          ? "lower"
          : "NOT lower";
    console.info(
      `  ${name}: A ${totalsA[name]}, B ${totalsB[name]} — ${verdict}; one-sided p (B lower) ${reverse.toFixed(4)}`,
    );
  }

  console.info("\nPer scenario (Brier A → B):");
  for (const pair of accuracy) {
    console.info(`  ${pair.scenario}: ${pair.a.toFixed(3)} → ${pair.b.toFixed(3)}`);
  }
}

if (import.meta.main) {
  try {
    await main(Bun.argv.slice(2));
  } catch (error) {
    console.error(`[harm-check] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
