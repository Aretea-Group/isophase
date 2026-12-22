/**
 * PRD-15 AC12 / D16 — the contract pilot's gate, over the pilot's own runs and traces.
 *
 *   bun scripts/prd15-pilot-gate.ts <runsDir>
 *
 * The gate: the provider rejected no request (every result completed, none with a model error);
 * at least 95% of query steps carry a `purpose`; citations meet A1 — at least 50% of `keyEvidence`
 * items carry a resolved citation, and at least 75% of those cite a query on a table the item
 * names (the cited KQL's leading table, or a `union`'s members — evidence citing only a web result
 * counts against it, since D7 makes web pages context, never evidence); and every run at or below
 * the false-positive bound completed with a `benignBasis`.
 *
 * Reads only the runs it is pointed at, and their traces under `<runsDir>/traces`. Writes nothing.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { BANDS } from "../packages/contracts/src/assessment.ts";
import { citationIds } from "../packages/contracts/src/citations.ts";
import { tablesRead } from "../packages/contracts/src/kql-text.ts";

interface Result {
  alertId: string;
  status: string;
  error?: { name: string; message: string };
  summary?: {
    tpPercent: number;
    keyEvidence: string[];
    benignBasis?: string;
  };
  citations?: { resolved: number; unresolved: number; unresolvedIds: string[] };
  citedQueries?: { id: string; source?: string; kql?: string }[];
}

export interface Gate {
  runs: number;
  completed: number;
  modelErrors: number;
  querySteps: number;
  withPurpose: number;
  evidence: number;
  evidenceCited: number;
  tableMatches: number;
  lowCalls: number;
  lowWithBasis: number;
  pass: boolean;
}

/** Whether an evidence item names a table its cited query reads (D14's table match). */
function namesTable(item: string, kql: string | undefined): boolean {
  if (kql === undefined) return false;
  return tablesRead(kql).some((table) =>
    new RegExp(`\\b${table.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(item),
  );
}

export async function gate(runsDir: string): Promise<Gate> {
  const g: Gate = {
    runs: 0,
    completed: 0,
    modelErrors: 0,
    querySteps: 0,
    withPurpose: 0,
    evidence: 0,
    evidenceCited: 0,
    tableMatches: 0,
    lowCalls: 0,
    lowWithBasis: 0,
    pass: false,
  };
  for (const name of readdirSync(runsDir).filter((file) => file.endsWith(".json"))) {
    // eslint-disable-next-line no-await-in-loop
    const run = (await Bun.file(join(runsDir, name)).json()) as {
      runId: string;
      results: Result[];
    };
    for (const result of run.results) {
      g.runs += 1;
      if (result.status === "completed") g.completed += 1;
      if (result.error?.name === "InvestigationModelError") g.modelErrors += 1;
      const summary = result.summary;
      if (summary !== undefined) {
        const unresolved = new Set(result.citations?.unresolvedIds ?? []);
        // The KQL, not `source`: `source` is the leading table, which a `union` does not have.
        const queries = new Map((result.citedQueries ?? []).map((entry) => [entry.id, entry.kql]));
        for (const item of summary.keyEvidence) {
          g.evidence += 1;
          const ids = citationIds(item).filter((id) => !unresolved.has(id));
          if (ids.length === 0) continue;
          g.evidenceCited += 1;
          if (ids.some((id) => namesTable(item, queries.get(id)))) g.tableMatches += 1;
        }
        if (summary.tpPercent <= BANDS.falsePositiveMax) {
          g.lowCalls += 1;
          if (summary.benignBasis !== undefined) g.lowWithBasis += 1;
        }
      }
      const trace = Bun.file(join(runsDir, "traces", `${run.runId}-${result.alertId}.jsonl`));
      // eslint-disable-next-line no-await-in-loop
      if (!(await trace.exists())) continue;
      // eslint-disable-next-line no-await-in-loop
      for (const line of (await trace.text()).split("\n")) {
        if (!line.includes('"tool_execution_start"') || !line.includes("query_security_data"))
          continue;
        const event = JSON.parse(line) as { toolName?: string; args?: { purpose?: unknown } };
        if (event.toolName !== "query_security_data") continue;
        g.querySteps += 1;
        if (typeof event.args?.purpose === "string" && event.args.purpose !== "")
          g.withPurpose += 1;
      }
    }
  }
  g.pass =
    g.modelErrors === 0 &&
    g.completed === g.runs &&
    g.withPurpose >= 0.95 * g.querySteps &&
    g.evidenceCited >= 0.5 * g.evidence &&
    g.tableMatches >= 0.75 * g.evidenceCited &&
    g.lowWithBasis === g.lowCalls;
  return g;
}

const pct = (part: number, whole: number): string =>
  whole === 0 ? "n/a" : `${((part / whole) * 100).toFixed(0)}%`;

if (import.meta.main) {
  const dir = Bun.argv[2];
  if (dir === undefined) throw new Error("Usage: bun scripts/prd15-pilot-gate.ts <runsDir>");
  const g = await gate(dir);
  console.info(
    `runs ${g.runs}, completed ${g.completed}, model errors ${g.modelErrors}\n` +
      `query steps with a purpose: ${g.withPurpose}/${g.querySteps} (${pct(g.withPurpose, g.querySteps)}, gate ≥95%)\n` +
      `keyEvidence with a resolved citation: ${g.evidenceCited}/${g.evidence} (${pct(g.evidenceCited, g.evidence)}, gate ≥50%)\n` +
      `  of those, citing a query on a table the item names: ${g.tableMatches}/${g.evidenceCited} (${pct(g.tableMatches, g.evidenceCited)}, gate ≥75%)\n` +
      `runs at ≤${BANDS.falsePositiveMax} with a benignBasis: ${g.lowWithBasis}/${g.lowCalls}\n` +
      `gate: ${g.pass ? "PASS" : "FAIL"}`,
  );
  if (!g.pass) process.exitCode = 1;
}
