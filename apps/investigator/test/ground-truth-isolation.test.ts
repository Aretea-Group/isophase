import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

/**
 * The load-bearing test for PRD-2 §20.
 *
 * The scenario fixtures hold the answer key — each one's verdict, the KQL that settles it, and the
 * wrong conclusion it was built to catch. An agent that can read them does not have to investigate,
 * and every result produced afterwards would be worthless without anyone noticing. Mock Sentinel
 * carries the same guard for its REST surface (`apps/mock-sentinel/test/scenarios.test.ts`); this is
 * the investigator's half.
 *
 * The oxlint `no-restricted-imports` rule blocks a static import of either the fixtures or the
 * loader. That is necessary and not sufficient: the realistic leak is a runtime read —
 * `Bun.file("fixtures/scenarios/…")` or a path assembled at runtime — which no import rule can see.
 * So this scans source text instead, which catches both.
 */
/**
 * Agent-side source: every tree whose code shares a process with a running agent.
 *
 * `apps/console/src` joins the list under PRD-5. Before it the console was a separate read-only
 * program and this was hygiene; PRD-5 §5.1 executes investigations *inside* the console process, so
 * console source is agent-side source and this is load-bearing. It is also why the queue's scenario
 * mapping arrives as a generated ids-only artifact rather than a read of the fixtures (PRD-5 §7).
 */
/**
 * `apps/cli/src` joins under PRD-11 (§4.3, AC25): it is the tree the published bundle ships, and it
 * now holds the Defender probe that was `scripts/probe-defender.ts` — the one file this scan used
 * to name individually. `scripts/` as a whole can never be a root: `evaluate-runs.ts` reads the
 * answer key on purpose, which is the entire point of ground truth flowing one way, and
 * .oxlintrc.json exempts the directory for exactly that reason.
 */
export const ROOTS = [
  "apps/investigator/src",
  "packages/sentinel-client/src",
  "apps/console/src",
  "apps/cli/src",
] as const;

/** Individual files outside those trees that still have to be scanned. None since PRD-11. */
const FILES: readonly string[] = [];

/** Anything naming the answer key, however it is reached. */
const FORBIDDEN: string[] = [
  "fixtures/scenarios",
  "scenarios/scenarios.ts",
  "loadScenarios",
  "discriminatingEvidence",
  "startingAlertId",
  "evaluatorNotes",
];

function sourceFiles(): Promise<{ path: string; text: string }[]> {
  const glob = new Bun.Glob("**/*.ts");
  const paths = [
    ...ROOTS.flatMap((root) => Array.from(glob.scanSync({ cwd: root, absolute: true }))),
    ...FILES.map((file) => resolve(repositoryRoot, file)),
  ];
  return Promise.all(paths.map(async (path) => ({ path, text: await Bun.file(path).text() })));
}

/**
 * Comment- and string-stripped text, so a call-shape scan cannot be tripped by prose.
 *
 * The needle scans above deliberately run against raw text — a forbidden name in a comment is still
 * a leak of intent. A *call-shape* scan is the opposite: it must not fire on a sentence describing
 * the pattern it forbids, or this file could not document itself.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/**
 * The repository root, derived from this file rather than from the working directory.
 *
 * `ROOTS` are relative and `Bun.Glob` resolves them against `process.cwd()`, which is the
 * repository root under `bun test`. `FILES` must resolve the same way whether the suite is run from
 * the root or from a package directory, and a scan that silently found nothing would pass every
 * assertion below.
 */
const repositoryRoot = resolve(import.meta.dir, "../../..");

const files = await sourceFiles();

describe("ground-truth isolation", () => {
  /**
   * AC25 (PRD-11) — Given `apps/cli/src`, When this suite runs, Then that root is in `ROOTS` and
   * the scan over it finds no `fixtures/scenarios/` read or import. The second half is the
   * `FORBIDDEN` and runtime-read tests below, which run over every root; this pins the first and
   * that the root is not empty — a path that matched nothing would pass them vacuously.
   */
  test("apps/cli/src is a scanned root and contributes files", () => {
    expect(ROOTS).toContain("apps/cli/src");
    const cli = files.filter((f) => f.path.includes("/apps/cli/src/"));
    expect(cli.length).toBeGreaterThan(3);
    expect(cli.some((f) => f.path.endsWith("/probe.ts"))).toBe(true);
  });

  test("the scan covers a non-trivial number of files", () => {
    // Guards the guard: a glob that silently matched nothing would pass every assertion below.
    expect(files.length).toBeGreaterThan(10);
  });

  test.each(FORBIDDEN)("no agent-side source references %s", (needle) => {
    const offenders = files.filter((f) => f.text.includes(needle)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  test("no agent-side source reads the fixtures directory at runtime", () => {
    // Catches Bun.file / readFile / import() against a scenarios path, however it is spelled.
    const pattern = /(?:Bun\.file|readFile|readFileSync|import)\s*\(\s*[^)]*scenarios/i;
    const offenders = files.filter((f) => pattern.test(f.text)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  /**
   * The needle scan above only fires when "scenarios" appears literally inside the call, so it
   * cannot see `Bun.file(userSuppliedPath)`. Today no agent-side code reads a file by a path it was
   * handed, and this keeps it that way: PRD-5 adds an analyst free-text field, and the obvious
   * next request — "let me point it at a file" — would put an arbitrary read into the one tree
   * whose entire security property is that it cannot reach the answer key (PRD-5 §9).
   *
   * Scoped to `apps/investigator/src`: see the comment in the body for why the console is exempt.
   */
  test("the investigator reads no file by a caller-supplied path", () => {
    // Scoped to the investigator, not to every root. The console reads run artifacts and
    // transcripts by paths it computes from its own configuration — that is its entire job, and
    // those paths come from the console's env, never from a model or an operator. The investigator
    // is the tree where a handed-in path would reach the agent, so it is the tree that is scanned.
    const pattern = /(?:Bun\.file|readFileSync|readFile)\s*\(\s*(?!["'`)])/;
    /**
     * The one computed-path read in the investigator, named rather than assumed (PRD-10 §4.2).
     *
     * `seen-alerts.ts` reads `runs/*.json` to learn which alerts were started, which are done and
     * when the others may be tried again — what lets the loop keep no cursor of its own. The loop
     * calls it at startup and again to settle a run that may still have been in progress (ADR 013
     * §12).
     * It is exempt for three reasons that must all still hold, or the exemption goes:
     *
     * 1. It reads only `env.RUNS_DIR`, the investigator's own output directory, which this process
     *    already writes to through `run-artifact.ts`. `fixtures/scenarios/` is not under it.
     * 2. It returns alert ids, counts, times and error class names. No path it computes and nothing
     *    an artifact says about an alert is handed onward, least of all to the agent.
     * 3. Nothing in the harness, the tools or the prompt can reach it: only the CLI adapter and the
     *    loop import it, which the last assertion below holds.
     *
     * Adding a second name here should feel expensive. The guard's value is that the list is short.
     */
    const READ_SEAM = "/apps/investigator/src/seen-alerts.ts";
    const offenders = files
      .filter((f) => f.path.includes("/apps/investigator/src/"))
      .filter((f) => !f.path.endsWith(READ_SEAM))
      .filter((f) => pattern.test(stripComments(f.text)))
      .map((f) => f.path);
    expect(offenders).toEqual([]);

    // The seam is only a seam while it exists: a rename that left the exemption behind would
    // silently re-open the whole tree.
    expect(files.some((f) => f.path.endsWith(READ_SEAM))).toBe(true);

    const importers = files
      .filter((f) => /from "[^"]*seen-alerts\.ts"/.test(f.text))
      .map((f) => f.path.split("/apps/").at(-1));
    expect(importers.toSorted()).toEqual([
      "investigator/src/index.ts",
      "investigator/src/watch.ts",
    ]);
  });
});
