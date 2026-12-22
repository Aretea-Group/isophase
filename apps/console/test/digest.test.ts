import { describe, expect, test } from "bun:test";

import { alertDayOf, digestLine } from "../src/view/digest.ts";

/** The bob.jones alert's day, 2026-12-15 (its `startTimeUtc`). */
const DAY = alertDayOf("2026-12-15T16:39:04.635Z", undefined);
const T = "AWSCloudTrail";
const dt = (iso: string): string => `datetime(${iso})`;
const line = (query: string): string => digestLine(query, 58, DAY);

/**
 * PRD-15 AC20 — the D4 digest, held to a case list.
 *
 * Each case names the §4.3 rule it exercises. The last block is the eleven query steps of the
 * captured bob.jones run (`fixtures/traces/01a27fd4-…`), whose expected lines were read off the
 * real trace and checked by eye against each query. They are in call order, which is the Investigation tab's.
 */
describe("PRD-15 AC20 — Given the digest function and a case list, When each query is digested, Then each line matches", () => {
  const cases: [string, string, string, number?][] = [
    [
      "a within-day window on the alert's day has no date",
      `${T} | where TimeGenerated between (${dt("2026-12-15T16:00:00Z")} .. ${dt("2026-12-15T17:00:00Z")}) | where UserIdentityUserName =~ "bob.jones"`,
      '[16:00–17:00] "bob.jones"',
    ],
    [
      "a within-day window on another day carries its date",
      `${T} | where TimeGenerated between (${dt("2026-12-14T09:00:00Z")} .. ${dt("2026-12-14T10:30:00Z")})`,
      "[Dec 14 09:00–10:30] all events",
    ],
    [
      "a whole day with an exclusive 00:00 end",
      `${T} | where TimeGenerated between (${dt("2026-12-15T00:00:00Z")} .. ${dt("2026-12-16T00:00:00Z")}) | count`,
      "[Dec 15] all events → count",
    ],
    [
      "the whole alert day ending 23:59:59 reads as the day",
      `${T} | where TimeGenerated between (${dt("2026-12-15T00:00:00Z")} .. ${dt("2026-12-15T23:59:59Z")})`,
      "[Dec 15] all events",
    ],
    [
      "a window ending 23:59:59 mid-span reads as the next midnight",
      `${T} | where TimeGenerated between (${dt("2026-12-15T16:39:04Z")} .. ${dt("2026-12-15T23:59:59Z")})`,
      "[16:39–24:00] all events",
    ],
    [
      "several whole days",
      `${T} | where TimeGenerated between (${dt("2026-12-14T00:00:00Z")} .. ${dt("2026-12-17T23:59:59Z")})`,
      "[Dec 14–17] all events",
    ],
    [
      "several whole days across a month boundary",
      `${T} | where TimeGenerated between (${dt("2026-11-29T00:00:00Z")} .. ${dt("2026-12-02T00:00:00Z")})`,
      "[Nov 29–Dec 1] all events",
    ],
    [
      "a partial window ending past midnight",
      `${T} | where TimeGenerated between (${dt("2026-12-15T22:45:00Z")} .. ${dt("2026-12-16T01:00:00Z")})`,
      "[22:45–01:00] all events",
    ],
    [
      "a 48-hour span reads as the days it touches",
      `${T} | where TimeGenerated between (${dt("2026-12-14T16:39:00Z")} .. ${dt("2026-12-16T16:39:00Z")})`,
      "[Dec 14–16] all events",
    ],
    [
      "a 24-hour span not on midnight reads as the days it touches",
      `let t=${dt("2026-12-15T16:39:04Z")}; ${T} | where TimeGenerated between (t-12h .. t+12h)`,
      "[Dec 15–16] all events",
    ],
    [
      "ago(7d)",
      `${T} | where TimeGenerated > ago(7d) | summarize count() by EventName`,
      "[last 7d] all events → summarize by EventName",
    ],
    [
      "an open-ended >=",
      `${T} | where TimeGenerated >= ${dt("2026-12-15T16:39:04Z")}`,
      "[from Dec 15 16:39] all events",
    ],
    [
      "a Timestamp column",
      `DeviceEvents | where Timestamp between (${dt("2026-12-15T16:00:00Z")} .. ${dt("2026-12-15T17:00:00Z")})`,
      "[16:00–17:00] all events",
    ],
    ["no where", `${T} | summarize count()`, "[any time] all events → summarize"],
    [
      "predicates joined with and, and with or",
      `${T} | where UserIdentityUserName =~ "bob.jones" or SourceIpAddress == "203.0.113.50" and ErrorCode == ""`,
      '[any time] "bob.jones" or "203.0.113.50" and ""',
    ],
    [
      "two where stages join with and",
      `${T} | where UserIdentityUserName =~ "bob.jones" | where EventName == "ConsoleLogin"`,
      '[any time] "bob.jones" and "ConsoleLogin"',
    ],
    [
      "a numeric and a single-quoted literal",
      `SecurityEvent | where EventID == 4625 | where Account has 'ADMINISTRATOR-LONGNAME'`,
      '[any time] 4625 and "ADMINISTRATOR…"',
    ],
    [
      'in~ ("a", "b") with a space after the comma',
      `${T} | where EventName in~ ("ConsoleLogin", "CreateUser")`,
      "[any time] EventName in 2 values",
    ],
    [
      "summarize … by bin(TimeGenerated, 1h), Id",
      `${T} | summarize n=count() by bin(TimeGenerated, 1h), Id`,
      "[any time] all events → summarize by TimeGenerated/1h, Id",
    ],
    [
      "a trailing take is not the shaping",
      `${T} | where UserIdentityUserName =~ "bob.jones" | project TimeGenerated, EventName | take 50`,
      '[any time] "bob.jones" → project 2 cols',
    ],
    [
      "let t=datetime(…) with between (t-2h .. t+2h)",
      `let t=${dt("2020-07-17T01:05:20.260Z")};\nsolarigate_beacon_umbrella_CL | where Timestamp between (t-2h .. t+2h)`,
      "[Jul 16 23:05–03:05] all events",
    ],
    [
      "a string let used in a filter",
      `let device='nb-1069';\nDeviceProcessEvents | where DeviceName =~ device`,
      '[any time] "nb-1069"',
    ],
    [
      "a CreatedDateTime column compared with datetimes",
      `sign_in_adelete_CL | where CreatedDateTime between (${dt("2026-12-15T14:00:00Z")}..${dt("2026-12-15T18:00:00Z")})`,
      "[14:00–18:00] all events",
    ],
    [
      "TimeGenerated and LastSeen: the window comes from TimeGenerated, LastSeen stays a filter",
      `CrowdStrikeHosts | where TimeGenerated between (${dt("2026-12-15T16:00:00Z")} .. ${dt("2026-12-15T17:00:00Z")}) and LastSeen > ${dt("2026-12-15T00:00:00Z")}`,
      "[16:00–17:00] LastSeen filter",
    ],
    [
      "a run with no alert time gives every window its date",
      `${T} | where TimeGenerated between (${dt("2026-12-15T16:00:00Z")} .. ${dt("2026-12-15T17:00:00Z")})`,
      "[Dec 15 16:00–17:00] all events",
      -1,
    ],
  ];

  for (const [name, query, expected, alertDay] of cases) {
    test(name, () => {
      // Passing `undefined` would pick up the default, so the no-alert-time case calls through.
      expect(alertDay === -1 ? digestLine(query, 58, undefined) : line(query)).toBe(expected);
    });
  }

  const raw: [string, string][] = [
    ["a tabular let", "let x = AWSCloudTrail | where EventName == 'x'; x | count"],
    ["dynamic(…)", 'let ids = dynamic(["a","b"]); AWSCloudTrail | where EventID in (ids)'],
    ["union", "union isfuzzy=true MailGuard365_Threats_CL, SEG_MailGuard_CL | count"],
    ["non-KQL text", "SELECT * FROM events WHERE user = 'bob'"],
  ];
  for (const [name, query] of raw) {
    test(`${name} falls back to the raw text`, () => {
      expect(line(query)).toBe(query.length <= 58 ? query : `${query.slice(0, 57)}…`);
    });
  }

  test("the eleven query steps of the captured bob.jones run", async () => {
    const trace = await Bun.file(
      `${import.meta.dir}/fixtures/prd15/traces/01a27fd4-7fef-7000-8790-73880d89ec76-9f7f5623-fb58-6c8c-db3a-094c293e791d.jsonl`,
    ).text();
    const queries = trace
      .split("\n")
      .filter((row) => row.includes('"type":"tool_execution_start"'))
      .map((row) => JSON.parse(row) as { toolName: string; args: { query?: string } })
      .filter((event) => event.toolName === "query_security_data")
      .map((event) => line(event.args.query ?? ""));
    expect(queries).toEqual([
      "[Dec 14–17] all events → summarize",
      '[Dec 14–17] "bob.jones" or "203.0.113.50" → summarize by …',
      '[Dec 14–17] "9f7f5623-fb58…" or "bob.jones" or "203.0.113…',
      '[16:00–17:00] "bob.jones" or "203.0.113.50" → project 13 …',
      "[16:00–17:00] all events → summarize by UserIdentityUserN…",
      "[16:39–16:50] all events → summarize",
      "[16:00–17:00] EventName in 12 values → project 9 cols",
      "[Dec 15] all events → summarize",
      '[any time] "bob.jones" → summarize',
      '[any time] "203.0.113.50" → summarize',
      '[16:39–24:00] "bob.jones" → summarize',
    ]);
    expect(new Set(queries).size).toBe(11);
  });
});
