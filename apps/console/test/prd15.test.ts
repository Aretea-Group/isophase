import { describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing";
import { classifyQueryOutcome, queryArgument } from "@soc/contracts";

import { readRun, type RunResult } from "../src/data/runs.ts";
import { indexTrace } from "../src/data/trace-index.ts";
import { env } from "../src/env.ts";
import { runApp, type AppHandle } from "../src/ui/app.ts";
import { firstScreenRows, toCaseView } from "../src/view/case.ts";
import { lineText } from "../src/view/format.ts";

/**
 * PRD-15 Phase 1 — the analyst window, through OpenTUI's real renderer.
 *
 * Fixtures: `fixtures/prd15/` holds the bob.jones run and trace **captured** from
 * `.data/bench-prd13/arm-b` on 2026-12-21 (Training Lab data), and `fixtures/prd15/max/` the
 * **hand-written** maximum-length run. Traces the criteria need beyond those are written by the
 * tests below, event by event, in the shape `trace.ts` writes.
 */

const FIXTURES = join(import.meta.dir, "fixtures", "prd15");
const BOB = "01a27fd4-7fef-7000-8790-73880d89ec76";
const BOB_ALERT = "9f7f5623-fb58-6c8c-db3a-094c293e791d";
const MAX = "01a2f000-0000-7000-8000-0000000000aa";
const MAX_ALERT = "ffffffff-0000-0000-0000-000000000001";

let available = true;
try {
  const probe = await createTestRenderer({ width: 20, height: 5 });
  probe.renderer.destroy();
} catch {
  available = false;
}
const when = available ? describe : describe.skip;

interface Mounted {
  setup: TestRendererSetup;
  app: AppHandle;
  frame: () => string;
  press: (...keys: string[]) => Promise<void>;
  stop: () => void;
}

async function mount(
  runsDir: string,
  tracesDir: string,
  width = 120,
  height = 32,
): Promise<Mounted> {
  const setup = await createTestRenderer({ width, height });
  const app = await runApp({
    runsDir,
    tracesDir,
    env,
    renderer: setup.renderer,
    exit: () => undefined,
  });
  await app.ready;
  await setup.renderOnce();
  await Bun.sleep(80);
  await setup.renderOnce();
  const press = async (...keys: string[]): Promise<void> => {
    for (const key of keys) {
      if (key === "down" || key === "up") setup.mockInput.pressArrow(key);
      else if (key === "enter") setup.mockInput.pressEnter();
      else if (key === "escape") setup.mockInput.pressEscape();
      else setup.mockInput.pressKey(key);
      // eslint-disable-next-line no-await-in-loop
      await setup.renderOnce();
    }
    await Bun.sleep(60);
    await setup.renderOnce();
  };
  return {
    setup,
    app,
    frame: () => setup.captureCharFrame(),
    press,
    stop: () => {
      app.stop();
      setup.renderer.destroy();
    },
  };
}

/** Pane [4]'s body rows: the 26 lines under the tab strip at 120×32, inside the border. */
function body(frame: string, height = 32): string[] {
  return frame
    .split("\n")
    .slice(4, height - 2)
    .map((line) => line.slice(47, 117).trimEnd());
}

async function result(path: string): Promise<RunResult> {
  const artifact = await readRun(path);
  if ("issue" in artifact) throw new Error(artifact.issue);
  return artifact.results[0] as RunResult;
}

/** A temp copy of a fixture run, edited, for the byte-identical checks. */
async function variant(edit: (artifact: Record<string, unknown>) => void): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "prd15-"));
  await cp(join(FIXTURES, "traces"), join(dir, "traces"), { recursive: true });
  const artifact = (await Bun.file(join(FIXTURES, "runs", `${BOB}.json`)).json()) as Record<
    string,
    unknown
  >;
  edit(artifact);
  await Bun.write(join(dir, "runs", `${BOB}.json`), JSON.stringify(artifact));
  return dir;
}

when("PRD-15 AC1 — the tab strip", () => {
  test("Given the captured bob.jones run with its trace, When the console opens it, Then the tab strip shows exactly Case · Investigation · Raw, [ / ] cycles through all three, and pane [3] is titled Alert", async () => {
    const ui = await mount(join(FIXTURES, "runs"), join(FIXTURES, "traces"));
    try {
      expect(ui.frame()).toContain("CASE  ·  investigation  ·  raw ");
      const strip = ui.frame().split("\n")[2] ?? "";
      expect(strip).not.toMatch(/verdict|agent stream|activity|transcript/i);
      await ui.press("]");
      expect(ui.frame()).toContain("case  ·  INVESTIGATION  ·  raw");
      // Pane [3] stands aside while the Case tab shows the same facts, and is back here.
      expect(ui.frame()).toContain("[3] Alert — 9f7f5623");
      await ui.press("]");
      expect(ui.frame()).toContain("case  ·  investigation  ·  RAW");
      await ui.press("]");
      expect(ui.frame()).toContain("CASE  ·  investigation  ·  raw");
      await ui.press("[");
      expect(ui.frame()).toContain("case  ·  investigation  ·  RAW");
    } finally {
      ui.stop();
    }
  });
});

when("PRD-15 AC2 — the Case tab on today's captured run", () => {
  test("Given that run at 120×32, When the Case tab renders, Then the first screen shows the alert, entities, Looked at, the call and its reasons, and the first Found item", async () => {
    const ui = await mount(join(FIXTURES, "runs"), join(FIXTURES, "traces"));
    try {
      const rows = body(ui.frame());
      const at = (needle: string): number => rows.findIndex((row) => row.includes(needle));
      expect(rows[at("ALERT")]).toContain("AWS console sign-in by bob.jones");
      expect(rows[at("ALERT") + 1]).toContain("rule severity MED");
      expect(rows[at("ASSET")]).toContain("bob.jones");
      expect(rows[at("ENTITIES")]).toContain("account bob.jones · ip 203.0.113.50");

      // Looked at: one line per source the 11 query steps read, most checks first (§12 A7), and
      // counts that add up to the classifier's tally over the same trace — none failed.
      const index = await indexTrace(join(FIXTURES, "traces", `${BOB}-${BOB_ALERT}.jsonl`));
      const queries = index.toolCalls.filter((call) => call.toolName === "query_security_data");
      expect(queries).toHaveLength(11);
      expect(queries.every((call) => call.outcome === "ok")).toBe(true);
      expect(rows[at("LOOKED AT")]).toMatch(/LOOKED AT\s+AWSCloudTrail\s+10 checks · any time$/);
      const lookedAt = rows.slice(at("LOOKED AT"), at("AGENT SAYS")).join("\n");
      const checks = [...lookedAt.matchAll(/(\d+) checks?\b/g)].map((match) => Number(match[1]));
      expect(checks.reduce((sum, n) => sum + n, 0)).toBe(11);
      expect(lookedAt).not.toContain("failed");

      expect(rows[at("AGENT SAYS")]).toContain("AGENT SAYS  False positive");
      // At 20% the leading side is benign: Why is fpReason (4 lines), Against is tpReason (2).
      expect(rows[at("WHY")]).toContain("The login is consistent with an authorized MFA-backed");
      // Four lines of Why, then the rule above Against (§12 A8).
      expect(at("AGAINST") - at("WHY")).toBe(5);
      expect(rows[at("AGAINST")]).toContain("The alert accurately identifies a successful AWS");
      expect(rows[at("AGAINST") + 1]).toMatch(/…$/);
      expect(rows[at("FOUND")]).toContain("AWSCloudTrail records a successful bob.jones");
      expect(at("FOUND")).toBeLessThan(26);

      // No "FOR — TRUE POSITIVE", no likelihood, no `uncited` and no absence line: this run
      // records no citations.
      const frame = ui.frame();
      expect(frame).not.toContain("FOR — TRUE POSITIVE");
      expect(frame).not.toMatch(/\d+%/);
      expect(frame).not.toContain("uncited");
      expect(frame).not.toContain(" empty ·");
      // The run list shows the short form.
      expect(frame).toMatch(/AWS console sign-… luna\s+FP│/);
    } finally {
      ui.stop();
    }
  });

  test("Given that run, When tpPercent/fpPercent change within the band or impact changes, Then the tab renders byte-identically", async () => {
    const base = await mount(join(FIXTURES, "runs"), join(FIXTURES, "traces"));
    const reference = base.frame();
    base.stop();
    for (const edit of [
      (summary: Record<string, unknown>) =>
        Object.assign(summary, { tpPercent: 35, fpPercent: 65 }),
      (summary: Record<string, unknown>) =>
        Object.assign(summary, { tpPercent: 0, fpPercent: 100 }),
      (summary: Record<string, unknown>) =>
        Object.assign(summary, { impact: "confirmed-compromise" }),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const dir = await variant((artifact) => {
        const results = artifact["results"] as { summary: Record<string, unknown> }[];
        edit(results[0]!.summary);
      });
      // eslint-disable-next-line no-await-in-loop
      const ui = await mount(join(dir, "runs"), join(dir, "traces"));
      try {
        expect(ui.frame()).toBe(reference);
      } finally {
        ui.stop();
        // eslint-disable-next-line no-await-in-loop
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  test("Given that run, When the analyst moves down the Case rows, Then Did lists the five researchDone items, the two sections expand on ⏎, and ⏎ on Against opens tpReason in full", async () => {
    const ui = await mount(join(FIXTURES, "runs"), join(FIXTURES, "traces"));
    try {
      await ui.press("4");
      // Alert, Entities, Looked at, Why, Against.
      await ui.press("down", "down", "down", "down");
      await ui.press("enter");
      const detail = body(ui.frame()).join(" ").replaceAll(/\s+/g, " ");
      expect(detail).toContain("AGAINST");
      // tpReason in full, including the part the Case row clamped.
      expect(detail).toContain("MFA was satisfied and only read-only discovery calls were made.");
      await ui.press("escape");
      expect(ui.frame()).toContain("AGENT SAYS");

      // Four Found items, then the five Did items.
      await ui.press("down", "down", "down", "down", "down", "down", "down", "down", "down");
      const did = ui.frame();
      for (const start of [
        "Queried AWSCloudTrail schema",
        "Reviewed all bob.jones and 203.0.113.50",
        "Inspected the exact five bob.jones",
        "Checked all AWS CloudTrail events",
        "Aggregated the surrounding",
      ]) {
        expect(did).toContain(start);
      }
      // Collapsed until ⏎.
      await ui.press("down");
      expect(ui.frame()).toContain("▸ WHAT HAPPENED");
      await ui.press("enter");
      expect(ui.frame()).toContain("▾ WHAT HAPPENED");
      await ui.press("down", "enter");
      expect(ui.frame()).toContain("▾ WHY THE ALERT FIRED");
    } finally {
      ui.stop();
    }
  });
});

/** Every line of the Case view, as text, for width checks. */
function caseText(r: RunResult, trace?: Awaited<ReturnType<typeof indexTrace>>): string[] {
  const view = toCaseView({
    result: r,
    live: false,
    width: 68,
    expanded: new Set(),
    ...(trace === undefined ? {} : { index: trace }),
  });
  return view.rows.flatMap((row) => row.lines).map(lineText);
}

/** A clamped value ends on a whole word of its source, then "…". */
function endsOnWord(line: string, source: string): boolean {
  const cut = line.trimEnd().replace(/\s{2,}.*$/, "");
  if (!cut.endsWith("…")) return false;
  const words = cut.slice(0, -1).trim().split(" ");
  const last = words.at(-1) ?? "";
  return new RegExp(`(^|\\s)${last.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(
    source.replace(/\[[qw]\d+\]/g, ""),
  );
}

when("PRD-15 AC3 — the maximum-length run fits the first screen", () => {
  test("Given the hand-written maximum-length run at 20% and 50%, When the Case tab renders at 120×32, Then the first-screen block is 28 rows (26, plus §12 A8's three rules less one spare) within 68 columns, every clamp ending on a word", async () => {
    const path = join(FIXTURES, "max", "runs", `${MAX}.json`);
    const r = await result(path);
    const ui = await mount(join(FIXTURES, "max", "runs"), join(FIXTURES, "max", "traces"));
    try {
      const rows = body(ui.frame());
      const at = (needle: string): number => rows.findIndex((row) => row.includes(needle));
      // Entities: 3 lines, the last ending "+k more"; values shortened in the middle to 36.
      expect(at("LOOKED AT") - at("ENTITIES")).toBe(3);
      // The role words are shorter than the verdicts they replaced (§12 A6), so one more fits.
      expect(rows[at("ENTITIES") + 2]?.trim()).toMatch(/\+5 more$/);
      // The fixture predates A6: its `compromised` reads as the role, `affected`.
      expect(rows[at("ENTITIES")]).toContain("svc-account-00@corp-s…-long-domain-n affected");
      // Looked at (§12 A7), no trace: one line per source the cited queries read — every cited
      // query here reads SecurityEvent — then the run's own totals.
      expect(rows[at("LOOKED AT")]).toMatch(
        /LOOKED AT\s+SecurityEvent\s+8 checks · 1 empty · 1 truncated$/,
      );
      expect(rows[at("LOOKED AT") + 1]?.trim()).toBe(
        "38 checks · 5 empty · 2 failed · 1 truncated in all",
      );
      // The gap before the call is a rule now (§12 A8).
      expect(rows[at("LOOKED AT") + 2]?.trim()).toMatch(/^─+$/);
      expect(rows[at("AGENT SAYS")]).toContain("Likely benign — nothing malicious found");
      // Why 4 lines, Against 2, each ending "…" on a whole word.
      // Each reasoning section has a rule above it (§12 A8): one row more apart than its lines.
      expect(at("AGAINST") - at("WHY")).toBe(5);
      expect(endsOnWord(rows[at("AGAINST") - 2]!.slice(14), r.summary!.fpReason!)).toBe(true);
      expect(at("WOULD FLIP") - at("AGAINST")).toBe(3);
      expect(endsOnWord(rows[at("WOULD FLIP") - 2]!.slice(14), r.summary!.tpReason!)).toBe(true);
      // Would flip: three one-line items, statuses right-aligned to column 68.
      expect(at("STILL OPEN") - at("WOULD FLIP")).toBe(4);
      const flips = rows.slice(at("WOULD FLIP"), at("WOULD FLIP") + 3);
      expect(flips[0]).toMatch(/not seen uncited$/);
      expect(flips[1]).toMatch(/truncated q5 ▸$/);
      expect(flips[2]).toMatch(/not checked$/);
      expect(new Set(flips.map((row) => row.length)).size).toBe(1);
      // Still open: the 85-character ask, at its D5 cap, in 2 lines, unclamped.
      expect(rows[at("STILL OPEN") + 1]).toContain("signed it off that night?");
      // The first Found item: one line of text ending "…", then its absence line. With the rules
      // it sits just below this worst-case run's first screen, so it is read from the view.
      const all = caseText(r);
      const found = all.findIndex((line) => line.includes("FOUND"));
      expect(endsOnWord(all[found]!.slice(16), r.summary!.keyEvidence![0]!)).toBe(true);
      expect(all[found + 1]).toMatch(/q7 empty · Dec 8 10:00–11:15\s+▸$/);
      expect(
        firstScreenRows(toCaseView({ result: r, live: false, width: 68, expanded: new Set() })),
      ).toBe(28);
      // Every Case row, the gutter included, within 68 columns (70 with the indent).
      for (const line of caseText(r)) expect(line.length).toBeLessThanOrEqual(70);
    } finally {
      ui.stop();
    }

    // At 50%, Malicious and Benign stop at 3 lines each.
    const mid = structuredClone(r);
    Object.assign(mid.summary!, { tpPercent: 50, fpPercent: 50 });
    const lines = caseText(mid);
    const find = (needle: string): number => lines.findIndex((line) => line.includes(needle));
    expect(lines[find("AGENT SAYS")]).toContain("Undetermined");
    expect(find("BENIGN") - find("MALICIOUS")).toBe(4);
    expect(find("WOULD FLIP") - find("BENIGN")).toBe(4);
    expect(
      firstScreenRows(toCaseView({ result: mid, live: false, width: 68, expanded: new Set() })),
    ).toBeLessThanOrEqual(28);
  });

  test("Given the same run with a hand-written 120-check trace, When the Case tab renders, Then Looked at names its one source within the width, keeps failed, and the block is 28 rows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "prd15-max-"));
    try {
      const r = await result(join(FIXTURES, "max", "runs", `${MAX}.json`));
      const literals = r.summary!.entities!.slice(0, 5).map((entity) => entity.value);
      const events: Record<string, unknown>[] = [{ type: "agent_start" }, { type: "turn_start" }];
      for (let n = 1; n <= 120; n += 1) {
        const id = `call-${n}`;
        const day = String(1 + (n % 28)).padStart(2, "0");
        const query = `SecurityEvent | where TimeGenerated between (datetime(2026-11-${day}T00:00:00Z) .. datetime(2026-11-${day}T0${n % 9}:30:00Z)) | where Account == "${literals[n % 5]}"`;
        // The first nine carry the citation ids, with the outcomes the run's citedQueries record.
        const cited = ({ 5: "truncated", 7: "zero_rows" } as Record<number, string>)[n];
        const outcome =
          n <= 9
            ? (cited ?? "ok")
            : n % 10 === 0
              ? "zero_rows"
              : n % 17 === 0
                ? "syntax"
                : n % 29 === 0
                  ? "truncated"
                  : "ok";
        events.push(
          {
            type: "tool_execution_start",
            toolCallId: id,
            toolName: "query_security_data",
            args: { query },
          },
          {
            type: "tool_execution_end",
            toolCallId: id,
            toolName: "query_security_data",
            isError: outcome === "syntax",
            result: {
              content: [
                {
                  type: "text",
                  text:
                    outcome === "syntax" ? "Syntax error: SYN0002" : '{"tables":[{"rows":[[1]]}]}',
                },
              ],
            },
          },
          {
            type: "query_step",
            toolCallId: id,
            outcome,
            ...(n <= 9 ? { citationId: `q${n}` } : {}),
          },
        );
      }
      await Bun.write(
        join(dir, "traces", `${MAX}-${MAX_ALERT}.jsonl`),
        `${events.map((event) => JSON.stringify({ at: "2026-12-21T10:00:00.000Z", ...event })).join("\n")}\n`,
      );
      await cp(join(FIXTURES, "max", "runs"), join(dir, "runs"), { recursive: true });
      const ui = await mount(join(dir, "runs"), join(dir, "traces"));
      try {
        const rows = body(ui.frame());
        const at = (needle: string): number => rows.findIndex((row) => row.includes(needle));
        // One source, all 120 checks (§12 A7). At 68 columns its truncated count gives way before
        // the source's name is cut; failed stays, and the detail keeps every count.
        expect(rows[at("LOOKED AT")]).toMatch(
          /LOOKED AT\s+SecurityEvent\s+120 checks · \d+ empty · \d+ failed$/,
        );
        expect(rows[at("LOOKED AT") + 1]).toMatch(/not queried: svc-account-05@cor…\S+ \+2 more$/);
        // 25 rows before §12 A8; its three rules make 28.
        const index = await indexTrace(join(dir, "traces", `${MAX}-${MAX_ALERT}.jsonl`));
        const view = toCaseView({ result: r, index, live: false, width: 68, expanded: new Set() });
        expect(firstScreenRows(view)).toBe(28);
        for (const line of view.rows.flatMap((row) => row.lines).map(lineText)) {
          expect(line.length).toBeLessThanOrEqual(70);
        }
      } finally {
        ui.stop();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

when("PRD-15 AC4 — the Investigation tab on today's captured run", () => {
  test("Given the captured run, When the Investigation tab renders, Then each call is one step whose asked line is distinct, classed by the shared classifier, with one footer line", async () => {
    const ui = await mount(join(FIXTURES, "runs"), join(FIXTURES, "traces"), 120, 60);
    try {
      await ui.press("4", "]");
      const frame = ui.frame();
      const lines = frame.split("\n").map((line) => line.slice(47, 117));
      const steps = lines.filter(
        (line) => /^[▶ ]\s?\d{1,2} /.test(line) && !line.includes("turns ·"),
      );
      expect(steps).toHaveLength(13);

      const index = await indexTrace(join(FIXTURES, "traces", `${BOB}-${BOB_ALERT}.jsonl`));
      const trace = (await Bun.file(join(FIXTURES, "traces", `${BOB}-${BOB_ALERT}.jsonl`)).text())
        .split("\n")
        .filter((row) => row !== "")
        .map(
          (row) =>
            JSON.parse(row) as {
              type: string;
              toolCallId?: string;
              isError?: boolean;
              result?: { content: { text?: string }[] };
            },
        );
      const asked: string[] = [];
      for (const [at, line] of lines.entries()) {
        const step = /^[▶ ]\s?(\d{1,2}) /.exec(line);
        if (step === null || line.includes("turns ·")) continue;
        const call = index.toolCalls[Number(step[1]) - 1]!;
        if (call.toolName !== "query_security_data") continue;
        // The class shown is the shared classifier's on the same call, read independently here.
        const end = trace.find(
          (event) => event.type === "tool_execution_end" && event.toolCallId === call.toolCallId,
        )!;
        const expected = classifyQueryOutcome({
          query: queryArgument(call.args),
          isError: end.isError === true,
          text: end.result!.content.map((part) => part.text ?? "").join(""),
        });
        expect(expected).toBe("ok");
        expect(line).toMatch(/AWSCloudTrail|SecurityAlert/);
        expect(line).toMatch(/ ok · \d+ rows?/);
        const next = (lines[at + 1] ?? "").trim();
        expect(next).not.toBe("");
        asked.push(next);
      }
      expect(asked).toHaveLength(11);
      expect(new Set(asked).size).toBe(11);
      expect(asked).toContain('[16:39–24:00] "bob.jones" → summarize');
      expect(frame).toContain("submitted — False positive");
      // One footer line carries turns, tokens and cost; no step row carries a cost.
      expect(lines.filter((line) => line.includes("$"))).toHaveLength(1);
      expect(lines.find((line) => line.includes("$"))).toMatch(
        /5 turns · 13 calls · 0 failed · .* tokens · \$/,
      );

      // ⏎ on a step shows its KQL and result.
      await ui.press("down", "enter");
      const detail = ui.frame();
      expect(detail).toContain("ARGUMENTS");
      expect(detail).toContain("RESULT");
      expect(detail).toContain("AWSCloudTrail");
    } finally {
      ui.stop();
    }
  });
});

const LIVE_RUN = "01a2f111-0000-7000-8000-0000000000bb";
const LIVE_ALERT = "eeeeeeee-0000-0000-0000-000000000002";

function liveArtifact(results: unknown[] = []): string {
  return JSON.stringify({
    runId: LIVE_RUN,
    startedAt: "2026-12-21T10:00:00.000Z",
    completedAt: new Date().toISOString(),
    status: results.length === 0 ? "running" : "completed",
    alertCount: 1,
    plannedAlerts: [{ alertId: LIVE_ALERT, alertTitle: "Live PRD-15 alert" }],
    traceDir: "",
    model: { provider: "openai", id: "gpt-5.6-luna" },
    limits: { maxTurns: 50, timeoutMs: 600_000 },
    results,
  });
}

const line = (event: Record<string, unknown>): string =>
  `${JSON.stringify({ at: "2026-12-21T10:00:01.000Z", ...event })}\n`;

when("PRD-15 AC5 — following a new-format trace live", () => {
  test("Given a new-format trace appended live, When it gains a running call, an empty count() and a failed query, Then the rows read running → empty, the failure carries its query_step class, and the selection follows only from the newest step", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-live-"));
    const runs = join(root, "runs");
    const traces = join(root, "traces");
    const tracePath = join(traces, `${LIVE_RUN}-${LIVE_ALERT}.jsonl`);
    const artifactPath = join(runs, `${LIVE_RUN}.json`);
    const append = async (...events: Record<string, unknown>[]): Promise<void> => {
      const before = (await Bun.file(tracePath).exists()) ? await Bun.file(tracePath).text() : "";
      await Bun.write(tracePath, before + events.map(line).join(""));
    };
    try {
      await Bun.write(
        artifactPath,
        liveArtifact().replace('"traceDir":""', `"traceDir":${JSON.stringify(traces)}`),
      );
      await append(
        { type: "agent_start" },
        { type: "turn_start" },
        {
          type: "message_start",
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: `<alert>${JSON.stringify({ id: LIVE_ALERT, title: "Live PRD-15 alert", description: "The rule fired on a shadow-copy deletion.", tactics: [], techniques: [], entities: [], native: {} })}</alert>`,
              },
            ],
          },
        },
        {
          type: "tool_execution_start",
          toolCallId: "s1",
          toolName: "get_security_schema",
          args: { tables: ["SecurityEvent"] },
        },
        {
          type: "tool_execution_end",
          toolCallId: "s1",
          toolName: "get_security_schema",
          isError: false,
          result: { content: [{ type: "text", text: "[]" }] },
        },
      );
      const ui = await mount(runs, traces);
      const settle = async (): Promise<void> => {
        await Bun.sleep(1_300);
        await ui.setup.renderOnce();
      };
      try {
        await ui.press("4", "]");
        await append({
          type: "tool_execution_start",
          toolCallId: "q1",
          toolName: "query_security_data",
          args: { query: "SecurityEvent | where Computer =~ 'srv-dc01' | count" },
        });
        await settle();
        expect(ui.frame()).toMatch(/▶ 2 .*SecurityEvent\s+running/);

        await append(
          {
            type: "tool_execution_end",
            toolCallId: "q1",
            toolName: "query_security_data",
            isError: false,
            result: {
              content: [
                {
                  type: "text",
                  text: '{"tables":[{"name":"PrimaryResult","columns":[{"name":"Count","type":"long"}],"rows":[[0]]}],"truncation":{"truncated":false,"returnedRows":1,"maxRows":500}}',
                },
              ],
            },
          },
          { type: "query_step", toolCallId: "q1", outcome: "zero_rows" },
        );
        await settle();
        expect(ui.frame()).toMatch(/▶ 2 .*SecurityEvent\s+empty · 0 rows/);

        // The failure's class comes from its query_step event, not from re-reading the text,
        // which on its own would classify as `other`.
        await append(
          {
            type: "tool_execution_start",
            toolCallId: "q2",
            toolName: "query_security_data",
            args: { query: "SecurityEvent | where Nope == 1" },
          },
          {
            type: "tool_execution_end",
            toolCallId: "q2",
            toolName: "query_security_data",
            isError: true,
            result: { content: [{ type: "text", text: "boom" }] },
          },
          { type: "query_step", toolCallId: "q2", outcome: "unknown_column" },
        );
        await settle();
        const followed = ui.frame();
        expect(followed).toMatch(/▶ 3 .*SecurityEvent\s+failed · unknown_column/);
        // No ● before the run submits (in pane [4]; the run list's ● is the run's live glyph).
        expect(body(followed).join("\n")).not.toContain("●");
        // Calls in the turn under way are filed under it, not under a turn that has not started.
        expect(followed).not.toContain("turn 0");

        // An earlier step selected stays put while a new step appends.
        await ui.press("up");
        await append({
          type: "tool_execution_start",
          toolCallId: "q3",
          toolName: "query_security_data",
          args: { query: "SecurityEvent | take 1" },
        });
        await settle();
        expect(ui.frame()).toMatch(/▶ 2 .*SecurityEvent\s+empty/);
        expect(ui.frame()).toMatch(/ {2}4 .*SecurityEvent\s+running/);

        // The Case tab: progress on one line, Looked at counting what came back, and the alert's
        // own reason expanded.
        await ui.press("[");
        const live = body(ui.frame());
        expect(live.find((row) => row.includes("AGENT SAYS"))).toMatch(
          /INVESTIGATING · 4 steps · latest: \[any time\] all events/,
        );
        // Looked at counts what came back: the running call is not a check yet (§12 A7).
        expect(live.find((row) => row.includes("LOOKED AT"))).toMatch(
          /SecurityEvent\s+2 checks · any time · 1 empty · 1 failed$/,
        );
        expect(ui.frame()).toContain("▾ WHY THE ALERT FIRED");
        expect(ui.frame()).toContain("The rule fired on a shadow-copy deletion.");
      } finally {
        ui.stop();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

when("PRD-15 AC19 — ⏎ on a Case row, and focus", () => {
  test("Given the maximum-length run with 9 cited queries and no trace, When ⏎ is pressed on the first Found item with [4] focused, Then the detail shows the full item, then the cited query's purpose and KQL, and esc returns; with [1] focused ⏎ and g do nothing", async () => {
    const r = await result(join(FIXTURES, "max", "runs", `${MAX}.json`));
    const ui = await mount(join(FIXTURES, "max", "runs"), join(FIXTURES, "max", "traces"));
    try {
      const before = ui.frame();
      // [1] focused: ⏎ and g do not act on the Case tab — no detail opens, the tab does not
      // change. Back on the run list, [4] is exactly as it was.
      await ui.press("1", "enter", "g", "2");
      expect(ui.frame()).toBe(before);

      // [4] focused: Alert, Entities, Looked at, Why, Against, Would flip, Still open, Found 1.
      await ui.press("4", "down", "down", "down", "down", "down", "down", "down", "enter");
      const detail = body(ui.frame()).join(" ").replaceAll(/\s+/g, " ");
      expect(detail).toContain("FOUND · item 1 of 3");
      expect(detail).toContain(
        r.summary!.keyEvidence![0]!.replace(/ \[q7\] \[q9\]$/, "").replaceAll(/\s+/g, " "),
      );
      expect(detail).toContain("CITES");
      expect(detail).toContain("q7 SecurityEvent empty");
      expect(detail).toContain(`asked: ${r.citedQueries![6]!.purpose!}`);
      // Every detail line stays inside the pane: nothing runs into the scrollbar column.
      for (const row of ui.frame().split("\n").slice(4, 30))
        expect(row.slice(47, 118).trimEnd().length).toBeLessThanOrEqual(70);
      expect(detail).toContain("datetime(2026-12-08T10:00:00Z)");
      expect(detail).toContain("q9 not kept");
      await ui.press("escape");
      expect(ui.frame()).toContain("AGENT SAYS");
      expect(ui.frame()).toContain("q9 not kept");
      // No trace: `g` has no step to go to.
      await ui.press("g");
      expect(ui.frame()).toContain("CASE  ·  investigation");
    } finally {
      ui.stop();
    }
  });
});

when("PRD-15 AC21 — Looked at, from a trace", () => {
  test("Given a trace naming some alert entities, When the Case tab renders, Then not queried names only the unnamed one, failed windows drop, union reads unparsed, empty steps read as words, and ⏎ lists every step", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-looked-"));
    const runId = "01a2f222-0000-7000-8000-0000000000cc";
    const alertId = "dddddddd-0000-0000-0000-000000000003";
    try {
      const alert = {
        id: alertId,
        title: "Looked-at alert",
        description: "d",
        tactics: [],
        techniques: [],
        native: {},
        entities: [
          { type: "mailbox", name: "victim-mailbox@corp.com" },
          { type: "host", hostName: "SRV-CASE" },
          { type: "account", name: "bob.jones@corp.com" },
          { type: "account", name: "union-only-user" },
          { type: "cloud-application", name: "Amazon Web Services" },
        ],
      };
      const events: Record<string, unknown>[] = [
        { type: "agent_start" },
        { type: "turn_start" },
        {
          type: "message_start",
          message: {
            role: "user",
            content: [{ type: "text", text: `<alert>${JSON.stringify(alert)}</alert>` }],
          },
        },
      ];
      const queries: [string, string, boolean, string][] = [
        [
          "a",
          'SecurityEvent | where TimeGenerated between (datetime(2026-12-15T16:00:00Z) .. datetime(2026-12-15T17:00:00Z)) | where Computer =~ "srv-case"',
          false,
          "ok",
        ],
        [
          "b",
          'AWSCloudTrail | where UserIdentityUserName =~ "bob.jones" | count',
          false,
          "zero_rows",
        ],
        [
          "c",
          'union SigninLogs, AuditLogs | where UserPrincipalName == "union-only-user"',
          false,
          "ok",
        ],
        [
          "d",
          "SecurityEvent | where TimeGenerated between (datetime(2026-12-01T00:00:00Z) .. datetime(2026-12-02T00:00:00Z)) | where Nope == 1",
          true,
          "unknown_column",
        ],
      ];
      for (const [id, query, failed, outcome] of queries) {
        events.push(
          {
            type: "tool_execution_start",
            toolCallId: id,
            toolName: "query_security_data",
            args: { query },
          },
          {
            type: "tool_execution_end",
            toolCallId: id,
            toolName: "query_security_data",
            isError: failed,
            result: {
              content: [{ type: "text", text: failed ? "boom" : '{"tables":[{"rows":[[1]]}]}' }],
            },
          },
          {
            type: "query_step",
            toolCallId: id,
            outcome,
            ...(id === "b" ? { citationId: "q11" } : {}),
          },
        );
      }
      await Bun.write(join(root, "traces", `${runId}-${alertId}.jsonl`), events.map(line).join(""));
      const summary = {
        tpPercent: 20,
        fpPercent: 80,
        tpReason: "Against, citing the empty step [q11]",
        fpReason: "Why, citing the empty step [q11]",
        whatHappened: "w",
        keyEvidence: ["Found, resting on the empty step [q11]"],
        researchDone: ["Did, resting on the empty step [q11]"],
        wouldFlip: [{ expect: "bob.jones activity", status: "not-seen", cite: "q11" }],
      };
      const artifact = {
        runId,
        status: "completed",
        results: [
          {
            alertId,
            alertTitle: "Looked-at alert",
            status: "completed",
            alert: { startTimeUtc: "2026-12-15T16:39:00Z" },
            summary,
            citations: { resolved: 5, unresolved: 0, unresolvedIds: [] },
          },
        ],
      };
      await Bun.write(join(root, "runs", `${runId}.json`), JSON.stringify(artifact));

      const ui = await mount(join(root, "runs"), join(root, "traces"));
      try {
        const rows = body(ui.frame());
        const looked = rows.findIndex((row) => row.includes("LOOKED AT"));
        // One line per source, most checks first (§12 A7). SecurityEvent's span leaves out its
        // failed step's Dec 1 window and counts the failure; with "not queried" taking a line, the
        // other two sources share one.
        expect(rows[looked]).toMatch(
          /LOOKED AT\s+SecurityEvent\s+2 checks · 16:00–17:00 · 1 failed$/,
        );
        expect(rows[looked]).not.toContain("Dec 1");
        expect(rows[looked + 1]).toContain("+2 more: AWSCloudTrail, SigninLogs + AuditLogs");
        // Then only the mailbox — SRV-CASE is named in another case, bob.jones@corp.com by
        // "bob.jones", union-only-user inside the union, and the cloud application is exempt.
        expect(rows[looked + 2]).toMatch(/not queried: victim-mailbox@corp\.com$/);

        const frame = ui.frame();
        // The empty step, as words: link column, absence line and Would flip.
        expect(rows.find((row) => row.includes("WHY"))).toMatch(/q11 empty ▸$/);
        expect(frame).toMatch(/q11 empty · any time\s+▸/);
        expect(rows.find((row) => row.includes("WOULD FLIP"))).toMatch(/empty q11 ▸$/);

        // ⏎ on Looked at: every step's window and source, and every unqueried entity.
        await ui.press("4", "down", "down", "enter");
        const detail = ui.frame();
        for (const needle of [
          "SecurityEvent",
          "AWSCloudTrail",
          "16:00–17:00",
          "Dec 1",
          "unparsed",
          "failed",
          "NOT QUERIED",
          "victim-mailbox@corp.com",
          // The full counts, every class by name — the review's D2 finding.
          "2 ok · 1 empty · 1 unknown column",
          // Every source, the ones the row folded into "+2 more" included.
          "AWSCloudTrail  1 check · any time · 1 empty",
          "SigninLogs + AuditLogs  1 check",
        ]) {
          expect(detail).toContain(needle);
        }
      } finally {
        ui.stop();
      }

      // The same run without its trace, with counters: only line 2. With neither: no row at all.
      const untraced = structuredClone(artifact);
      Object.assign(untraced.results[0]!, {
        queryOutcomes: { ok: 2, zero_rows: 1, unknown_column: 1 },
      });
      const counted = toCaseView({
        result: untraced.results[0] as RunResult,
        live: false,
        width: 68,
        expanded: new Set(),
      });
      const lookedRow = counted.rows.find((row) => row.key === "looked");
      expect(lookedRow?.lines.map(lineText)).toEqual([
        "  LOOKED AT   4 checks · 1 empty · 1 failed",
      ]);
      const bare = toCaseView({
        result: artifact.results[0] as RunResult,
        live: false,
        width: 68,
        expanded: new Set(),
      });
      expect(bare.rows.find((row) => row.key === "looked")).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

const kql = (at: string, to: string, where: string): string =>
  `SecurityEvent | where TimeGenerated between (datetime(${at}) .. datetime(${to})) | where ${where}`;

/** A Phase-3 run: every new field, an attacker-controlled entity, and its cited queries (AC13). */
function phase3Run(runId: string, alertId: string): Record<string, unknown> {
  return {
    runId,
    status: "completed",
    results: [
      {
        alertId,
        alertTitle: "Phase-3 alert",
        status: "completed",
        alert: {
          severity: "High",
          startTimeUtc: "2026-12-11T23:01:43Z",
          tactics: ["Impact"],
          techniques: ["T1486"],
        },
        summary: {
          tpPercent: 20,
          fpPercent: 80,
          benignBasis: "authorised-activity",
          fpReason: "The maintenance window covered the change [q1] and a later check [q9].",
          tpReason: "A shadow-copy deletion on a domain controller is a ransomware step.",
          whatHappened: "jliu ran vssadmin during a scheduled maintenance window.",
          keyEvidence: [
            "SecurityEvent: no srv-dc01 logons around the alert [q2]",
            "ChangeLog: ticket CHG-42 [q3]",
          ],
          researchDone: ["Listed srv-dc01's Falcon detections [q4]"],
          wouldFlip: [
            { expect: "a second host with the same command", status: "not-seen", cite: "q4" },
            { expect: "jliu sign-in from 188.21.237.101", status: "not-checked" },
          ],
          openQuestion: { ask: "Was the maintenance window approved?", who: "admin" },
          entities: [
            { value: "198.51.100.42", kind: "ip", state: "attacker-controlled" },
            { value: "srv-dc01", kind: "host", state: "compromised" },
            { value: "jliu", kind: "account", state: "clean" },
          ],
        },
        citations: { resolved: 5, unresolved: 0, unresolvedIds: [] },
        citedQueries: [
          {
            id: "q1",
            source: "ChangeLog",
            purpose: "the change window for srv-dc01",
            kql: kql("2026-12-11T22:00:00Z", "2026-12-12T00:00:00Z", 'Computer =~ "srv-dc01"'),
            outcome: "ok",
          },
          {
            id: "q2",
            source: "SecurityEvent",
            purpose: "logons on srv-dc01 near the alert",
            kql: kql("2026-12-11T22:45:00Z", "2026-12-12T01:00:00Z", 'Computer =~ "srv-dc01"'),
            outcome: "zero_rows",
          },
          {
            id: "q3",
            source: "ChangeLog",
            purpose: "the change ticket",
            kql: kql("2026-12-11T00:00:00Z", "2026-12-12T00:00:00Z", 'Ticket == "CHG-42"'),
            outcome: "ok",
          },
          {
            id: "q4",
            source: "CrowdStrikeDetections",
            purpose: "srv-dc01's detections",
            kql: kql("2026-12-11T00:00:00Z", "2026-12-13T00:00:00Z", 'Host =~ "srv-dc01"'),
            outcome: "ok",
          },
        ],
      },
    ],
  };
}

when("PRD-15 AC13 — a Phase-3 run on the Case tab", () => {
  test("Given a Phase-3 run at 20% with every new field and citedQueries but no trace, When the Case tab renders, Then it shows the BP label, the entities by state, Would flip, the open question, typed absence, `uncited`, cited-only Looked at, the cited-query detail, `not kept`, and `g` does nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-ac13-"));
    const runId = "01a2f333-0000-7000-8000-0000000000dd";
    const alertId = "cccccccc-3333-3333-3333-333333333333";
    try {
      await Bun.write(
        join(root, "runs", `${runId}.json`),
        JSON.stringify(phase3Run(runId, alertId)),
      );
      const ui = await mount(join(root, "runs"), join(root, "traces"));
      try {
        const rows = body(ui.frame());
        const row = (needle: string): string => rows.find((text) => text.includes(needle)) ?? "";
        expect(row("AGENT SAYS")).toContain("Benign positive — authorised activity");
        // Affected first, then the source (§12 A6); the fixture's old states read as those roles.
        expect(row("ENTITIES")).toMatch(/srv-dc01 affected · 198\.51\.100\.42 source/);
        expect(rows.join("\n")).not.toMatch(/COMPROMISED|attacker-controlled/);
        expect(row("WOULD FLIP")).toMatch(/a second host with the same command\s+not seen q4 ▸$/);
        expect(rows.join("\n")).toMatch(/jliu sign-in from 188\.21\.237\.101\s+not checked/);
        expect(row("STILL OPEN")).toContain("admin: Was the maintenance window approved?");
        // Typed absence from citedQueries[].outcome and the digest of its KQL.
        expect(rows.join("\n")).toMatch(/q2 empty · 22:45–01:00\s+▸/);
        // `uncited` sits in the link column of Against's last line.
        expect(rows[rows.findIndex((text) => text.includes("AGAINST")) + 1]).toMatch(/uncited$/);
        // Untraced, Looked at's sources are the cited queries' (§12 A7).
        expect(row("LOOKED AT")).toMatch(
          /LOOKED AT\s+SecurityEvent\s+4 checks · Dec 11–12 · 1 empty/,
        );
        // This run records no outcome counters, so there are no totals to close on.
        expect(rows.join("\n")).not.toContain("in all");
        expect(rows.join("\n")).not.toContain("not queried");
        // The 9th cited query, resolved but beyond the 8 kept.
        expect(rows.join("\n")).toContain("q9 not kept");

        // ⏎ on Why: the full text, then each cited query's purpose and KQL.
        await ui.press("4", "down", "down", "down", "enter");
        const why = body(ui.frame()).join(" ").replaceAll(/\s+/g, " ");
        expect(why).toContain("The maintenance window covered the change and a later check.");
        expect(why).toContain("asked: the change window for srv-dc01");
        expect(why).toContain('Computer =~ "srv-dc01"');
        expect(why).toContain("q9 not kept");
        await ui.press("escape");

        // ⏎ on the first Found item and on the Did row.
        await ui.press("down", "down", "down", "down", "enter");
        const found = body(ui.frame()).join(" ").replaceAll(/\s+/g, " ");
        expect(found).toContain("FOUND · item 1 of 2");
        expect(found).toContain("asked: logons on srv-dc01 near the alert");
        await ui.press("escape");
        await ui.press("down", "down", "enter");
        const did = body(ui.frame()).join(" ").replaceAll(/\s+/g, " ");
        expect(did).toContain("DID · item 1 of 1");
        expect(did).toContain("asked: srv-dc01's detections");
        await ui.press("escape");

        // No trace: `g` stays on the Case tab.
        await ui.press("g");
        expect(ui.frame()).toContain("CASE  ·  investigation");
      } finally {
        ui.stop();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("Given the same run with a trace, When `g` is pressed on a citing row, Then Investigation opens with the first cited step selected and marked ●", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-ac13g-"));
    const runId = "01a2f444-0000-7000-8000-0000000000ee";
    const alertId = "cccccccc-4444-4444-4444-444444444444";
    try {
      const run = phase3Run(runId, alertId);
      await Bun.write(join(root, "runs", `${runId}.json`), JSON.stringify(run));
      const cited = (
        run["results"] as {
          citedQueries: { id: string; kql: string; purpose: string; outcome: string }[];
        }[]
      )[0]!.citedQueries;
      const events: Record<string, unknown>[] = [{ type: "agent_start" }, { type: "turn_start" }];
      for (const [n, entry] of cited.entries()) {
        const id = `call-${n + 1}`;
        events.push(
          {
            type: "tool_execution_start",
            toolCallId: id,
            toolName: "query_security_data",
            args: { query: entry.kql, purpose: entry.purpose },
          },
          {
            type: "tool_execution_end",
            toolCallId: id,
            toolName: "query_security_data",
            isError: false,
            result: {
              content: [{ type: "text", text: `[${entry.id}] {"tables":[{"rows":[[1]]}]}` }],
            },
          },
          { type: "query_step", toolCallId: id, outcome: entry.outcome, citationId: entry.id },
        );
      }
      await Bun.write(join(root, "traces", `${runId}-${alertId}.jsonl`), events.map(line).join(""));
      const ui = await mount(join(root, "runs"), join(root, "traces"));
      try {
        // Alert, Entities, Looked at, Why — Why cites q1 first.
        await ui.press("4", "down", "down", "down", "g");
        const frame = ui.frame();
        expect(frame).toContain("case  ·  INVESTIGATION  ·  raw");
        // The first step the Why row cites, selected and marked ● (the run has submitted).
        expect(frame).toMatch(/▶ 1 {2}q1 .*●/);
      } finally {
        ui.stop();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

when("PRD-15 build review — a cited web step", () => {
  test("Given a Found item citing a web search, When it is opened, Then the detail shows the search phrase the run kept, and a trace gives the web step its id from the result's prefix", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-web-"));
    try {
      const summary = {
        tpPercent: 75,
        fpPercent: 25,
        tpReason: "w",
        fpReason: "w",
        whatHappened: "w",
        keyEvidence: ["avsvmcloud.com is a documented SUNBURST domain [w1]"],
        researchDone: [],
      };
      const untraced = {
        alertId: "w",
        alertTitle: "Web alert",
        status: "completed",
        summary,
        citations: { resolved: 1, unresolved: 0, unresolvedIds: [] },
        citedQueries: [{ id: "w1", query: "avsvmcloud.com SUNBURST" }],
      } as unknown as RunResult;
      const found = toCaseView({
        result: untraced,
        live: false,
        width: 68,
        expanded: new Set(),
      }).rows.find((row) => row.key === "found0");
      const detail = (found?.detail ?? []).map(lineText).join("\n");
      expect(detail).toContain("w1  web search");
      expect(detail).toContain("asked: avsvmcloud.com SUNBURST");
      expect(detail).not.toMatch(/w1\s+—\s+—/);

      // From a trace: the `[w1] ` prefix gives the call its id; a page's own "[q3]" does not.
      const path = join(root, "r-w.jsonl");
      await Bun.write(
        path,
        [
          { type: "agent_start" },
          { type: "turn_start" },
          {
            type: "tool_execution_start",
            toolCallId: "s",
            toolName: "web_search",
            args: { query: "avsvmcloud.com SUNBURST" },
          },
          {
            type: "tool_execution_end",
            toolCallId: "s",
            toolName: "web_search",
            isError: false,
            result: {
              content: [{ type: "text", text: "[w1] <web_content>[q3] page</web_content>" }],
            },
          },
        ]
          .map(line)
          .join(""),
      );
      const index = await indexTrace(path);
      expect(index.toolCalls[0]?.citationId).toBe("w1");
      const traced = toCaseView({
        result: { ...untraced, citedQueries: [] } as RunResult,
        index,
        live: false,
        width: 68,
        expanded: new Set(),
      }).rows.find((row) => row.key === "found0");
      expect((traced?.detail ?? []).map(lineText).join("\n")).toContain(
        "asked: avsvmcloud.com SUNBURST",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("PRD-15 §12 A6 — a run written with entity roles", () => {
  /**
   * The console's own schema still required `state` after A6 renamed it, so every new run with
   * entities read as unreadable; every fixture predated A6, so no test loaded one (build review).
   */
  test("it is readable, keeps each role, and shows roles on the row and in the detail", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-roles-"));
    const runId = "01a2f333-0000-7000-8000-0000000000ee";
    const alertId = "cccccccc-4444-4444-4444-444444444444";
    try {
      const run = phase3Run(runId, alertId) as { results: { summary: Record<string, unknown> }[] };
      const summary = run.results[0]?.summary;
      if (summary === undefined) throw new Error("phase3Run has no summary");
      summary["entities"] = [
        { value: "198.51.100.42", kind: "ip", role: "source" },
        { value: "srv-dc01", kind: "host", role: "affected" },
        { value: "jliu", kind: "account", role: "involved" },
      ];
      const path = join(root, `${runId}.json`);
      await Bun.write(path, JSON.stringify(run));

      const artifact = await readRun(path);
      if ("issue" in artifact) throw new Error(`unreadable: ${artifact.issue}`);
      const first = artifact.results[0];
      if (first === undefined) throw new Error("no result");
      expect(first.summary?.entities?.map((entity) => entity.role)).toEqual([
        "source",
        "affected",
        "involved",
      ]);

      const view = toCaseView({ result: first, live: false, width: 68, expanded: new Set() });
      const row = view.rows.find((candidate) => candidate.key === "entities");
      expect(row?.lines.map(lineText).join(" ")).toMatch(
        /srv-dc01 affected · 198\.51\.100\.42 source/,
      );
      const detail = (row?.detail ?? []).map(lineText).join("\n");
      expect(detail).toContain("host · affected");
      expect(detail).toContain("ip · source");
      expect(detail).not.toMatch(/compromised|attacker-controlled/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

when("Would flip on a narrow pane", () => {
  /**
   * Padded to a fixed status column, a row needs 68 columns; at a 100-column terminal the pane has
   * about 54, and the status ran past the edge and wrapped to column 0 (live test, 2026-12-21).
   */
  test("the status drops under its observation instead of running off the pane", async () => {
    const root = await mkdtemp(join(tmpdir(), "prd15-narrow-"));
    const runId = "01a2f333-0000-7000-8000-0000000000dd";
    const alertId = "cccccccc-3333-3333-3333-333333333333";
    try {
      await Bun.write(
        join(root, "runs", `${runId}.json`),
        JSON.stringify(phase3Run(runId, alertId)),
      );
      const ui = await mount(join(root, "runs"), join(root, "traces"), 100, 40);
      try {
        const rows = ui.frame().split("\n");
        const at = rows.findIndex((text) => text.includes("a second host with the same command"));
        expect(at).toBeGreaterThan(0);
        expect(rows[at]).not.toContain("not seen");
        // Under the observation, inside pane [4]'s border, not at the terminal's left edge.
        expect(rows[at + 1]).toMatch(/│\s{10,}not seen q4 ▸\s*│$/);
      } finally {
        ui.stop();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
