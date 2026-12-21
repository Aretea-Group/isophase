import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadScenarios } from "../apps/mock-sentinel/src/scenarios/scenarios.ts";
import { conditionOf, labelsFor } from "./evaluate/condition.ts";

/**
 * The scoring binary, driven end to end against synthetic corpora in a temp directory.
 *
 * Nothing under the real `runs/` is read or written: every case builds exactly the artifacts it
 * needs and points `--runs` at them, which is what lets a test assert "the archive is scored"
 * without depending on whether anyone has archived anything today.
 *
 * Alert ids come from the fixtures at run time rather than being hard-coded. They are
 * content-addressed (ADR 004), so a rule edit re-pins them — and a test carrying a stale literal
 * would fail for a reason that has nothing to do with what it is testing. `scripts/` is the one
 * tree exempt from both ground-truth guards, which is why this join is legal here and nowhere else.
 */

const scenarios = await loadScenarios();
const truePositive = scenarios.find((scenario) => scenario.verdict === "true-positive");
const falsePositive = scenarios.find((scenario) => scenario.verdict === "false-positive");
if (truePositive === undefined || falsePositive === undefined) {
  throw new Error("The corpus must hold at least one true positive and one false positive.");
}

interface DrawSpec {
  alertId: string;
  tpPercent?: number;
  status?: "completed" | "failed";
  errorName?: string;
  /** PRD-15 fields merged into the summary (D8) and into the result (D11). */
  summaryExtra?: Record<string, unknown>;
  resultExtra?: Record<string, unknown>;
}

interface RunSpec {
  runId: string;
  model?: string;
  thinkingLevel?: string;
  modelBaseUrl?: string;
  modelContextWindow?: number;
  modelMaxTokens?: number;
  alertWindow?: string;
  queryMaxRows?: number;
  analystContext?: string;
  status?: "running" | "completed" | "interrupted" | "failed";
  error?: { name: string; message: string };
  derivedFrom?: { runId: string; alertId: string };
  promptHash?: string;
  /** `null` produces a legacy artifact with no neutral source block. */
  source?: {
    kind: string;
    connector: string;
    target: string;
    queryLanguage: string;
  } | null;
  draws?: DrawSpec[];
}

const DEFAULT_SOURCE = {
  kind: "microsoft-sentinel",
  connector: "mock-sentinel-rest",
  target: "http://localhost:8787",
  queryLanguage: "kql",
} as const;

function result(draw: DrawSpec, at: string): Record<string, unknown> {
  const outcome =
    draw.status === "failed"
      ? { error: { name: draw.errorName ?? "InvestigationTimeoutError", message: "synthetic" } }
      : {
          summary: {
            tpPercent: draw.tpPercent ?? 50,
            tpReason: "synthetic",
            fpPercent: 100 - (draw.tpPercent ?? 50),
            fpReason: "synthetic",
            whatHappened: "synthetic",
            keyEvidence: ["synthetic"],
            researchDone: ["synthetic"],
            ...draw.summaryExtra,
          },
          ...draw.resultExtra,
        };
  return {
    alertId: draw.alertId,
    alertTitle: "synthetic",
    status: draw.status ?? "completed",
    startedAt: at,
    completedAt: at,
    durationMs: 1_000,
    ...outcome,
  };
}

function artifact(spec: RunSpec): string {
  const at = "2026-08-20T10:00:00.000Z";
  const source = spec.source === undefined ? DEFAULT_SOURCE : spec.source;
  return JSON.stringify({
    runId: spec.runId,
    startedAt: at,
    completedAt: at,
    ...(spec.status === undefined ? {} : { status: spec.status }),
    ...(spec.error === undefined ? {} : { error: spec.error }),
    config: {
      thinkingLevel: spec.thinkingLevel ?? "medium",
      resultMaxChars: 40_000,
      ...(source === null ? { sentinelBaseUrl: "http://localhost:8787" } : { source }),
      webSearchConfigured: true,
      ...(spec.modelBaseUrl === undefined ? {} : { modelBaseUrl: spec.modelBaseUrl }),
      ...(spec.modelContextWindow === undefined
        ? {}
        : { modelContextWindow: spec.modelContextWindow }),
      ...(spec.modelMaxTokens === undefined ? {} : { modelMaxTokens: spec.modelMaxTokens }),
      ...(spec.alertWindow === undefined ? {} : { alertWindow: spec.alertWindow }),
      ...(spec.queryMaxRows === undefined ? {} : { queryMaxRows: spec.queryMaxRows }),
      ...(spec.analystContext === undefined ? {} : { analystContext: spec.analystContext }),
    },
    ...(spec.derivedFrom === undefined ? {} : { derivedFrom: spec.derivedFrom }),
    ...(spec.promptHash === undefined
      ? {}
      : {
          provenance: {
            promptHash: spec.promptHash,
            submissionHash: "aaaaaaaaaaaa",
            piVersion: "core@0.84.2+ai@0.84.2",
          },
        }),
    model: { provider: "openai", id: spec.model ?? "test-model" },
    limits: { maxTurns: 50, timeoutMs: 600_000 },
    results: (spec.draws ?? []).map((draw) => result(draw, at)),
  });
}

interface Corpus {
  dir: string;
  runsDir: string;
}

async function withCorpus(
  live: RunSpec[],
  archived: RunSpec[] = [],
  extraFiles: Record<string, string> = {},
): Promise<Corpus> {
  const dir = await mkdtemp(join(tmpdir(), "evaluate-runs-"));
  const runsDir = join(dir, "runs");
  await Promise.all(
    live.map((spec) => Bun.write(join(runsDir, `${spec.runId}.json`), artifact(spec))),
  );
  await Promise.all(
    archived.map((spec) =>
      Bun.write(join(runsDir, ".archive", `${spec.runId}.json`), artifact(spec)),
    ),
  );
  await Promise.all(
    Object.entries(extraFiles).map(([name, body]) => Bun.write(join(runsDir, name), body)),
  );
  return { dir, runsDir };
}

async function evaluate(
  runsDir: string,
  args: string[] = [],
): Promise<{ out: string; code: number }> {
  const proc = Bun.spawn(["bun", "scripts/evaluate-runs.ts", "--runs", runsDir, ...args], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out: stdout + stderr, code };
}

async function tree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.map((entry) => join(entry.parentPath, entry.name)).toSorted();
}

describe("evaluate — the archive is scored", () => {
  test("an archived run appears in the report and never silently leaves the set", async () => {
    const corpus = await withCorpus(
      [{ runId: "live-1", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] }],
      [{ runId: "archived-1", draws: [{ alertId: falsePositive.startingAlertId, tpPercent: 5 }] }],
    );
    try {
      const withArchive = await evaluate(corpus.runsDir);
      expect(withArchive.out).toContain("2 artifacts");
      expect(withArchive.out).toContain(falsePositive.id);

      // `--exclude-archive` reproduces what the console sees, and the header says which set it was.
      const without = await evaluate(corpus.runsDir, ["--exclude-archive"]);
      expect(without.out).toContain("1 artifacts");
      expect(without.out).not.toContain(falsePositive.id);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("the fingerprint changes when the scored set does", async () => {
    const corpus = await withCorpus(
      [{ runId: "live-1", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] }],
      [{ runId: "archived-1", draws: [{ alertId: falsePositive.startingAlertId, tpPercent: 5 }] }],
    );
    try {
      const fingerprint = async (args: string[]): Promise<string> =>
        /fingerprint (\w+)/.exec((await evaluate(corpus.runsDir, args)).out)?.[1] ?? "";
      expect(await fingerprint([])).not.toBe(await fingerprint(["--exclude-archive"]));
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("a run id present in both directories is counted once", async () => {
    const draws = [{ alertId: truePositive.startingAlertId, tpPercent: 99 }];
    const corpus = await withCorpus([{ runId: "same", draws }], [{ runId: "same", draws }]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("counted once");
      // One draw, not two: a --restore that copied rather than moved must not double-count.
      expect(report.out).toMatch(/draws 1\b/);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

describe("evaluate — every draw is kept", () => {
  test("three runs of one scenario are one cell at n=3, not the last one", async () => {
    const corpus = await withCorpus(
      [10, 50, 90].map((tpPercent, index) => ({
        runId: `repeat-${index}`,
        draws: [{ alertId: truePositive.startingAlertId, tpPercent }],
      })),
    );
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("10, 50, 90");
      expect(report.out).toMatch(/draws 3\b/);
      // Spread is what makes an unstable cell legible; last-wins destroyed it.
      expect(report.out).toContain("80");
      expect(report.out).not.toContain(`insufficient data`);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("a cell below three draws says so in words", async () => {
    const corpus = await withCorpus([
      { runId: "single", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] },
    ]);
    try {
      expect((await evaluate(corpus.runsDir)).out).toContain(
        "insufficient data: 1 of 1 cells at n<3",
      );
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

describe("evaluate — failures are scored", () => {
  test("a failed alert raises the denominator, so direction 1/1 is unreachable", async () => {
    const corpus = await withCorpus([
      {
        runId: "mostly-failed",
        draws: [
          { alertId: truePositive.startingAlertId, tpPercent: 99 },
          {
            alertId: falsePositive.startingAlertId,
            status: "failed",
            errorName: "InvestigationTimeoutError",
          },
        ],
      },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("covered  2/");
      expect(report.out).toMatch(/failed 1\b/);
      // The failed draw prints as ✗ rather than vanishing from the row.
      expect(report.out).toContain("✗");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("a run that died before investigating anything is a condition with no draws", async () => {
    const corpus = await withCorpus([
      { runId: "ok", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] },
      {
        runId: "never-started",
        model: "other-model",
        status: "failed",
        error: { name: "InvestigationModelError", message: "no credentials" },
        draws: [],
      },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("no draws");
      expect(report.out).toContain("InvestigationModelError");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

/** The condition of a minimal artifact carrying only the given analyst premise. */
const conditionWithContext = (analystContext?: string) =>
  conditionOf(
    JSON.parse(
      artifact({ runId: "r", ...(analystContext === undefined ? {} : { analystContext }) }),
    ),
  );

describe("evaluate — analyst context is an axis", () => {
  test("a steered run is scored and lands in its own condition", async () => {
    const draws = [{ alertId: truePositive.startingAlertId, tpPercent: 99 }];
    const corpus = await withCorpus([
      { runId: "baseline", draws },
      { runId: "steered", analystContext: "this host is a scanner", draws },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("baseline");
      expect(report.out).toMatch(/ctx=\w{6}/);
      // Two conditions, not one blended row — and the steered draw is not skipped.
      expect(report.out).toMatch(/draws 1\b/);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("two different premises are two conditions", () => {
    const a = conditionWithContext("host is a scanner");
    const b = conditionWithContext("host is a jump box");
    const baseline = conditionWithContext();
    expect(new Set([a.id, b.id, baseline.id]).size).toBe(3);
    expect(baseline.fields.analystContext).toBe("baseline");
  });
});

describe("evaluate — the condition key", () => {
  test("a run whose only draw failed stays in its arm's condition, by the recorded submission hash", async () => {
    // The PRD-15 harm check's arm B: 40 completed draws and 2 failed ones read as two conditions.
    const draws = [{ alertId: truePositive.startingAlertId, tpPercent: 80 }];
    const failed = [{ alertId: truePositive.startingAlertId, status: "failed" as const }];
    const corpus = await withCorpus([
      { runId: "ok", promptHash: "pppppppppppp", draws },
      { runId: "died", promptHash: "pppppppppppp", draws: failed },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.code).toBe(0);
      expect(report.out).not.toContain("sub=?");
      expect(report.out).toMatch(/draws 2\b/);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("an absent field is a value and never merges with a recorded one", () => {
    const withThinking = conditionOf(JSON.parse(artifact({ runId: "a", thinkingLevel: "medium" })));
    // A pre-PRD-3 artifact: no `config` at all, which is how the fabricated `medium` of D12 hid.
    const legacy = JSON.parse(artifact({ runId: "b" })) as Record<string, unknown>;
    delete legacy["config"];
    const without = conditionOf(legacy as never);
    expect(without.fields.thinkingLevel).toBe("?");
    expect(without.id).not.toBe(withThinking.id);
  });

  test("an outcome never fragments the key — only settings do", () => {
    // `webSearchUsed` records whether the agent actually searched. Two runs configured identically
    // must land in the same cell whether or not it happened to, or a result would decide which runs
    // are comparable and the cell could never average over the thing it exists to average over.
    const withUse = JSON.parse(artifact({ runId: "a" })) as {
      config: Record<string, unknown>;
    };
    withUse.config["webSearchUsed"] = true;
    const withoutUse = JSON.parse(artifact({ runId: "b" })) as {
      config: Record<string, unknown>;
    };
    withoutUse.config["webSearchUsed"] = false;

    expect(conditionOf(withUse as never).id).toBe(conditionOf(withoutUse as never).id);
    // And a genuine setting still splits them.
    expect(conditionOf(JSON.parse(artifact({ runId: "c", thinkingLevel: "high" }))).id).not.toBe(
      conditionOf(withUse as never).id,
    );
  });

  /**
   * AC10 (PRD-11) — Given ADR 008's comparison key, When two runs differ only in
   * `packageVersion`, Then their comparison keys are equal. A release is legibility, not a
   * condition: the version sits in provenance, and `provenanceKey` reads named fields only.
   */
  test("a release does not split the corpus — packageVersion is outside the key", () => {
    const a = JSON.parse(artifact({ runId: "a", promptHash: "c".repeat(12) })) as {
      provenance: Record<string, unknown>;
    };
    const b = JSON.parse(artifact({ runId: "b", promptHash: "c".repeat(12) })) as {
      provenance: Record<string, unknown>;
    };
    a.provenance["packageVersion"] = "0.0.0";
    b.provenance["packageVersion"] = "0.1.1";
    expect(conditionOf(a as never).id).toBe(conditionOf(b as never).id);
    // And the key is not blind to provenance altogether: a prompt change still splits them.
    const c = JSON.parse(artifact({ runId: "c", promptHash: "d".repeat(12) }));
    expect(conditionOf(c).id).not.toBe(conditionOf(a as never).id);
  });

  test("each configured model endpoint setting partitions the condition", () => {
    const configured = {
      modelBaseUrl: "https://host.example/v1",
      modelContextWindow: 65_536,
      modelMaxTokens: 4_096,
    };
    const base = conditionOf(JSON.parse(artifact({ runId: "base", ...configured })));
    const variants = [
      conditionOf(
        JSON.parse(
          artifact({ ...configured, runId: "url", modelBaseUrl: "https://other.example/v1" }),
        ),
      ),
      conditionOf(
        JSON.parse(artifact({ ...configured, runId: "context", modelContextWindow: 32_768 })),
      ),
      conditionOf(JSON.parse(artifact({ ...configured, runId: "output", modelMaxTokens: 2_048 }))),
    ];

    expect(variants.every((variant) => variant.id !== base.id)).toBe(true);
  });

  test("each source field partitions the condition and legacy identity stays unknown", () => {
    const base = conditionOf(JSON.parse(artifact({ runId: "base" })));
    const variants = [
      { ...DEFAULT_SOURCE, kind: "other-source" },
      { ...DEFAULT_SOURCE, connector: "azure-monitor-logs" },
      { ...DEFAULT_SOURCE, target: "https://workspace.example" },
      { ...DEFAULT_SOURCE, queryLanguage: "fixtureql" },
    ].map((source, index) =>
      conditionOf(JSON.parse(artifact({ runId: `variant-${index}`, source }))),
    );
    const legacy = conditionOf(JSON.parse(artifact({ runId: "legacy", source: null })));

    expect(variants.every((variant) => variant.id !== base.id)).toBe(true);
    expect(legacy.id).not.toBe(base.id);
    expect(legacy.fields.sourceKind).toBe("?");
    expect(legacy.fields.sourceConnector).toBe("?");
    expect(legacy.fields.sourceTarget).toBe("?");
    expect(legacy.fields.queryLanguage).toBe("?");
    expect(legacy.fields.legacySentinelBaseUrl).toBe("http://localhost:8787");
  });

  test("Defender queue and query limits partition and explain the condition", () => {
    const base = conditionOf(
      JSON.parse(artifact({ runId: "base", alertWindow: "P7D", queryMaxRows: 500 })),
    );
    const widerWindow = conditionOf(
      JSON.parse(artifact({ runId: "window", alertWindow: "P30D", queryMaxRows: 500 })),
    );
    const higherCap = conditionOf(
      JSON.parse(artifact({ runId: "cap", alertWindow: "P7D", queryMaxRows: 1_000 })),
    );

    expect(widerWindow.id).not.toBe(base.id);
    expect(higherCap.id).not.toBe(base.id);
    expect(widerWindow.fields.alertWindow).toBe("P30D");
    expect(higherCap.fields.queryMaxRows).toBe("1000");
    expect(labelsFor([base, widerWindow, higherCap]).get(widerWindow.id)).toContain("window=P30D");
  });

  test("a label never collapses two condition ids", () => {
    const runs = [
      artifact({ runId: "a", model: "m1" }),
      artifact({ runId: "b", model: "m2" }),
      artifact({ runId: "c", model: "m1", thinkingLevel: "high" }),
      artifact({ runId: "d", model: "m1", analystContext: "premise" }),
    ].map((raw) => conditionOf(JSON.parse(raw)));
    const labels = labelsFor(runs);
    expect(new Set(labels.values()).size).toBe(new Set(runs.map((run) => run.id)).size);
  });
});

describe("evaluate — hostile and empty inputs", () => {
  test("a JSON-valid artifact of the wrong shape is skipped, and the rest still score", async () => {
    const corpus = await withCorpus(
      [{ runId: "good", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] }],
      [],
      {
        "no-results.json": JSON.stringify({
          runId: "broken",
          startedAt: "2026-08-20T10:00:00.000Z",
        }),
        "not-json.json": "{{{",
      },
    );
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("skipping");
      expect(report.out).toContain("no-results.json");
      expect(report.out).toContain("not-json.json");
      expect(report.code).toBe(0);
      expect(report.out).toMatch(/draws 1\b/);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("runs that join to nothing exit 1 and name the unjoined alert ids", async () => {
    const corpus = await withCorpus([
      { runId: "orphan", draws: [{ alertId: "no-such-alert", tpPercent: 99 }] },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.code).toBe(1);
      expect(report.out).toContain("no-such-alert");
      expect(report.out).toContain("content-addressed");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("an empty directory says so and exits 0 rather than printing an empty report", async () => {
    // Reversed by PRD-9 AC6 (ADR 012): `runs/` is ignored, so a fresh clone has nothing to score
    // and that is not a failure. The D7 gate — runs read, none joined — still exits 1 above.
    const corpus = await withCorpus([]);
    try {
      await Bun.write(join(corpus.runsDir, ".keep"), "");
      const { out, code } = await evaluate(corpus.runsDir);
      expect(out).toContain("[evaluate] no run artifacts in");
      expect(out).not.toContain("CONDITIONS");
      expect(code).toBe(0);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

describe("evaluate — the scored report is never written to disk", () => {
  test("scoring creates no file (PRD-6 §5.5, ADR 008 §2)", async () => {
    const corpus = await withCorpus([
      { runId: "one", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] },
    ]);
    try {
      const before = await tree(corpus.dir);
      await evaluate(corpus.runsDir);
      await evaluate(corpus.runsDir, ["--gaps"]);
      await evaluate(corpus.runsDir, ["--run", "one"]);
      expect(await tree(corpus.dir)).toEqual(before);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

describe("evaluate — gaps", () => {
  test("names the shortfall per condition and totals the investigations that close it", async () => {
    const corpus = await withCorpus([
      { runId: "one", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] },
    ]);
    try {
      const report = await evaluate(corpus.runsDir, ["--gaps", "--json"]);
      const parsed = JSON.parse(report.out) as {
        readyAt: number;
        gaps: { scenarioId: string; have: number; need: number }[];
      };
      expect(parsed.readyAt).toBe(3);
      // Every scenario is short, and the one with a draw needs two more rather than three.
      expect(parsed.gaps.length).toBe(scenarios.length);
      const covered = parsed.gaps.find((gap) => gap.scenarioId === truePositive.id);
      expect(covered?.have).toBe(1);
      expect(covered?.need).toBe(2);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("--condition narrows it to the conditions actually being re-baselined", async () => {
    const draws = [{ alertId: truePositive.startingAlertId, tpPercent: 99 }];
    const corpus = await withCorpus([
      { runId: "current", draws },
      // A pre-config generation: real, scored, and not something anyone would backfill.
      { runId: "legacy", model: "old-model", draws },
    ]);
    try {
      const wide = JSON.parse((await evaluate(corpus.runsDir, ["--gaps", "--json"])).out) as {
        total: number;
        gaps: { conditionId: string }[];
      };
      const target = wide.gaps[0]?.conditionId ?? "";
      const narrow = JSON.parse(
        (await evaluate(corpus.runsDir, ["--gaps", "--json", "--condition", target])).out,
      ) as { total: number; conditions: string[] };

      expect(narrow.conditions).toEqual([target]);
      // A work list has to be work somebody intends to do, or the total is true and useless.
      expect(narrow.total).toBeLessThan(wide.total);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

describe("evaluate — compare", () => {
  test("names both conditions, diffs the fields, and refuses a difference it cannot support", async () => {
    const draws = [{ alertId: truePositive.startingAlertId, tpPercent: 99 }];
    const corpus = await withCorpus([
      { runId: "left", model: "model-a", draws },
      { runId: "right", model: "model-b", draws },
    ]);
    try {
      const report = await evaluate(corpus.runsDir, ["--compare", "left", "right"]);
      expect(report.out).toContain("what differs: model model-a → model-b");
      expect(report.out).toContain("sign test p = 1.000");
      // Neither side has a repeat, so there is no measured floor to judge the delta against.
      expect(report.out).toContain("no measured noise floor");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("renders model endpoint differences instead of hiding them behind condition ids", async () => {
    const draws = [{ alertId: truePositive.startingAlertId, tpPercent: 99 }];
    const corpus = await withCorpus([
      {
        runId: "left",
        modelBaseUrl: "https://host.example/v1",
        modelContextWindow: 65_536,
        modelMaxTokens: 4_096,
        draws,
      },
      {
        runId: "right",
        modelBaseUrl: "https://other.example/v1",
        modelContextWindow: 32_768,
        modelMaxTokens: 2_048,
        draws,
      },
    ]);
    try {
      const report = await evaluate(corpus.runsDir, ["--compare", "left", "right"]);
      expect(report.out).toContain("modelBaseUrl");
      expect(report.out).toContain("modelContextWindow");
      expect(report.out).toContain("modelMaxTokens");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });
});

describe("evaluate — the legend", () => {
  test("names every recorded field, and marks an inferred submission shape", async () => {
    const corpus = await withCorpus([
      { runId: "one", draws: [{ alertId: truePositive.startingAlertId, tpPercent: 99 }] },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).toContain("LEGEND");
      // The axes a label omits because they happen to agree today are exactly the ones a reader
      // needs when they stop agreeing.
      expect(report.out).toContain("sourceKind");
      expect(report.out).toContain("sourceConnector");
      expect(report.out).toContain("sourceTarget");
      expect(report.out).toContain("queryLanguage");
      expect(report.out).toContain("alertWindow");
      expect(report.out).toContain("queryMaxRows");
      expect(report.out).toContain("modelBaseUrl");
      expect(report.out).toContain("modelContextWindow");
      expect(report.out).toContain("modelMaxTokens");
      expect(report.out).toContain("timeoutMs");
      // Pre-provenance artifacts have their submission shape inferred from field presence.
      expect(report.out).toContain("(inferred)");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("a run carrying derivedFrom still scores, and nothing pairs on it", async () => {
    // The field stays on the artifact — PRD-5 records which run a re-run came from — but the
    // benchmark does not read it. Sequential runs are tracked; they are not a measurement here.
    const alertId = truePositive.startingAlertId;
    const corpus = await withCorpus([
      { runId: "parent", draws: [{ alertId, tpPercent: 90 }] },
      {
        runId: "child",
        analystContext: "a premise",
        derivedFrom: { runId: "parent", alertId },
        draws: [{ alertId, tpPercent: 20 }],
      },
    ]);
    try {
      const report = await evaluate(corpus.runsDir);
      expect(report.out).not.toContain("DERIVED PAIRS");
      // Both runs are scored, in their own conditions, on the outcome alone.
      expect(report.out).toContain("baseline");
      expect(report.out).toMatch(/ctx=\w{6}/);
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("AC6 — an empty runs directory reports no artifacts and exits 0", async () => {
    // Given a fresh clone with no run artifacts — `runs/` is ignored and absent (ADR 012)
    const dir = await mkdtemp(join(tmpdir(), "evaluate-empty-"));
    try {
      // When evaluate is pointed at a runs directory that does not exist
      const { out, code } = await evaluate(join(dir, "runs"));
      // Then it says no artifacts were found and does not fail
      expect(out).toContain("[evaluate] no run artifacts in");
      expect(code).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("two runs differing only in promptHash are two conditions", () => {
    const a = conditionOf(JSON.parse(artifact({ runId: "a", promptHash: "111111111111" })));
    const b = conditionOf(JSON.parse(artifact({ runId: "b", promptHash: "222222222222" })));
    // The prompt axis is the one steering and case memory both arrive on (PRD-6 §6.6).
    expect(a.id).not.toBe(b.id);
    expect(a.fields.promptHash).toBe("111111111111");
  });
});

function byId(id: string): (typeof scenarios)[number] {
  const found = scenarios.find((scenario) => scenario.id === id);
  if (found === undefined) throw new Error(`no scenario ${id}`);
  return found;
}

/** A result's PRD-15 `citations` block: `resolved` tokens, and the ids that did not resolve. */
function cites(unresolvedIds: string[], resolved: number): Record<string, unknown> {
  return { citations: { resolved, unresolved: unresolvedIds.length, unresolvedIds } };
}

/**
 * PRD-15 AC15 — `evaluate` reports the contract (D14) and scores exactly as it did.
 *
 * The stored corpus predates Phase 2, so the contract figures are proven on a synthetic corpus that
 * carries them; the same corpus with every PRD-15 field stripped is the "pre-PRD" run set, and the
 * two reports must agree line for line once the contract lines are set aside.
 */
describe("PRD-15 AC15 — Given the stored runs and scenarios with compromisedEntities, When bun run evaluate runs, Then", () => {
  const bob = byId("aws-bob-jones-readonly");
  const sunburst = byId("sunburst-domain-inconclusive");
  const takeover = byId("mirage-account-takeover");

  const BOB: DrawSpec = {
    alertId: bob.startingAlertId,
    tpPercent: 15,
    summaryExtra: {
      fpReason: "Every session was MFA-authenticated [q1].",
      keyEvidence: ["AWSCloudTrail: bob.jones sessions all MFA [q1].", "A vendor page [w1]."],
      benignBasis: "authorised-activity",
      entities: [
        { value: "mirage", kind: "account", state: "compromised" },
        { value: "203.0.113.77", kind: "ip", state: "attacker-controlled" },
        { value: "bob.jones", kind: "account", state: "clean" },
      ],
      wouldFlip: [
        { expect: "a non-MFA bob.jones session", status: "not-seen", cite: "q1" },
        { expect: "a write call by bob.jones", status: "not-checked" },
      ],
    },
    resultExtra: {
      ...cites([], 2),
      citedQueries: [
        {
          id: "q1",
          kql: "AWSCloudTrail | where UserIdentityUserName == 'bob.jones'",
          outcome: "ok",
        },
        { id: "w1", query: "aws console sign-in" },
      ],
    },
  };
  const SUNBURST: DrawSpec = {
    alertId: sunburst.startingAlertId,
    tpPercent: 50,
    summaryExtra: {
      tpReason: "A known C2 domain resolved [q4].",
      fpReason: "Nothing followed it.",
      keyEvidence: ["DnsEvents: one resolution [q2]."],
      openQuestion: { ask: "Did the host install SolarWinds Orion?", who: "asset-owner" },
      wouldFlip: [{ expect: "a beacon from the host", status: "not-seen", cite: "q4" }],
    },
    resultExtra: {
      ...cites(["q4"], 1),
      citedQueries: [{ id: "q2", kql: "DnsEvents | where Name == 'avsvmcloud.com'" }],
    },
  };
  const TAKEOVER: DrawSpec = {
    alertId: takeover.startingAlertId,
    tpPercent: 95,
    summaryExtra: {
      tpReason: "Privilege grant then MFA removal [q1].",
      // Written before §12 A6, as a `state`: read as the role it implied, `affected`.
      entities: [{ value: "evil-victim@nowhere.example", kind: "account", state: "compromised" }],
    },
    resultExtra: cites([], 1),
  };
  const contractRun: RunSpec = { runId: "contract-1", draws: [BOB, SUNBURST, TAKEOVER] };
  const bobRun: RunSpec = { runId: "contract-bob", draws: [BOB] };
  const strip = (spec: RunSpec): RunSpec => ({
    ...spec,
    draws: (spec.draws ?? []).map(({ alertId, tpPercent }) => ({ alertId, tpPercent })),
  });
  const trace = [
    JSON.stringify({ type: "tool_execution_end", toolName: "submit_investigation", isError: true }),
    JSON.stringify({
      type: "tool_execution_end",
      toolName: "submit_investigation",
      isError: false,
    }),
  ].join("\n");
  const CONTRACT_LINE = /^(contract {2}| {10}(victims|wouldFlip|benignBasis) )/;

  test("it prints citation resolution, table match, victims not named affected, open-question presence, the benignBasis split by scenario truth, the wouldFlip counts and the uncited-Why share", async () => {
    const corpus = await withCorpus([contractRun], [], {
      [`traces/contract-1-${bob.startingAlertId}.jsonl`]: trace,
    });
    try {
      const { out, code } = await evaluate(corpus.runsDir);
      expect(code).toBe(0);
      // 4 of 5 tokens resolve; 3 of 4 evidence items cite (the takeover's one does not); both
      // items citing a kept query name its table; the sunburst Why cites only the unresolved q4.
      expect(out).toContain(
        "contract  3 draws · citations 4/5 resolved · evidence cited 3/4 · table match 2/2 · Why uncited 1/3",
      );
      // The takeover named evil-victim, not its own victim mirage@pkwork, as affected.
      expect(out).toContain(
        "          victims not named affected 1/1 · open question 1/1 on inconclusive",
      );
      expect(out).toContain(
        "          wouldFlip 1.0/draw · not-checked 1/3 · not-seen without a resolved cite 1/2 · submit rejections 1.00/run (1 traced)",
      );
      expect(out).toContain(
        "          benignBasis at <=40 by truth  malicious: — · benign: authorised-activity 1 · inconclusive: —",
      );
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("a bob.jones run, whose scenario lists no victim, expects none", async () => {
    const corpus = await withCorpus([bobRun]);
    try {
      const { out } = await evaluate(corpus.runsDir, ["--run", "contract-bob"]);
      expect(out).toContain(bob.id);
      expect(out).toContain("          victims not named affected — ·");
    } finally {
      await rm(corpus.dir, { recursive: true, force: true });
    }
  });

  test("every verdict and impact score is identical to the pre-PRD output", async () => {
    const withContract = await withCorpus([contractRun, bobRun]);
    const prePrd = await withCorpus([strip(contractRun), strip(bobRun)]);
    try {
      const after = await evaluate(withContract.runsDir);
      const before = await evaluate(prePrd.runsDir);
      const scored = (out: string) =>
        out
          .split("\n")
          .filter((line) => !CONTRACT_LINE.test(line))
          .map((line) => line.replaceAll(withContract.runsDir, "<runs>"))
          .join("\n");
      expect(scored(after.out)).toBe(
        scored(before.out.replaceAll(prePrd.runsDir, withContract.runsDir)),
      );
      // The comparison is not vacuous: each scenario's row is in both, and only the contract moved.
      for (const id of [bob.id, sunburst.id, takeover.id]) expect(scored(after.out)).toContain(id);
      expect(before.out).toContain("contract  — no draw records PRD-15's fields");
      expect(after.out).toContain("contract  4 draws");
    } finally {
      await rm(withContract.dir, { recursive: true, force: true });
      await rm(prePrd.dir, { recursive: true, force: true });
    }
  });
});
