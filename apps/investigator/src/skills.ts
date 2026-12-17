import defenderQuery from "../skills/defender-query/SKILL.md" with { type: "text" };
import kqlInvestigation from "../skills/kql-investigation/SKILL.md" with { type: "text" };
import sentinelQuery from "../skills/sentinel-query/SKILL.md" with { type: "text" };

/**
 * The query skills, bundled (PRD-13 §4.1 D2, ADR 016 §1).
 *
 * Each skill is an agentskills.io `SKILL.md` under `apps/investigator/skills/<name>/`, imported as
 * text so `bun build` inlines it into `dist/cli.js`. Nothing is discovered on disk at runtime: the
 * prompt hash must be derivable by reading source, and a skills directory read at startup would make
 * the condition key depend on the machine.
 *
 * Every skill is parsed and validated when this module is imported, so a malformed frontmatter or a
 * placeholder the manifest does not declare stops the process at start rather than mid-sweep.
 */

/** A parsed skill: its frontmatter identity and its body, placeholders still unfilled. */
export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  /** The `{{name}}` placeholders the body uses, which a profile must fill when it renders it. */
  readonly parameters: readonly string[];
}

/**
 * A skill as one source profile renders it: the exact text of its Pi system-message section.
 *
 * The profile's `skills` list is what the harness loads and what `computePromptHash` hashes, so
 * the section text here is the single place the two agree on (D6).
 */
export interface SkillRef {
  readonly name: string;
  /** The whole section, `<skill name="…">` wrapper included. */
  readonly section: string;
}

/** Pi section names for skills. `memory:` is reserved for later and not built (D4). */
export const SKILL_SECTION_PREFIX = "skill:";

export function skillSectionName(name: string): string {
  return `${SKILL_SECTION_PREFIX}${name}`;
}

/** agentskills.io: lowercase letters, digits and single hyphens, at most 64 characters. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
/** Anything left that still looks like a placeholder after rendering is a malformed one. */
const PLACEHOLDER_REMNANT = /\{\{|\}\}/;

function placeholdersOf(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""))].toSorted();
}

/**
 * Parse one `SKILL.md` and check it against the manifest entry that imported it.
 *
 * `directory` is the skill's folder name: agentskills.io requires `name` to match it, and the check
 * catches a file copied into a new folder without its frontmatter being updated.
 */
export function parseSkill(directory: string, text: string, parameters: readonly string[]): Skill {
  const fail = (reason: string): never => {
    throw new Error(`Skill "${directory}" is invalid: ${reason}`);
  };

  const match = FRONTMATTER.exec(text);
  if (match === null) return fail("missing '---' frontmatter.");
  let frontmatter: unknown;
  try {
    frontmatter = Bun.YAML.parse(match[1] ?? "");
  } catch (error) {
    return fail(
      `frontmatter is not YAML (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (frontmatter === null || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
    return fail("frontmatter is not a mapping.");
  }
  const fields = frontmatter as Record<string, unknown>;
  const name = fields["name"];
  const description = fields["description"];
  if (typeof name !== "string" || !SKILL_NAME.test(name) || name.length > MAX_NAME_LENGTH) {
    return fail("'name' must be lowercase letters, digits and hyphens, at most 64 characters.");
  }
  if (name !== directory) return fail(`'name' is "${name}" but the directory is "${directory}".`);
  if (
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > MAX_DESCRIPTION_LENGTH
  ) {
    return fail("'description' must be a non-empty string of at most 1024 characters.");
  }
  const allowed = new Set(["name", "description", "metadata", "license", "compatibility"]);
  const unknown = Object.keys(fields).filter((key) => !allowed.has(key));
  if (unknown.length > 0) return fail(`unknown frontmatter field(s): ${unknown.join(", ")}.`);

  const body = text.slice(match[0].length).trim();
  if (body === "") return fail("the body is empty.");

  const used = placeholdersOf(body);
  const declared = [...parameters].toSorted();
  const undeclared = used.filter((placeholder) => !declared.includes(placeholder));
  if (undeclared.length > 0) {
    return fail(`placeholder(s) the manifest does not declare: ${undeclared.join(", ")}.`);
  }
  const unused = declared.filter((parameter) => !used.includes(parameter));
  if (unused.length > 0) {
    return fail(`declared parameter(s) the body never uses: ${unused.join(", ")}.`);
  }
  if (PLACEHOLDER_REMNANT.test(body.replaceAll(PLACEHOLDER, ""))) {
    return fail("the body has a malformed '{{…}}' placeholder.");
  }

  return Object.freeze({ name, description, body, parameters: Object.freeze(declared) });
}

/**
 * Fill a skill's placeholders and wrap it as its section text.
 *
 * Every declared placeholder must be filled and nothing else may be passed: a profile supplying a
 * value the skill no longer uses is as much a drift as a skill using one nobody supplies.
 */
export function renderSkill(
  skill: Skill,
  values: Readonly<Record<string, string | number>> = {},
): SkillRef {
  const supplied = Object.keys(values).toSorted();
  const missing = skill.parameters.filter((parameter) => !supplied.includes(parameter));
  const extra = supplied.filter((key) => !skill.parameters.includes(key));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Skill "${skill.name}" rendered with the wrong parameters: ` +
        [
          missing.length > 0 ? `unfilled ${missing.join(", ")}` : "",
          extra.length > 0 ? `unknown ${extra.join(", ")}` : "",
        ]
          .filter((part) => part !== "")
          .join("; ") +
        ".",
    );
  }
  const body = skill.body.replaceAll(PLACEHOLDER, (_match, key: string) => String(values[key]));
  return Object.freeze({
    name: skill.name,
    section: `<skill name="${skill.name}">\n${body}\n</skill>`,
  });
}

/**
 * The manifest: every bundled skill, and the placeholders each one takes.
 *
 * Adding a skill is a folder under `apps/investigator/skills/` plus one entry here; nothing else
 * finds it.
 */
export const SKILLS = Object.freeze({
  kqlInvestigation: parseSkill("kql-investigation", kqlInvestigation, []),
  sentinelQuery: parseSkill("sentinel-query", sentinelQuery, []),
  defenderQuery: parseSkill("defender-query", defenderQuery, ["maxRows"]),
});
