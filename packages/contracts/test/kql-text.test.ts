import { describe, expect, test } from "bun:test";

import { tablesRead } from "../src/kql-text.ts";

/**
 * PRD-15 A1 / D14's table match reads these. The parenthesised `union` legs are the shape the
 * third contract pilot's agent wrote; reading none of them filed four well-formed evidence items as
 * table mismatches.
 */
describe("tablesRead", () => {
  test.each([
    ["SecurityEvent | take 1", ["SecurityEvent"]],
    ["let w = 1d; SigninLogs | where TimeGenerated > ago(w)", ["SigninLogs"]],
    [
      "union SigninLogs, AADNonInteractiveUserSignInLogs | take 5",
      ["SigninLogs", "AADNonInteractiveUserSignInLogs"],
    ],
    ["union isfuzzy=true withsource=T SigninLogs, AuditLogs", ["SigninLogs", "AuditLogs"]],
    [
      'union isfuzzy=true (CommonSecurityLog | where Message has "a,b|c" | summarize count()), (SecurityEvent | count) | extend X = 1',
      ["CommonSecurityLog", "SecurityEvent"],
    ],
    [
      "union (SecurityAlert | where TimeGenerated > ago(1d)), (let t = 1; AlertInfo | take t)",
      ["SecurityAlert", "AlertInfo"],
    ],
    ["union (union A, B), C", ["A", "B", "C"]],
    ['search "x"', []],
    ["union T*", []],
  ])("%p reads %p", (query, expected) => {
    expect(tablesRead(query)).toEqual(expected);
  });
});
