import { describe, expect, test } from "bun:test";

import { coverageText, lookedAtBySource } from "../src/looked-at.ts";

const DAY = Date.UTC(2026, 11, 19);
const between = (table: string, from: string, to: string): string =>
  `${table} | where TimeGenerated between (datetime(${from}) .. datetime(${to})) | take 5`;

describe("Looked at, one line per source (PRD-15 §12 A7)", () => {
  test("groups by the table read, most checks first, ties in first-seen order", () => {
    const sources = lookedAtBySource([
      { kql: "SecurityAlert | take 1", outcome: "ok" },
      {
        kql: between("GCPAuditLogs", "2026-12-19T15:00:00Z", "2026-12-19T15:30:00Z"),
        outcome: "ok",
      },
      { kql: "AuditLogsHunting_CL | take 1", outcome: "zero_rows" },
      { kql: between("GCPAuditLogs", "2026-12-19T10:00:00Z", "2026-12-19T15:09:00Z") },
    ]);
    expect(sources.map((source) => [source.source, source.checks])).toEqual([
      ["GCPAuditLogs", 2],
      ["SecurityAlert", 1],
      ["AuditLogsHunting_CL", 1],
    ]);
  });

  test("merges a source's windows into one span; an open end stays open", () => {
    const [gcp] = lookedAtBySource(
      [
        { kql: between("GCPAuditLogs", "2026-12-19T14:00:00Z", "2026-12-19T16:00:00Z") },
        { kql: between("GCPAuditLogs", "2026-12-19T10:00:00Z", "2026-12-19T15:09:00Z") },
        { kql: "GCPAuditLogs | where TimeGenerated > datetime(2026-12-19T15:21:24Z)" },
      ],
      DAY,
    );
    expect(gcp?.span).toBe("from Dec 19 10:00");
    const [closed] = lookedAtBySource(
      [
        { kql: between("T", "2026-12-19T14:00:00Z", "2026-12-19T16:00:00Z") },
        { kql: between("T", "2026-12-19T10:00:00Z", "2026-12-19T15:09:00Z") },
      ],
      DAY,
    );
    expect(closed?.span).toBe("10:00–16:00");
  });

  test("any check without a time filter makes the span any time", () => {
    const [source] = lookedAtBySource([
      { kql: between("T", "2026-12-19T10:00:00Z", "2026-12-19T11:00:00Z") },
      { kql: "T | count" },
    ]);
    expect(source?.span).toBe("any time");
  });

  test("a failed check counts as failed and leaves the span; all failed means no span", () => {
    const [source] = lookedAtBySource(
      [
        {
          kql: between("T", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"),
          outcome: "unknown_column",
        },
        { kql: between("T", "2026-12-19T16:00:00Z", "2026-12-19T17:00:00Z"), outcome: "ok" },
      ],
      DAY,
    );
    expect(source).toMatchObject({ checks: 2, failed: 1, span: "16:00–17:00" });
    const [failed] = lookedAtBySource([{ kql: "T | take 1", outcome: "syntax_error" }]);
    expect(failed?.span).toBeUndefined();
    expect(coverageText(failed!)).toBe("1 check · 1 failed");
  });

  test("names a union by its tables, `search` as search, and anything else by its given source", () => {
    const names = lookedAtBySource([
      { kql: 'union SigninLogs, AuditLogs | where UserPrincipalName == "x"' },
      { kql: 'search in (SigninLogs) "x"' },
      { kql: "", source: "fixtureql" },
      { kql: "" },
    ]).map((source) => source.source);
    expect(names).toEqual(["SigninLogs + AuditLogs", "search", "fixtureql", "other"]);
  });

  test("the line reads checks, span, then empty, failed and truncated, each only when non-zero", () => {
    expect(
      coverageText({
        source: "T",
        checks: 7,
        empty: 2,
        failed: 1,
        truncated: 1,
        span: "from Dec 19 10:00",
      }),
    ).toBe("7 checks · from Dec 19 10:00 · 2 empty · 1 failed · 1 truncated");
    expect(coverageText({ source: "T", checks: 1, empty: 0, failed: 0, truncated: 0 })).toBe(
      "1 check",
    );
  });
});
