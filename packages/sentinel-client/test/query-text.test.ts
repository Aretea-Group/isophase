import { describe, expect, test } from "bun:test";

import { leadingTable } from "../src/query-text.ts";

/** PRD-13 §4.1 D20: the table a column repair lists, found by a statement-aware rule. */
describe("leadingTable", () => {
  test.each([
    ["SecurityEvent | take 1", "SecurityEvent"],
    ["SecurityEvent\n| where EventID == 4625\n| count", "SecurityEvent"],
    ["  DeviceEvents", "DeviceEvents"],
    ["let since = ago(1d); SigninLogs | where TimeGenerated > since", "SigninLogs"],
    ["let a = 1;\nlet b = 2;\nOfficeActivity_CL | take 5", "OfficeActivity_CL"],
    ["set notruncation;\nAuditLogs | count", "AuditLogs"],
    ["// SecurityAlert | take 1\nDeviceInfo | take 1", "DeviceInfo"],
    ["['My-Table'] | take 1", "My-Table"],
    ['["Other Table"]\n| count', "Other Table"],
  ])("%p leads with %p", (query, expected) => {
    expect(leadingTable(query)).toBe(expected);
  });

  test.each([
    ["union SecurityEvent, SigninLogs | count"],
    ['search "x"'],
    ["search in (EmailEvents) 'x'"],
    ["print 1"],
    ["range x from 1 to 3 step 1"],
    ["datatable(a:int)[1]"],
    ["MyFunction(1) | take 1"],
    [""],
    ["// only a comment"],
    ["let x = 1;"],
  ])("%p has no single leading table", (query) => {
    expect(leadingTable(query)).toBeUndefined();
  });

  test("a `;` inside a string or comment is not a statement boundary", () => {
    expect(leadingTable("let s = 'a;b'; T | where x == s")).toBe("T");
    expect(leadingTable('let s = "a;b"; T | count')).toBe("T");
    expect(leadingTable("let s = 1; // ; X\nT | count")).toBe("T");
  });

  test("a `let`-bound name is returned as written; the caller finds no such table", () => {
    expect(leadingTable("let x = SecurityEvent | where A == 1; x | count")).toBe("x");
  });
});
