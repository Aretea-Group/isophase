import { z } from "zod";

import { QueryResponse, SecurityAlert, SecuritySchema } from "@soc/contracts";
import type { SecurityDataSource } from "@soc/sentinel-client";

import { parseSkill, renderSkill } from "../../src/skills.ts";
import type {
  SecuritySourceBundle,
  SecuritySourceProfile,
  SecuritySourceSet,
} from "../../src/source-profile.ts";

export const TEST_QUERY_GUIDANCE =
  "FixtureQL uses MATCH <table> WHERE <column> = <literal> RETURN <columns>. " +
  "Use only listed tables and columns; pipes and Kusto operators are invalid.";

/** A non-KQL source's own skill, through the same parser and renderer the bundled ones use. */
export const TEST_SKILL = renderSkill(
  parseSkill(
    "fixtureql-query",
    `---\nname: fixtureql-query\ndescription: "FixtureQL syntax."\n---\n\n${TEST_QUERY_GUIDANCE}\n`,
    [],
  ),
);

export const TEST_SOURCE_PROFILE: SecuritySourceProfile = Object.freeze({
  kind: "contract-fixture",
  connector: "in-memory",
  target: "fixture-corpus",
  queryLanguage: "fixtureql",
  schemaToolDescription: "Describe FixtureQL tables and their native column types.",
  queryToolDescription: "Run a read-only FixtureQL query and return the raw tabular result.",
  queryParameterDescription: "Read-only FixtureQL query text. Use MATCH ... RETURN syntax.",
  initialContext: Object.freeze({
    alertIntroduction: "Investigate the following Fixture SIEM alert.",
    tablesIntroduction: "These are the FixtureQL tables available for this investigation.",
  }),
  skills: Object.freeze([TEST_SKILL]),
  skillActivationTools: Object.freeze(["get_security_schema", "query_security_data"] as const),
});

export function testSourceBundle(client: SecurityDataSource): SecuritySourceBundle {
  return Object.freeze({ client, profile: TEST_SOURCE_PROFILE });
}

export function testSourceSet(client: SecurityDataSource, id = "fixture"): SecuritySourceSet {
  const primary = testSourceBundle(client);
  return Object.freeze({ sources: new Map([[id, primary]]), primary });
}

/** Source-native shape: deliberately unrelated to Microsoft Sentinel's resource envelope. */
export const FixtureNativeAlert = z.object({
  signalKey: z.string().min(1),
  ruleName: z.string().min(1),
  narrative: z.string(),
  risk: z.string().min(1),
  lifecycle: z.string().min(1),
  detector: z.string().min(1),
  detectedAt: z.iso.datetime(),
  subject: z.object({ kind: z.string().min(1), value: z.string().min(1) }),
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export type FixtureNativeAlert = z.infer<typeof FixtureNativeAlert>;

export const FIXTURE_NATIVE_ALERT: FixtureNativeAlert = FixtureNativeAlert.parse({
  signalKey: "fixture-alert-1",
  ruleName: "Privileged identity used from an unmanaged console",
  narrative: "A privileged account opened a console session from an unmanaged device.",
  risk: "urgent",
  lifecycle: "open",
  detector: "fixture.identity.console",
  detectedAt: "2026-08-23T12:00:00.000Z",
  subject: { kind: "identity", value: "casey.admin" },
  facts: { managedDevice: false, sessionCount: 3, region: "eu-central" },
});

export function normaliseFixtureAlert(native: FixtureNativeAlert) {
  return SecurityAlert.parse({
    id: native.signalKey,
    title: native.ruleName,
    description: native.narrative,
    severity: native.risk,
    status: native.lifecycle,
    alertType: native.detector,
    timeGenerated: native.detectedAt,
    tactics: [],
    techniques: [],
    compromisedEntity: native.subject.value,
    entities: [native.subject],
    native,
  });
}

const FIXTURE_SCHEMA = SecuritySchema.parse({
  tables: [
    {
      name: "IdentitySessions",
      columns: [
        { name: "observed_at", type: "instant" },
        { name: "principal", type: "text" },
        { name: "device_trust", type: "boolean" },
        { name: "action", type: "text" },
      ],
    },
  ],
});

const FIXTURE_RESULT = QueryResponse.parse({
  tables: [
    {
      name: "matches",
      columns: [
        { name: "observed_at", type: "instant" },
        { name: "principal", type: "text" },
        { name: "device_trust", type: "boolean" },
        { name: "action", type: "text" },
      ],
      rows: [["2026-08-23T11:58:00.000Z", "casey.admin", false, "console_login"]],
    },
  ],
  truncation: { truncated: false, returnedRows: 1, maxRows: 50 },
});

export const FIXTURE_QUERY_ERROR =
  "FixtureQL FQ1002: unknown column 'device_trsut'; available column: 'device_trust'.";

export class FixtureSecuritySource implements SecurityDataSource {
  readonly #queryError: string | undefined;
  readonly nativeAlert = FIXTURE_NATIVE_ALERT;
  readonly alert = normaliseFixtureAlert(this.nativeAlert);
  readonly queries: string[] = [];

  constructor(queryError?: string) {
    this.#queryError = queryError;
  }

  async listAlerts(limit?: number) {
    return limit === 0 ? [] : [this.alert];
  }

  async getAlert(id: string) {
    if (id !== this.alert.id) throw new Error(`Unknown fixture alert: ${id}`);
    return this.alert;
  }

  async getSchema() {
    return FIXTURE_SCHEMA;
  }

  async query(query: string) {
    this.queries.push(query);
    if (this.#queryError !== undefined) throw new Error(this.#queryError);
    return FIXTURE_RESULT;
  }

  async getCorpus() {
    return undefined;
  }
}

export function createFixtureSourceBundle(options: { queryError?: string } = {}): {
  source: FixtureSecuritySource;
  bundle: SecuritySourceBundle;
} {
  const source = new FixtureSecuritySource(options.queryError);
  return { source, bundle: testSourceBundle(source) };
}

/**
 * A FixtureQL source that evaluates its queries over in-memory rows, rather than answering every
 * query with one canned result (PRD-15 AC6).
 *
 * The grammar is the guidance's, `MATCH <table> WHERE <column> = <literal> RETURN <columns>`, plus
 * one trailing aggregate stage, `| count`, which counts the matched rows and returns one `[n]` row
 * even when nothing matched — the shape an aggregate without `by` has in KQL, and the one the
 * shared classifier reads as `zero_rows` (`@soc/contracts`, PRD-13 D18). An unknown table or column
 * is rejected with the engine's own message, never repaired. Nothing here branches on a specific
 * query string: a query either parses and runs, or it does not.
 */
export class EvaluatingFixtureSource extends FixtureSecuritySource {
  readonly #rows: readonly (readonly [string, string, boolean, string])[] = [
    ["2026-08-23T11:58:00.000Z", "casey.admin", false, "console_login"],
    ["2026-08-23T11:59:30.000Z", "casey.admin", false, "role_assignment"],
  ];

  override async query(query: string) {
    this.queries.push(query);
    const match =
      /^MATCH\s+(\w+)\s+WHERE\s+(\w+)\s*=\s*"([^"]*)"\s+RETURN\s+([\w\s,]+?)(\s*\|\s*count)?\s*$/.exec(
        query.trim(),
      );
    if (match === null) throw new Error("FixtureQL FQ1001: could not parse the query.");
    const [, table = "", column = "", literal = "", returned = "", count] = match;
    const schema = FIXTURE_SCHEMA.tables.find((candidate) => candidate.name === table);
    if (schema === undefined) throw new Error(`FixtureQL FQ1003: unknown table '${table}'.`);
    const names = schema.columns.map((candidate) => candidate.name);
    const projected = returned.split(",").map((name) => name.trim());
    for (const name of [column, ...projected]) {
      if (!names.includes(name)) {
        throw new Error(
          `FixtureQL FQ1002: unknown column '${name}'; available columns: ${names.join(", ")}.`,
        );
      }
    }
    const at = names.indexOf(column);
    const matched = this.#rows.filter((row) => String(row[at]) === literal);
    const rows: unknown[][] =
      count === undefined
        ? matched.map((row) => projected.map((name) => row[names.indexOf(name)]))
        : [[matched.length]];
    const columns =
      count === undefined
        ? projected.map((name) => schema.columns[names.indexOf(name)])
        : [{ name: "count", type: "long" }];
    return QueryResponse.parse({
      tables: [{ name: "matches", columns, rows }],
      truncation: { truncated: false, returnedRows: rows.length, maxRows: 50 },
    });
  }
}
