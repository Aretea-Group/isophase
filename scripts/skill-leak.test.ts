import { describe, expect, test } from "bun:test";

import { SKILLS } from "../apps/investigator/src/skills.ts";
import { loadScenarios } from "../apps/mock-sentinel/src/scenarios/scenarios.ts";
import { GENERATED_COLUMNS } from "../apps/mock-sentinel/src/telemetry/manifest.generated.ts";

/**
 * PRD-13 AC4: no skill leaks the answer key.
 *
 * The skills are force-loaded into every investigation, so anything here that a scored scenario
 * depends on — an entity, a table its deciding query reads, the shape of that query — would be an
 * answer smuggled into the prompt. It lives under `scripts/` because it has to read
 * `fixtures/scenarios/`, which nothing on the agent side may (`AGENTS.md` §3).
 */

const SKILL_TEXT = Object.values(SKILLS).map((skill) => ({ name: skill.name, body: skill.body }));

/** Words KQL owns. Everything else that looks like a name is an identifier literal. */
const KQL_WORDS = new Set([
  "and",
  "asc",
  "by",
  "contains",
  "count",
  "desc",
  "distinct",
  "endswith",
  "extend",
  "has",
  "in",
  "join",
  "kind",
  "let",
  "limit",
  "not",
  "on",
  "or",
  "order",
  "project",
  "search",
  "sort",
  "startswith",
  "summarize",
  "take",
  "top",
  "union",
  "where",
  "withsource",
]);

/**
 * A KQL line with every string, number and identifier literal replaced by a placeholder, so two
 * queries of the same shape compare equal whatever they name.
 */
export function kqlShape(line: string): string {
  return line
    .replaceAll(/@?"(?:[^"\\]|\\.)*"|@?'(?:[^'\\]|\\.)*'/g, " S ")
    .replaceAll(/\b\d+(?:\.\d+)?[a-z]*\b/gi, " N ")
    .replaceAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (word) =>
      KQL_WORDS.has(word.toLowerCase()) ? word.toLowerCase() : "I",
    )
    .replaceAll(/\s+/g, " ")
    .trim();
}

/** The KQL a skill quotes: single-quoted spans that read as a query or a pipeline stage. */
function quotedKql(body: string): string[] {
  return [...body.matchAll(/'([^'\n]+)'/g)]
    .map((match) => match[1] ?? "")
    .filter(
      (span) => span.includes("|") || /^(?:search|union|summarize|where|project)\b/.test(span),
    );
}

describe("PRD-13 AC4 — the skills carry nothing from the answer key", async () => {
  const scenarios = await loadScenarios();
  const labTables = Object.keys(GENERATED_COLUMNS);

  test("the guard has something to guard", () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(14);
    expect(SKILL_TEXT.length).toBe(3);
  });

  test("no skill names a scored scenario's key entity", () => {
    for (const scenario of scenarios) {
      for (const entity of [...scenario.keyEntities, ...(scenario.compromisedEntities ?? [])]) {
        for (const skill of SKILL_TEXT) {
          expect({ skill: skill.name, entity, found: skill.body.includes(entity) }).toMatchObject({
            found: false,
          });
        }
      }
    }
  });

  test("no skill names a table a scenario's deciding query reads", () => {
    const decisive = new Set(
      scenarios.flatMap((scenario) =>
        scenario.discriminatingEvidence.flatMap((evidence) =>
          labTables.filter((table) => new RegExp(`\\b${table}\\b`).test(evidence.kql)),
        ),
      ),
    );
    expect(decisive.size).toBeGreaterThan(0);
    for (const table of decisive) {
      for (const skill of SKILL_TEXT) {
        expect({
          skill: skill.name,
          table,
          found: new RegExp(`\\b${table}\\b`).test(skill.body),
        }).toMatchObject({ found: false });
      }
    }
  });

  test("no KQL line in a skill has the shape of a scenario query line", () => {
    const scenarioShapes = new Set(
      scenarios.flatMap((scenario) =>
        scenario.discriminatingEvidence.flatMap((evidence) =>
          evidence.kql
            .split("\n")
            .map(kqlShape)
            .filter((shape) => shape !== ""),
        ),
      ),
    );
    const skillLines = SKILL_TEXT.flatMap((skill) =>
      quotedKql(skill.body).map((line) => ({ skill: skill.name, line, shape: kqlShape(line) })),
    );
    expect(skillLines.length).toBeGreaterThan(0);
    for (const entry of skillLines) {
      expect({ ...entry, leaks: scenarioShapes.has(entry.shape) }).toMatchObject({ leaks: false });
    }
  });

  test("the shape normaliser treats literals as placeholders", () => {
    expect(kqlShape("T | where User == 'adele' | summarize n=count() by Ip")).toBe(
      kqlShape("Other | where Name == 'bob' | summarize total=count() by Host"),
    );
    expect(kqlShape("T | take 5")).not.toBe(kqlShape("T | count"));
  });
});
