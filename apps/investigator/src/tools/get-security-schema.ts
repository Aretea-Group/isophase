import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type { SchemaTable } from "@soc/contracts";

import { unknownTableMessage } from "./repairs.ts";
import { resolveToolSource, sourceParameter, type SecurityToolSources } from "./source-routing.ts";

export function getSecuritySchemaParameters(sourceIds: readonly string[]) {
  return Type.Object(
    {
      tables: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        description: "Table names to describe. Request several at once when that is useful.",
      }),
      source: sourceParameter(sourceIds),
    },
    { additionalProperties: false },
  );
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
      const { id, source } = resolveToolSource(sources, params.source, GET_SECURITY_SCHEMA.name);
      const { tables } = source;
      const unknown = params.tables.filter((name) => !tables.has(name));
      if (unknown.length > 0) {
        // The closest few names turn a typo into a one-turn correction. The whole inventory did
        // too, at 833 names on a live workspace — which is a turn-0-sized block spent on a typo.
        throw new Error(unknownTableMessage(unknown, tables.keys()));
      }

      // Names and types are the whole schema contract. Repeating JSON object keys for every column
      // adds thousands of characters without adding information, so render the same facts in
      // compact table(column:type) form.
      const requested = params.tables.map((name) => {
        const table = tables.get(name);
        // The unknown-name branch above already proved this, but Map.get cannot carry that proof.
        if (table === undefined) throw new Error(`Unknown table: ${name}`);
        return table;
      });
      return {
        content: [
          {
            type: "text",
            text: `Only listed columns exist.\n${requested.map(renderTable).join("\n")}`,
          },
        ],
        details: { source: id, tables: params.tables },
      };
    },
  };
}
