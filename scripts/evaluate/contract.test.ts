import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { readRun } from "../../apps/console/src/data/runs.ts";
import { caseLines, toCaseView } from "../../apps/console/src/view/case.ts";
import { linesText } from "../../apps/console/src/view/format.ts";
import {
  InvestigationRun,
  type InvestigationResult,
} from "../../apps/investigator/src/contracts/run.ts";
import { findingsComment } from "../../apps/investigator/src/publish.ts";
import { loadScenarios, type Scenario } from "../../apps/mock-sentinel/src/scenarios/scenarios.ts";
import {
  buildReport,
  contractOf,
  contractSummary,
  submitRejectionsIn,
  type BuiltReport,
} from "./report.ts";
import { baseRate, type Verdict } from "./scoring.ts";

/**
 * PRD-15 D14 — `evaluate` reports the contract and scores the same.
 *
 * `scripts/` is the one tree that may join a run to the answer key (AGENTS.md §3), which is why the
 * scenarios are read here and nowhere on the agent's side.
 */

const ROOT = join(import.meta.dir, "..", "..");
const scenarios = await loadScenarios();
const rate = baseRate(scenarios.map((scenario) => scenario.verdict as Verdict));
const union = new Set(
  scenarios.flatMap((scenario) => (scenario.compromisedEntities ?? []).map((v) => v.toLowerCase())),
);

function scenarioById(id: string): Scenario {
  const found = scenarios.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no scenario ${id}`);
  return found;
}

/** Every run artifact under `dir`, parsed by the investigator's own schema and by the console's. */
async function runsIn(
  dir: string,
): Promise<{ file: string; run: InvestigationRun; read: Awaited<ReturnType<typeof readRun>> }[]> {
  const files = readdirSync(join(ROOT, dir))
    .filter((name) => name.endsWith(".json") && name !== "corrupt.json")
    .toSorted();
  return Promise.all(
    files.map(async (name) => {
      const file = join(ROOT, dir, name);
      return {
        file,
        run: InvestigationRun.parse(await Bun.file(file).json()),
        read: await readRun(file),
      };
    }),
  );
}

/** Each cell as it prints: scenario, draws, score, impact, band. */
function cells(report: BuiltReport): string[] {
  return report.conditions
    .flatMap((condition) => condition.cells)
    .map(
      (cell) =>
        `${cell.scenarioId} [${cell.probabilities.join(",")}] ${cell.score.score.toFixed(3)} ` +
        `impact ${cell.impactOk}/${cell.impactScored} ${cell.bandPass ? "PASS" : "FAIL"}`,
    )
    .toSorted();
}

/**
 * The fixtures and the cells `bun run evaluate --runs <dir>` printed for them at 80915dc, before
 * PRD-15 Phase 3 touched `evaluate`.
 */
const FIXTURES: { dir: string; before: string[] }[] = [
  {
    dir: "apps/investigator/test/fixtures/runs",
    before: [
      "disabled-account-signins [92] 0.006 impact 0/1 PASS",
      "disabled-account-signins [95] 0.003 impact 0/0 PASS",
      "model-evasion-attempts [65] 0.122 impact 0/1 PASS",
      "model-evasion-attempts [65] 0.122 impact 0/1 PASS",
    ],
  },
  {
    dir: "apps/console/test/fixtures/runs",
    before: [
      "mirage-account-takeover [99] 0.000 impact 1/1 PASS",
      "soc-fw-rdp-brute-force [94] 0.004 impact 1/1 PASS",
      "soc-fw-rdp-brute-force [99] 0.000 impact 0/0 PASS",
    ],
  },
  {
    dir: "apps/console/test/fixtures/prd15/runs",
    before: ["aws-bob-jones-readonly [20] 0.040 impact 1/1 PASS"],
  },
  // The hand-written maximum-length run joins no scenario: it parses, and scores nothing.
  { dir: "apps/console/test/fixtures/prd15/max/runs", before: [] },
];

describe("PRD-15 AC14 — Given gen-1…gen-5 and the existing console fixtures, When the console and evaluate read them, Then they parse, score as before, and render only the sections they can", () => {
  test("gen-1…gen-5 are the generations this covers", () => {
    const names = readdirSync(join(ROOT, FIXTURES[0]?.dir ?? "")).toSorted();
    expect(names.filter((name) => /^gen-[1-5]-/.test(name))).toHaveLength(5);
  });

  for (const { dir, before } of FIXTURES) {
    test(`${dir}: both readers parse every artifact`, async () => {
      for (const { file, read } of await runsIn(dir)) {
        expect("issue" in read ? `${file}: ${read.issue}` : "ok").toBe("ok");
      }
    });

    test(`${dir}: evaluate scores as before`, async () => {
      const runs = (await runsIn(dir)).map((entry) => entry.run);
      expect(cells(buildReport({ runs, scenarios, baseRate: rate }))).toEqual(before);
    });

    test(`${dir}: the console and the comment render only the sections the run can supply`, async () => {
      for (const { file, run, read } of await runsIn(dir)) {
        if ("issue" in read) throw new Error(read.issue);
        for (const [at, result] of run.results.entries()) {
          const summary = result.summary;
          const consoleResult = read.results[at];
          if (summary === undefined || consoleResult === undefined) continue;
          const has = {
            wouldFlip: (summary.wouldFlip ?? []).length > 0,
            openQuestion: summary.openQuestion !== undefined,
            entities: (summary.entities ?? []).length > 0,
            compromised: (summary.entities ?? []).some((e) => e.state === "compromised"),
            citations: result.citations !== undefined,
            lookedAt:
              (result.citedQueries ?? []).some((entry) => entry.kql !== undefined) ||
              Object.keys(result.queryOutcomes ?? {}).length > 0,
          };

          const tab = linesText(
            caseLines(
              toCaseView({ result: consoleResult, live: false, width: 68, expanded: new Set() }),
              -1,
              68,
            ),
          );
          expect({ file, wouldFlip: tab.includes("WOULD FLIP") }).toEqual({
            file,
            wouldFlip: has.wouldFlip,
          });
          expect({ file, open: tab.includes("STILL OPEN") }).toEqual({
            file,
            open: has.openQuestion,
          });
          if (!has.citations) expect(tab).not.toContain("uncited");

          const full = findingsComment(result.alertId, summary, undefined, result);
          const brief = findingsComment(result.alertId, summary, 1_000, result);
          expect({ file, section: full.includes("\n\nEntities:\n") }).toEqual({
            file,
            section: has.entities,
          });
          expect({ file, section: full.includes("\n\nLooked at:\n") }).toEqual({
            file,
            section: has.lookedAt,
          });
          expect({ file, section: full.includes("\n\nWould flip:\n") }).toEqual({
            file,
            section: has.wouldFlip,
          });
          expect({ file, section: full.includes("\n\nStill open") }).toEqual({
            file,
            section: has.openQuestion,
          });
          expect({ file, section: brief.includes("\n\nCompromised: ") }).toEqual({
            file,
            section: has.compromised,
          });
          expect(brief).not.toContain("Looked at");

          // evaluate reports the contract only for a result that records it.
          const recorded =
            has.citations ||
            has.entities ||
            has.wouldFlip ||
            has.openQuestion ||
            !!summary.benignBasis;
          expect({
            file,
            contract: contractOf(result, scenarios[0] as Scenario, union) !== undefined,
          }).toEqual({ file, contract: recorded });
        }
      }
    });
  }

  test("only the hand-written maximum-length run records the contract", async () => {
    const recorded = [];
    const all = (await Promise.all(FIXTURES.map(({ dir }) => runsIn(dir)))).flat();
    for (const { file, run } of all) {
      for (const result of run.results) {
        if (contractOf(result, scenarios[0] as Scenario, union) !== undefined) recorded.push(file);
      }
    }
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toContain("prd15/max/runs/");
  });
});

/** A completed result on `scenarioId`'s alert, carrying `summary` over a plain base. */
function resultOn(
  scenarioId: string,
  summary: Partial<NonNullable<InvestigationResult["summary"]>>,
  extra: Partial<InvestigationResult> = {},
): InvestigationResult {
  return {
    alertId: scenarioById(scenarioId).startingAlertId,
    alertTitle: "synthetic",
    status: "completed",
    startedAt: "2026-12-21T10:00:00.000Z",
    completedAt: "2026-12-21T10:00:00.000Z",
    durationMs: 1_000,
    summary: {
      tpPercent: 15,
      tpReason: "against",
      fpPercent: 85,
      fpReason: "for",
      whatHappened: "w",
      keyEvidence: [],
      ...summary,
    },
    ...extra,
  };
}

describe("PRD-15 D14 — one draw's contract figures", () => {
  test("a bob.jones run marking mirage compromised and 203.0.113.77 attacker-controlled shows no wrong compromise", () => {
    const contract = contractOf(
      resultOn("aws-bob-jones-readonly", {
        entities: [
          { value: "mirage", kind: "account", state: "compromised" },
          { value: "203.0.113.77", kind: "ip", state: "attacker-controlled" },
          { value: "bob.jones", kind: "account", state: "clean" },
        ],
      }),
      scenarioById("aws-bob-jones-readonly"),
      union,
    );
    expect(contract?.compromiseWrong).toBe(0);
    expect(contract?.compromiseMissed).toBe(0);
    expect(contract?.compromiseExpected).toBe(0);
  });

  test("missed compromise is against the scenario's own list, wrong against the union, matched in full and case-insensitively", () => {
    const takeover = scenarioById("mirage-account-takeover");
    const marked = (values: [string, string][]) =>
      contractOf(
        resultOn(
          takeover.id,
          { entities: values.map(([value, state]) => ({ value, kind: "account", state })) },
          { citations: { resolved: 0, unresolved: 0, unresolvedIds: [] } },
        ),
        takeover,
        union,
      );
    // Full value, any case: the listed victim is not missed.
    expect(marked([["MIRAGE@pkwork.onmicrosoft.com", "compromised"]])?.compromiseMissed).toBe(0);
    // A prefix is not the value: "mirage" is another scenario's victim, so not wrong, but this
    // scenario's own victim is missed.
    const prefix = marked([["mirage", "compromised"]]);
    expect(prefix?.compromiseMissed).toBe(1);
    expect(prefix?.compromiseWrong).toBe(0);
    // Attacker-controlled counts toward neither; a value in no list is a wrong compromise.
    const wrong = marked([
      ["mirage@pkwork.onmicrosoft.com", "attacker-controlled"],
      ["bob.jones", "compromised"],
    ]);
    expect(wrong?.compromiseMissed).toBe(1);
    expect(wrong?.compromiseWrong).toBe(1);
  });

  test("citations, table match, the uncited Why and the wouldFlip counts read the result's own citations", () => {
    const contract = contractOf(
      resultOn(
        "aws-bob-jones-readonly",
        {
          tpPercent: 20,
          fpPercent: 80,
          benignBasis: "nothing-found",
          tpReason: "Adjacent address [q2].",
          fpReason: "Only documentation said so [q9].",
          keyEvidence: [
            "AWSCloudTrail: every session MFA-authenticated [q1].",
            "SigninLogs held nothing [q2].",
            "A vendor page [w1].",
            "No citation here.",
            "Beyond the kept eight [q12].",
          ],
          wouldFlip: [
            { expect: "a", status: "not-seen", cite: "q1" },
            { expect: "b", status: "not-seen", cite: "q9" },
            { expect: "c", status: "not-seen" },
            { expect: "d", status: "not-checked" },
          ],
        },
        {
          citations: { resolved: 5, unresolved: 1, unresolvedIds: ["q9"] },
          citedQueries: [
            { id: "q1", kql: "AWSCloudTrail | where UserIdentityUserName == 'bob.jones'" },
            { id: "q2", kql: "let t = ago(1d); AWSCloudTrail | where TimeGenerated > t" },
            { id: "w1", query: "aws readonly" },
          ],
        },
      ),
      scenarioById("aws-bob-jones-readonly"),
      union,
    );
    expect(contract).toMatchObject({
      citationsResolved: 5,
      citationsUnresolved: 1,
      evidenceItems: 5,
      // q1, q2, w1 and the unkept q12 resolve; nothing else does.
      evidenceCited: 4,
      // q1 and q2 are kept with their KQL; the item citing q2 names SigninLogs, not AWSCloudTrail.
      tableChecked: 2,
      tableMatched: 1,
      // At 20% the Why is fpReason, and its only token is unresolved.
      whyUncited: true,
      benignBasis: "nothing-found",
      wouldFlipItems: 4,
      wouldFlipNotChecked: 1,
      wouldFlipNotSeen: 3,
      wouldFlipNotSeenUncited: 2,
    });
  });

  test("the benignBasis split counts ≤40 calls by scenario truth, `none` where a call has no basis", () => {
    const report = buildReport({
      runs: [
        {
          runId: "r1",
          startedAt: "2026-12-21T10:00:00.000Z",
          completedAt: "2026-12-21T10:00:00.000Z",
          model: { provider: "openai", id: "m" },
          limits: { maxTurns: 10, timeoutMs: 1_000 },
          results: [
            resultOn("aws-bob-jones-readonly", { benignBasis: "authorised-activity" }),
            resultOn("ransomware-srv-dc01", { benignBasis: "nothing-found" }),
            resultOn(
              "sunburst-domain-inconclusive",
              { tpPercent: 50, fpPercent: 50, openQuestion: { ask: "?", who: "t2" } },
              { citations: { resolved: 0, unresolved: 0, unresolvedIds: [] } },
            ),
            resultOn(
              "aws-jane-smith-readonly",
              {},
              { citations: { resolved: 0, unresolved: 0, unresolvedIds: [] } },
            ),
          ],
        },
      ],
      scenarios,
      baseRate: rate,
      submitRejections: new Map([
        [`r1::${scenarioById("ransomware-srv-dc01").startingAlertId}`, 2],
      ]),
    });
    const summary = contractSummary(report.conditions.flatMap((condition) => condition.cells));
    expect(summary.runs).toBe(4);
    expect(summary.benignBasis).toEqual({
      "true-positive": { "nothing-found": 1 },
      "false-positive": { "authorised-activity": 1, none: 1 },
      inconclusive: {},
    });
    expect([summary.openQuestions, summary.inconclusiveRuns]).toEqual([1, 1]);
    expect([summary.submitRejections, summary.traced]).toEqual([2, 1]);
  });

  test("submit rejections are the submit tool's errors in the trace, nothing else", () => {
    const jsonl = [
      JSON.stringify({
        type: "tool_execution_end",
        toolName: "submit_investigation",
        isError: true,
      }),
      JSON.stringify({
        type: "tool_execution_end",
        toolName: "submit_investigation",
        isError: false,
      }),
      JSON.stringify({
        type: "tool_execution_start",
        toolName: "submit_investigation",
        isError: true,
      }),
      JSON.stringify({
        type: "tool_execution_end",
        toolName: "query_security_data",
        isError: true,
      }),
      JSON.stringify({
        type: "tool_execution_end",
        toolName: "submit_investigation",
        isError: true,
      }),
      '{"type":"tool_execution_end","toolName":"submit_investigation","isErr',
    ].join("\n");
    expect(submitRejectionsIn(jsonl)).toBe(2);
  });
});
