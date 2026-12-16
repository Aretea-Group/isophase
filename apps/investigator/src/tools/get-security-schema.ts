import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type { SchemaTable } from "@soc/contracts";

import { schemaStateLine } from "../coverage-text.ts";
import { unknownTableMessage } from "./repairs.ts";
import {
  offersSource,
  requestedSource,
  resolveToolSource,
  sourceParameter,
  type SecurityToolSources,
} from "./source-routing.ts";

export function getSecuritySchemaParameters(sourceIds: readonly string[]) {
  const tables = Type.Array(Type.String({ minLength: 1 }), {
    minItems: 1,
    description: "Table names to describe. Request several at once when that is useful.",
  });
  return offersSource(sourceIds)
    ? Type.Object({ tables, source: sourceParameter(sourceIds) }, { additionalProperties: false })
    : Type.Object({ tables }, { additionalProperties: false });
}

type Params = ReturnType<typeof getSecuritySchemaParameters>;

/**
 * Column definitions for tables the agent considers relevant (PRD-2 §10).
 *
 * Reads the schema already loaded at investigation startup — no second network call. Definitions
 * are returned as the selected source reported them, with no semantic interpretation layered on
 * top.
 */
/** Stable name; the active source ids shape its schema and the profile supplies its description. */
export const GET_SECURITY_SCHEMA = {
  name: "get_security_schema",
  label: "Get security schema",
} as const;

function renderTable(table: SchemaTable): string {
  return `${table.name}(${table.columns.map((column) => `${column.name}:${column.type}`).join(",")})`;
}

export function createGetSecuritySchemaTool(
  sources: SecurityToolSources,
  description: string,
): AgentTool<Params> {
  return {
    ...GET_SECURITY_SCHEMA,
    description,
    parameters: getSecuritySchemaParameters([...sources.sources.keys()]),
    execute: async (_toolCallId, params) => {
      const { id, source } = resolveToolSource(
        sources,
        requestedSource(params),
        GET_SECURITY_SCHEMA.name,
      );
      const { tables } = source;
      const states = source.coverage?.states;
      // With coverage applied, a name turn 0 printed as not queryable is answered as such, rather
      // than with the unknown-table error (PRD-13 D8).
      const unknown = params.tables.filter(
        (name) => !tables.has(name) && states?.get(name) !== "inaccessible",
      );
      if (unknown.length > 0) {
        // The closest few names turn a typo into a one-turn correction. The whole inventory did
        // too, at 833 names on a live workspace — which is a turn-0-sized block spent on a typo.
        throw new Error(unknownTableMessage(unknown, tables.keys()));
      }

      // Names and types are the whole schema contract. Repeating JSON object keys for every column
      // adds thousands of characters without adding information, so render the same facts in
      // compact table(column:type) form.
      const requested = params.tables.flatMap((name) => {
        const table = tables.get(name);
        return table === undefined ? [] : [table];
      });
      const stateLines = params.tables.flatMap((name) => {
        const state = states?.get(name);
        return state === "empty" || state === "inaccessible"
          ? [schemaStateLine(name, state, source.coverage?.pruneAfter)]
          : [];
      });
      const described =
        requested.length === 0
          ? []
          : [`Only listed columns exist.\n${requested.map(renderTable).join("\n")}`];
      return {
        content: [{ type: "text", text: [...described, ...stateLines].join("\n") }],
        details: { source: id, tables: params.tables },
      };
    },
  };
}
