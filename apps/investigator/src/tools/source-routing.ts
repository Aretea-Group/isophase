import { StringEnum, Type } from "@earendil-works/pi-ai";
import type { SchemaTable, TableCoverageState } from "@soc/contracts";
import type { SecurityDataSource } from "@soc/sentinel-client";

import type { SecuritySourceProfile } from "../source-profile.ts";

export interface SecurityToolSource {
  client: SecurityDataSource;
  profile: SecuritySourceProfile;
  tables: Map<string, SchemaTable>;
  /**
   * What schema coverage established for this source, when it was applied (PRD-13 D11). Absent
   * with the flag off, or when coverage failed or is unsupported, so output is exactly as before.
   */
  coverage?: { states: ReadonlyMap<string, TableCoverageState>; pruneAfter?: string };
}

export interface SecurityToolSources {
  sources: ReadonlyMap<string, SecurityToolSource>;
  primaryId: string;
  onUse?: (sourceId: string, toolName: string) => void;
}

export function resolveToolSource(
  available: SecurityToolSources,
  requested: string | undefined,
  toolName: string,
): { id: string; source: SecurityToolSource } {
  const id = requested ?? available.primaryId;
  const source = available.sources.get(id);
  if (source === undefined) {
    throw new Error(
      `Unknown or inactive security source "${id}". Active sources: ${[...available.sources.keys()].join(", ")}.`,
    );
  }
  available.onUse?.(id, toolName);
  return { id, source };
}

/**
 * The optional `source` argument, as an enum of the active source ids (PRD-13 §4.1 D20).
 *
 * A free string let the model pass a table name as `source` — four pilot failures, all after the
 * multi-source change. Pi now rejects it against the schema before the tool runs. Pi 1.1's
 * validation error ("must be equal to one of the allowed values") does not name the values, so the
 * description does. Both are part of the tool schema, so both are in the prompt hash.
 *
 * Offered only when more than one source is active (§12 A4). With one source the argument has
 * nothing to choose, and in the lab harm check its mere presence drew the model into writing the
 * query, or a table name, into it: 32 rejected calls against `main`'s 8.
 */
export function sourceParameter(sourceIds: readonly string[]) {
  return Type.Optional(
    StringEnum(sourceIds, {
      description: `Active security source id: ${sourceIds.map((id) => `"${id}"`).join(", ")}. Omit to use the primary alert source.`,
    }),
  );
}

/** Whether the tools offer `source` at all: only when there is more than one to choose (§12 A4). */
export function offersSource(sourceIds: readonly string[]): boolean {
  return sourceIds.length > 1;
}

/** The `source` a call named, when its schema offered one. */
export function requestedSource(params: object): string | undefined {
  return "source" in params && typeof params.source === "string" ? params.source : undefined;
}
