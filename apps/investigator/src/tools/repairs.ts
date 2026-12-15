import type { SchemaTable } from "@soc/contracts";
import { KUSTO_IDENTIFIER, leadingTable } from "@soc/sentinel-client";

import { COLUMN_REPAIR_MARKER, unresolvedName } from "../query-outcomes.ts";

/**
 * Tool-level repairs: facts the source reported, appended to a failure and never rewritten into it
 * (PRD-13 §4.1 D20, ADR 016 §6).
 *
 * The pilot's evidence for this file: after the current guidance, 13 of 20 failed queries were
 * made-up Defender columns, 12 with the right schema already in context. A rule in the prompt did
 * not fix that and a published study saw such a rule make it worse, so the tool hands the real
 * column list back at the moment it is wrong. `AGENTS.md` §10 still holds — the engine's message
 * is kept byte for byte; only schema names the source itself reported are added after it.
 *
 * Every constant that shapes what the model reads here is exported as `REPAIR_PROMPT` and hashed
 * by `computePromptHash` (D16), so changing a template or the ordering moves the condition key.
 */

/** How many names an unknown table gets back, never the full inventory (AC11). */
export const CLOSEST_TABLE_LIMIT = 5;

/** What `computePromptHash` hashes for this file: every template and rule the model can see. */
export const REPAIR_PROMPT = Object.freeze({
  unknownTable: "Unknown table(s): <names>. Closest table names: <closest>",
  closestTableLimit: CLOSEST_TABLE_LIMIT,
  columns: `${COLUMN_REPAIR_MARKER}<table>: <columns>`,
  columnOrder: "every column; case-insensitive edit distance to the unresolved name, then name",
});

/** Levenshtein distance, case-insensitive: `deviceid` and `DeviceId` are one fix apart, not five. */
export function editDistance(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** Candidates ordered closest to `target` first; ties broken by name so the order is stable. */
export function byCloseness(target: string, candidates: Iterable<string>): string[] {
  return [...candidates]
    .map((name) => ({ name, distance: editDistance(target, name) }))
    .toSorted((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .map(({ name }) => name);
}

/**
 * The unknown-table error for `get_security_schema`: each unknown name with the five closest real
 * ones, not all 833 (G6, AC11).
 */
export function unknownTableMessage(unknown: readonly string[], known: Iterable<string>): string {
  const names = [...known];
  const closest = new Set<string>();
  // Closest to any requested name, interleaved by rank so a second typo is not crowded out.
  const rankings = unknown.map((name) => byCloseness(name, names));
  for (let rank = 0; closest.size < CLOSEST_TABLE_LIMIT && rank < names.length; rank += 1) {
    for (const ranking of rankings) {
      const name = ranking[rank];
      if (name !== undefined && closest.size < CLOSEST_TABLE_LIMIT) closest.add(name);
    }
  }
  return `Unknown table(s): ${unknown.join(", ")}. Closest table names: ${[...closest].join(", ")}`;
}

/**
 * The engine's message, plus the leading table's real columns when the failure is a column the
 * engine could not resolve (D20). `undefined` when there is nothing to append, so the caller
 * rethrows the original error untouched.
 *
 * Nothing is appended when the unresolved name is not an identifier (`count()`), when the query's
 * leading table cannot be identified, or when the source's schema does not hold that table: a
 * guessed table would put the wrong columns in front of the model.
 */
export function columnRepair(
  message: string,
  query: string,
  tables: ReadonlyMap<string, SchemaTable>,
): string | undefined {
  const name = unresolvedName(message);
  if (name === undefined || !KUSTO_IDENTIFIER.test(name)) return undefined;
  const tableName = leadingTable(query);
  if (tableName === undefined || tableName === name) return undefined;
  const table = tables.get(tableName);
  if (table === undefined || table.columns.length === 0) return undefined;
  const columns = byCloseness(
    name,
    table.columns.map((column) => column.name),
  );
  return `${message}${COLUMN_REPAIR_MARKER}${table.name}: ${columns.join(", ")}`;
}
