import { createHash } from "node:crypto";

import type {
  InvestigationResult,
  InvestigationRun,
} from "../../apps/investigator/src/contracts/run.ts";
import type { Scenario } from "../../apps/mock-sentinel/src/scenarios/scenarios.ts";
import { assessmentOf, bandOf } from "../../packages/contracts/src/assessment.ts";
import { citationIds } from "../../packages/contracts/src/citations.ts";
import { leadingTable } from "../../packages/contracts/src/kql-text.ts";
import { type Condition, conditionOf } from "./condition.ts";
import {
  BANDS,
  bandOk,
  type CellScore,
  cellScore,
  LEGACY_BANDS,
  type Target,
  targetFor,
  type Verdict,
} from "./scoring.ts";

/**
 * Turning a set of run artifacts into cells (PRD-6 §6.5).
 *
 * Everything here is a pure function of the artifacts and the scenarios. `evaluate-runs.ts` does
 * the I/O and the printing; this decides what the numbers are, which is what makes the numbers
 * testable without a terminal.
 */

/** One answer to one scenario under one condition. Never overwritten, never deduplicated. */
export interface Draw {
  conditionId: string;
  scenarioId: string;
  runId: string;
  /** `undefined` when the investigation failed — see `failedDrawProbability`. */
  tpPercent?: number;
  actualImpact?: string;
  durationMs: number;
  status: "completed" | "failed";
  errorName?: string;
  turns?: number;
  toolCalls?: Record<string, number>;
  costUsd?: number;
  totalTokens?: number;
  /** What PRD-15's contract fields say about this draw (D14). Reported, never scored. */
  contract?: DrawContract;
  /** `submit_investigation` calls the tool rejected, from the trace — absent without one (D14). */
  submitRejections?: number;
}

/**
 * One draw's PRD-15 D14 figures. Present only on a result that records the contract — `citations`
 * or any D8 field — so a run from before Phase 2 is reported as absent, never as all zeros.
 */
export interface DrawContract {
  /** Tokens that resolved and did not, from the result's own `citations` (D11). */
  citationsResolved: number;
  citationsUnresolved: number;
  /** Whether the result records `citations` at all. */
  citationsRecorded: boolean;
  evidenceItems: number;
  /** `keyEvidence` items carrying at least one resolved citation (A1). */
  evidenceCited: number;
  /** Items with a resolved query citation whose query is kept with its KQL, so a table is known. */
  tableChecked: number;
  /** …of which a cited query's leading table is named in the item (A1's table match). */
  tableMatched: number;
  /** The leading reason resolves no citation. Only meaningful when `citationsRecorded`. */
  whyUncited: boolean;
  /** `compromised` entities in no scenario's list (D14). */
  compromiseWrong: number;
  /** This scenario's listed victims the run did not mark `compromised`. */
  compromiseMissed: number;
  compromiseExpected: number;
  openQuestion: boolean;
  /** At or below the false-positive bound: the basis, or `none`. Absent above it. */
  benignBasis?: string;
  wouldFlipItems: number;
  wouldFlipNotChecked: number;
  wouldFlipNotSeen: number;
  /** `not-seen` items whose `cite` is absent or does not resolve. */
  wouldFlipNotSeenUncited: number;
}

/**
 * The D14 figures for one completed result, or `undefined` when it records none of the contract.
 *
 * `union` is every scenario's `compromisedEntities`, lower-cased: a run that marks another
 * scenario's victim compromised has not invented a compromise, it has met the shared estate.
 * `attacker-controlled` entities count toward neither wrong nor missed, and matching is on the
 * full value, case-insensitively.
 */
export function contractOf(
  result: InvestigationResult,
  scenario: Scenario,
  union: ReadonlySet<string>,
): DrawContract | undefined {
  const summary = result.summary;
  if (summary === undefined) return undefined;
  const recorded =
    result.citations !== undefined ||
    summary.benignBasis !== undefined ||
    summary.wouldFlip !== undefined ||
    summary.openQuestion !== undefined ||
    summary.entities !== undefined;
  if (!recorded) return undefined;

  const unresolved = new Set(result.citations?.unresolvedIds ?? []);
  const resolves = (id: string): boolean => result.citations !== undefined && !unresolved.has(id);
  const resolvedIn = (text: string): string[] => citationIds(text).filter(resolves);
  const kept = new Map((result.citedQueries ?? []).map((entry) => [entry.id, entry]));

  let evidenceCited = 0;
  let tableChecked = 0;
  let tableMatched = 0;
  for (const item of summary.keyEvidence) {
    const ids = resolvedIn(item);
    if (ids.length === 0) continue;
    evidenceCited += 1;
    const tables = ids
      .filter((id) => id.startsWith("q"))
      .flatMap((id) => {
        const kql = kept.get(id)?.kql;
        const table = kql === undefined ? undefined : leadingTable(kql);
        return table === undefined ? [] : [table];
      });
    if (tables.length === 0) continue;
    tableChecked += 1;
    if (
      tables.some((table) =>
        new RegExp(`\\b${table.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(item),
      )
    )
      tableMatched += 1;
  }

  const lean = assessmentOf(summary.tpPercent, summary.benignBasis).lean;
  const why =
    lean === "malicious"
      ? summary.tpReason
      : lean === "undetermined"
        ? `${summary.tpReason}\n${summary.fpReason}`
        : summary.fpReason;

  const marked = new Set(
    (summary.entities ?? [])
      .filter((entity) => entity.state.trim().toLowerCase() === "compromised")
      .map((entity) => entity.value.trim().toLowerCase()),
  );
  const expected = (scenario.compromisedEntities ?? []).map((value) => value.toLowerCase());
  const flips = summary.wouldFlip ?? [];
  const notSeen = flips.filter((item) => item.status === "not-seen");

  return {
    citationsResolved: result.citations?.resolved ?? 0,
    citationsUnresolved: result.citations?.unresolved ?? 0,
    citationsRecorded: result.citations !== undefined,
    evidenceItems: summary.keyEvidence.length,
    evidenceCited,
    tableChecked,
    tableMatched,
    whyUncited: resolvedIn(why).length === 0,
    compromiseWrong: [...marked].filter((value) => !union.has(value)).length,
    compromiseMissed: expected.filter((value) => !marked.has(value)).length,
    compromiseExpected: expected.length,
    openQuestion: summary.openQuestion !== undefined,
    ...(bandOf(summary.tpPercent) === "false-positive"
      ? { benignBasis: summary.benignBasis ?? "none" }
      : {}),
    wouldFlipItems: flips.length,
    wouldFlipNotChecked: flips.filter((item) => item.status === "not-checked").length,
    wouldFlipNotSeen: notSeen.length,
    wouldFlipNotSeenUncited: notSeen.filter(
      (item) => item.cite === undefined || !resolves(item.cite),
    ).length,
  };
}

/** The submit tool's errors in one transcript (PRD-15 D14). */
export function submitRejectionsIn(jsonl: string): number {
  let rejections = 0;
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"submit_investigation"') || !line.includes('"tool_execution_end"'))
      continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (
        event["type"] === "tool_execution_end" &&
        event["toolName"] === "submit_investigation" &&
        event["isError"] === true
      ) {
        rejections += 1;
      }
    } catch {
      // A torn last line of a live transcript is not a rejection.
    }
  }
  return rejections;
}

/** A cell set's D14 figures, summed over its draws (PRD-15 D14). */
export interface ContractSummary {
  /** Completed draws that record the contract. */
  runs: number;
  citationsRecorded: number;
  citationsResolved: number;
  citationsUnresolved: number;
  evidenceItems: number;
  evidenceCited: number;
  tableChecked: number;
  tableMatched: number;
  whyUncited: number;
  compromiseWrong: number;
  /** Draws with at least one wrong compromise. */
  compromiseWrongRuns: number;
  compromiseMissed: number;
  compromiseExpected: number;
  /** Contract draws on inconclusive scenarios, and how many of them asked an open question. */
  inconclusiveRuns: number;
  openQuestions: number;
  /** ≤40 calls by basis, split by scenario truth. */
  benignBasis: Record<Verdict, Record<string, number>>;
  wouldFlipItems: number;
  wouldFlipNotChecked: number;
  wouldFlipNotSeen: number;
  wouldFlipNotSeenUncited: number;
  /** Draws with a trace, and the submit rejections counted in them. */
  traced: number;
  submitRejections: number;
}

export function contractSummary(cells: readonly Cell[]): ContractSummary {
  const sum: ContractSummary = {
    runs: 0,
    citationsRecorded: 0,
    citationsResolved: 0,
    citationsUnresolved: 0,
    evidenceItems: 0,
    evidenceCited: 0,
    tableChecked: 0,
    tableMatched: 0,
    whyUncited: 0,
    compromiseWrong: 0,
    compromiseWrongRuns: 0,
    compromiseMissed: 0,
    compromiseExpected: 0,
    inconclusiveRuns: 0,
    openQuestions: 0,
    benignBasis: { "true-positive": {}, "false-positive": {}, inconclusive: {} },
    wouldFlipItems: 0,
    wouldFlipNotChecked: 0,
    wouldFlipNotSeen: 0,
    wouldFlipNotSeenUncited: 0,
    traced: 0,
    submitRejections: 0,
  };
  for (const cell of cells) {
    for (const draw of cell.draws) {
      if (draw.submitRejections !== undefined) {
        sum.traced += 1;
        sum.submitRejections += draw.submitRejections;
      }
      const contract = draw.contract;
      if (contract === undefined) continue;
      sum.runs += 1;
      if (contract.citationsRecorded) {
        sum.citationsRecorded += 1;
        sum.citationsResolved += contract.citationsResolved;
        sum.citationsUnresolved += contract.citationsUnresolved;
        sum.evidenceItems += contract.evidenceItems;
        sum.evidenceCited += contract.evidenceCited;
        sum.tableChecked += contract.tableChecked;
        sum.tableMatched += contract.tableMatched;
        if (contract.whyUncited) sum.whyUncited += 1;
      }
      sum.compromiseWrong += contract.compromiseWrong;
      if (contract.compromiseWrong > 0) sum.compromiseWrongRuns += 1;
      sum.compromiseMissed += contract.compromiseMissed;
      sum.compromiseExpected += contract.compromiseExpected;
      if (cell.verdict === "inconclusive") {
        sum.inconclusiveRuns += 1;
        if (contract.openQuestion) sum.openQuestions += 1;
      }
      if (contract.benignBasis !== undefined) {
        const split = sum.benignBasis[cell.verdict];
        split[contract.benignBasis] = (split[contract.benignBasis] ?? 0) + 1;
      }
      sum.wouldFlipItems += contract.wouldFlipItems;
      sum.wouldFlipNotChecked += contract.wouldFlipNotChecked;
      sum.wouldFlipNotSeen += contract.wouldFlipNotSeen;
      sum.wouldFlipNotSeenUncited += contract.wouldFlipNotSeenUncited;
    }
  }
  return sum;
}

export interface Cell {
  conditionId: string;
  scenarioId: string;
  verdict: Verdict;
  expectedImpact: string;
  target: Target;
  draws: Draw[];
  /** The percentages that entered the score, failures included at the base rate. */
  probabilities: number[];
  score: CellScore;
  bandPass: boolean;
  legacyBandPass: boolean;
  impactOk: number;
  impactScored: number;
  failed: number;
  /**
   * Flag-on draws whose schema coverage `failed` (PRD-13 D15). Counted here and left out of
   * `draws` and the score: such a draw saw flag-off context, so it measures the other condition.
   */
  coverageFailed: number;
}

export interface ConditionReport {
  condition: Condition;
  cells: Cell[];
  runIds: string[];
  /** Runs that produced no draw at all — a whole condition that failed to start. */
  runLevelFailures: { runId: string; errorName: string }[];
  covered: number;
  draws: number;
  failedDraws: number;
  /** Flag-on draws left out of the scores because coverage failed (PRD-13 D15). */
  coverageFailedDraws: number;
  brier: number;
  referenceBrier: number;
  skill: number;
  bandDirection: number;
  legacyBandDirection: number;
  meanDurationMs: number;
  totalCostUsd?: number;
}

export interface SkippedRun {
  file: string;
  reason: string;
}

export interface Buckets {
  /** 140 of the 154 alerts have no ground truth. Silent, and correct. */
  noGroundTruth: number;
  /** Completed but carrying no summary — counted and reported, never silently dropped. */
  noSummary: number;
  failed: number;
  scored: number;
}

/**
 * A failed investigation answers the base rate (PRD-6 §6.5).
 *
 * It therefore lands at exactly zero skill, needs no special case anywhere in aggregation, and
 * raises the denominator — which is the whole point. Dropping failures let a model that timed out
 * on 13 of 14 alerts print `direction 1/1` with a *better* mean latency, because the 600 s timeouts
 * were absent from both.
 */
export function failedDrawProbability(baseRate: number): number {
  return baseRate * 100;
}

function isVerdict(value: string): value is Verdict {
  return value === "true-positive" || value === "false-positive" || value === "inconclusive";
}

/** A stable name for the exact set a number was computed over (PRD-6 §6.9). */
export function runSetFingerprint(runIds: readonly string[]): string {
  return createHash("sha256")
    .update([...runIds].toSorted().join("\n"))
    .digest("hex")
    .slice(0, 12);
}

export interface BuildInput {
  runs: InvestigationRun[];
  scenarios: Scenario[];
  baseRate: number;
  /**
   * `submit_investigation` rejections per traced result, keyed `<runId>::<alertId>` (D14). The
   * caller reads the traces; a result with no entry has no trace.
   */
  submitRejections?: ReadonlyMap<string, number>;
}

export interface BuiltReport {
  conditions: ConditionReport[];
  buckets: Buckets;
  /** Alert ids that appeared in a run and matched no scenario — D7's silent zero, made loud. */
  unjoinedAlertIds: string[];
  conditionsById: Map<string, Condition>;
  drawsByRun: Map<string, Draw[]>;
}

/**
 * Group every run into `(condition, scenario)` cells holding every repeat.
 *
 * Three things this deliberately does not do, each of which was a defect:
 * it does not key on `model.id` (**D1**), it does not keep only the latest draw per scenario
 * (**D2**), and it does not skip steered runs (**D10**) — a premise is part of the condition, so a
 * steered run cannot contaminate a baseline cell without also being a different condition.
 */
export function buildReport(input: BuildInput): BuiltReport {
  const { runs, scenarios, baseRate } = input;
  const byAlert = new Map(scenarios.map((scenario) => [scenario.startingAlertId, scenario]));
  const union = new Set(
    scenarios.flatMap((scenario) =>
      (scenario.compromisedEntities ?? []).map((value) => value.toLowerCase()),
    ),
  );
  const buckets: Buckets = { noGroundTruth: 0, noSummary: 0, failed: 0, scored: 0 };
  const unjoined = new Set<string>();

  const conditionsById = new Map<string, Condition>();
  const runsByCondition = new Map<string, string[]>();
  const drawsByCell = new Map<string, Draw[]>();
  const drawsByRun = new Map<string, Draw[]>();
  const runLevelFailures = new Map<string, { runId: string; errorName: string }[]>();
  const coverageFailedByCell = new Map<string, number>();

  for (const run of runs) {
    const condition = conditionOf(run);
    conditionsById.set(condition.id, condition);
    runsByCondition.set(condition.id, [...(runsByCondition.get(condition.id) ?? []), run.runId]);

    // A sweep that died before investigating anything (PRD-5 §5.2) is a condition with no draws,
    // not an absence. Without this a whole configuration can fail and the report say nothing.
    if (run.status === "failed" && run.results.length === 0) {
      runLevelFailures.set(condition.id, [
        ...(runLevelFailures.get(condition.id) ?? []),
        { runId: run.runId, errorName: run.error?.name ?? "UnknownError" },
      ]);
    }

    for (const result of run.results) {
      const scenario = byAlert.get(result.alertId);
      if (!scenario) {
        buckets.noGroundTruth += 1;
        unjoined.add(result.alertId);
        continue;
      }
      if (result.status === "completed" && result.summary === undefined) {
        buckets.noSummary += 1;
        continue;
      }

      const contract =
        result.status === "completed" ? contractOf(result, scenario, union) : undefined;
      const rejections = input.submitRejections?.get(`${run.runId}::${result.alertId}`);
      const draw: Draw = {
        conditionId: condition.id,
        scenarioId: scenario.id,
        runId: run.runId,
        status: result.status,
        durationMs: result.durationMs,
        ...(result.summary === undefined ? {} : { tpPercent: result.summary.tpPercent }),
        ...(result.summary?.impact === undefined ? {} : { actualImpact: result.summary.impact }),
        ...(result.error === undefined ? {} : { errorName: result.error.name }),
        ...(result.turns === undefined ? {} : { turns: result.turns }),
        ...(result.toolCalls === undefined ? {} : { toolCalls: result.toolCalls }),
        ...(result.usage?.costUsd === undefined ? {} : { costUsd: result.usage.costUsd }),
        ...(result.usage?.totalTokens === undefined
          ? {}
          : { totalTokens: result.usage.totalTokens }),
        ...(contract === undefined ? {} : { contract }),
        ...(rejections === undefined ? {} : { submitRejections: rejections }),
      };

      const key = `${condition.id}::${scenario.id}`;
      const coverageFailed =
        run.config?.schemaCoverage === true &&
        Object.values(result.schemaCoverage ?? {}).some((record) => record.outcome === "failed");
      if (coverageFailed) {
        coverageFailedByCell.set(key, (coverageFailedByCell.get(key) ?? 0) + 1);
        continue;
      }

      if (result.status === "failed") buckets.failed += 1;
      else buckets.scored += 1;

      drawsByCell.set(key, [...(drawsByCell.get(key) ?? []), draw]);
      drawsByRun.set(run.runId, [...(drawsByRun.get(run.runId) ?? []), draw]);
    }
  }

  const cellsByCondition = new Map<string, Cell[]>();
  for (const [key, draws] of drawsByCell) {
    const scenarioId = key.split("::")[1] ?? "";
    const scenario = scenarios.find((candidate) => candidate.id === scenarioId);
    if (!scenario || !isVerdict(scenario.verdict)) continue;
    const target = targetFor(scenario.verdict);
    const probabilities = draws.map((draw) => draw.tpPercent ?? failedDrawProbability(baseRate));
    const score = cellScore(probabilities, target);
    const impactDraws = draws.filter((draw) => draw.actualImpact !== undefined);

    const cell: Cell = {
      conditionId: draws[0]?.conditionId ?? "",
      scenarioId,
      verdict: scenario.verdict,
      expectedImpact: scenario.impact,
      target,
      draws,
      probabilities,
      score,
      // A band is a property of the cell's median answer: with repeats there is no single
      // percentage to test, and the median is the draw a reader would quote.
      bandPass: bandOk(scenario.verdict, score.median, BANDS),
      legacyBandPass: bandOk(scenario.verdict, score.median, LEGACY_BANDS),
      impactOk: impactDraws.filter((draw) => draw.actualImpact === scenario.impact).length,
      impactScored: impactDraws.length,
      failed: draws.filter((draw) => draw.status === "failed").length,
      coverageFailed: coverageFailedByCell.get(key) ?? 0,
    };
    cellsByCondition.set(cell.conditionId, [
      ...(cellsByCondition.get(cell.conditionId) ?? []),
      cell,
    ]);
  }

  const conditions: ConditionReport[] = [];
  for (const condition of conditionsById.values()) {
    const cells = (cellsByCondition.get(condition.id) ?? []).toSorted((a, b) =>
      a.scenarioId.localeCompare(b.scenarioId),
    );
    const draws = cells.flatMap((cell) => cell.draws);
    const brier =
      cells.length === 0
        ? 0
        : cells.reduce((sum, cell) => sum + cell.score.score, 0) / cells.length;
    // Over the covered scenarios only, against a base rate computed over all of them (PRD-6 §6.3).
    const reference =
      cells.length === 0
        ? 0
        : cells.reduce((sum, cell) => sum + (baseRate - cell.target) ** 2, 0) / cells.length;
    const costs = draws.filter((draw) => draw.costUsd !== undefined);

    conditions.push({
      condition,
      cells,
      runIds: [...new Set(runsByCondition.get(condition.id) ?? [])],
      runLevelFailures: runLevelFailures.get(condition.id) ?? [],
      covered: cells.length,
      draws: draws.length,
      failedDraws: draws.filter((draw) => draw.status === "failed").length,
      coverageFailedDraws: [...coverageFailedByCell]
        .filter(([key]) => key.startsWith(`${condition.id}::`))
        .reduce((sum, [, count]) => sum + count, 0),
      brier,
      referenceBrier: reference,
      skill: reference === 0 ? 0 : 1 - brier / reference,
      bandDirection: cells.filter((cell) => cell.bandPass).length,
      legacyBandDirection: cells.filter((cell) => cell.legacyBandPass).length,
      meanDurationMs:
        draws.length === 0
          ? 0
          : draws.reduce((sum, draw) => sum + draw.durationMs, 0) / draws.length,
      ...(costs.length === 0
        ? {}
        : { totalCostUsd: costs.reduce((sum, draw) => sum + (draw.costUsd ?? 0), 0) }),
    });
  }

  conditions.sort((a, b) => b.covered - a.covered || a.condition.id.localeCompare(b.condition.id));

  return {
    conditions,
    buckets,
    unjoinedAlertIds: [...unjoined].toSorted(),
    conditionsById,
    drawsByRun,
  };
}

/** Cells short of `target` draws, and how many investigations would close the gap (PRD-6 §6.12). */
export interface Gap {
  conditionId: string;
  label: string;
  scenarioId: string;
  have: number;
  need: number;
}

export const READY_AT = 3;

export function gapsFor(
  report: BuiltReport,
  scenarios: readonly Scenario[],
  labels: Map<string, string>,
  target = READY_AT,
): Gap[] {
  const gaps: Gap[] = [];
  for (const condition of report.conditions) {
    // A condition that never reached a scenario needs all of them, so the gap is over the corpus
    // rather than over what it happens to cover — otherwise "ready" would mean "gave up early".
    const byScenario = new Map(condition.cells.map((cell) => [cell.scenarioId, cell.draws.length]));
    for (const scenario of scenarios) {
      const have = byScenario.get(scenario.id) ?? 0;
      if (have >= target) continue;
      gaps.push({
        conditionId: condition.condition.id,
        label: labels.get(condition.condition.id) ?? condition.condition.id,
        scenarioId: scenario.id,
        have,
        need: target - have,
      });
    }
  }
  return gaps;
}
