import { describe, expect, test } from "bun:test";

import kqlInvestigationText from "../skills/kql-investigation/SKILL.md" with { type: "text" };
import { computePromptHash } from "../src/provenance.ts";
import { parseSkill, renderSkill, SKILLS } from "../src/skills.ts";
import {
  createDefenderSourceBundle,
  createSentinelSourceBundle,
  type SecuritySourceProfile,
} from "../src/source-profile.ts";

const SENTINEL = createSentinelSourceBundle({
  connector: "mock",
  baseUrl: "http://localhost:8787",
}).profile;

const DEFENDER_CONFIG = {
  id: "defender",
  connector: "graph",
  tenantId: "tenant",
  clientId: "client",
  clientSecret: "secret",
} as const;

function skill(frontmatter: string, body = "Body text."): string {
  return `---\n${frontmatter}\n---\n\n${body}\n`;
}

describe("the bundled skills (PRD-13 D2, D5)", () => {
  test("parse at import, each named for its own directory", () => {
    expect(Object.values(SKILLS).map((entry) => entry.name)).toEqual([
      "kql-investigation",
      "sentinel-query",
      "defender-query",
    ]);
    for (const entry of Object.values(SKILLS)) {
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.body).not.toStartWith("---");
    }
  });

  test("the shared skill stays under 350 words (PRD-13 §4.3)", () => {
    expect(SKILLS.kqlInvestigation.body.split(/\s+/).length).toBeLessThan(350);
  });

  test("Defender's row cap is the one placeholder, and rendering fills it", () => {
    expect(SKILLS.defenderQuery.parameters).toEqual(["maxRows"]);
    const rendered = renderSkill(SKILLS.defenderQuery, { maxRows: 77 });
    expect(rendered.section).toContain("at most 77 rows");
    expect(rendered.section).not.toContain("{{");
  });

  test("a rendered section is wrapped in its own self-delimiting tag (D4)", () => {
    const rendered = renderSkill(SKILLS.sentinelQuery);
    expect(rendered.section).toStartWith('<skill name="sentinel-query">\n# Querying Sentinel');
    expect(rendered.section).toEndWith("\n</skill>");
  });

  test("the rule additions G2 names are present", () => {
    const body = SKILLS.kqlInvestigation.body;
    expect(body).toContain("Do not name anything 'first'");
    expect(body).toContain("cut to its first rows");
    expect(body).toContain("one row of zeros");
  });
});

describe("PRD-13 AC3 — malformed skills stop the process, naming the skill", () => {
  test("missing frontmatter", () => {
    expect(() => parseSkill("broken", "No frontmatter here.", [])).toThrow(
      'Skill "broken" is invalid: missing',
    );
  });

  test("frontmatter that is not YAML — the trap the PRD's own drafts fell into", () => {
    // An unquoted `: ` inside a plain scalar is a YAML error, which is why the bundled
    // descriptions are quoted.
    expect(() =>
      parseSkill("broken", skill("name: broken\ndescription: Rules: schema first"), []),
    ).toThrow('Skill "broken" is invalid: frontmatter is not YAML');
  });

  test("a name that does not match the directory", () => {
    expect(() =>
      parseSkill("kql-investigation", skill('name: other\ndescription: "x"'), []),
    ).toThrow('Skill "kql-investigation" is invalid: \'name\' is "other"');
  });

  test("a missing description", () => {
    expect(() => parseSkill("broken", skill("name: broken"), [])).toThrow(
      "Skill \"broken\" is invalid: 'description'",
    );
  });

  test("a placeholder the manifest does not declare", () => {
    expect(() =>
      parseSkill("broken", skill('name: broken\ndescription: "x"', "At most {{maxRows}}."), []),
    ).toThrow('Skill "broken" is invalid: placeholder(s) the manifest does not declare: maxRows');
  });

  test("a malformed placeholder", () => {
    expect(() =>
      parseSkill("broken", skill('name: broken\ndescription: "x"', "At most {{max rows}}."), []),
    ).toThrow('Skill "broken" is invalid: the body has a malformed');
  });

  test("an unfilled placeholder at render time", () => {
    expect(() => renderSkill(SKILLS.defenderQuery)).toThrow(
      'Skill "defender-query" rendered with the wrong parameters: unfilled maxRows',
    );
    expect(() => renderSkill(SKILLS.sentinelQuery, { maxRows: 1 })).toThrow(
      'Skill "sentinel-query" rendered with the wrong parameters: unknown maxRows',
    );
  });
});

function withSkills(profile: SecuritySourceProfile, text: string): SecuritySourceProfile {
  const edited = renderSkill(parseSkill("kql-investigation", text, []));
  return {
    ...profile,
    skills: profile.skills.map((entry) => (entry.name === edited.name ? edited : entry)),
  };
}

function defenderHash(maxRows: number): string {
  return computePromptHash(
    createDefenderSourceBundle({ ...DEFENDER_CONFIG, queryMaxRows: maxRows }).profile,
  );
}

describe("PRD-13 AC3 — the prompt hash covers the rendered skill text", () => {
  const base = computePromptHash(SENTINEL);

  test("a one-byte change to a skill file moves it", () => {
    expect(computePromptHash(withSkills(SENTINEL, kqlInvestigationText))).toBe(base);
    expect(
      computePromptHash(withSkills(SENTINEL, kqlInvestigationText.replace("names.", "names!"))),
    ).not.toBe(base);
  });

  test("a changed placeholder value moves it", () => {
    expect(defenderHash(500)).toBe(defenderHash(500));
    expect(defenderHash(501)).not.toBe(defenderHash(500));
  });

  test("a changed trigger tool moves it", () => {
    expect(
      computePromptHash({ ...SENTINEL, skillActivationTools: ["query_security_data"] }),
    ).not.toBe(base);
  });

  test("the frontmatter description is not model-visible and does not move it", () => {
    // The harness force-loads skills, so nothing ever shows the model a description to choose by.
    const reworded = kqlInvestigationText.replace(
      /^description: ".*"$/m,
      'description: "Reworded."',
    );
    expect(computePromptHash(withSkills(SENTINEL, reworded))).toBe(base);
  });
});
