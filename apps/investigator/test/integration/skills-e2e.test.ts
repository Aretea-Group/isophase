import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFile, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SentinelApiClient } from "@soc/sentinel-client";

import { InvestigationHarness } from "../../src/harness.ts";
import { DEFAULT_INSTRUCTIONS } from "../../src/instructions.ts";
import { resolveModel } from "../../src/model.ts";
import { computePromptHash } from "../../src/provenance.ts";
import { skillSectionName } from "../../src/skills.ts";
import { createSentinelSourceBundle } from "../../src/source-profile.ts";

/**
 * PRD-13 AC2 — the skills reach a real model as built, and the hash says so.
 *
 * Opt-in by construction, as AC28 is: it needs the lab (Mock Sentinel over a bootstrapped Kusto
 * Emulator) and a provider key, costs a few cents, and skips with a printed reason otherwise. CI
 * has neither, so it never runs there.
 *
 *   bun run infra:up && bun run data:bootstrap   # plus OPENAI_API_KEY in the environment
 */
setDefaultTimeout(600_000);

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const labUrl = process.env["SENTINEL_BASE_URL"] ?? "http://localhost:8787";
const labUp = await fetch(`${labUrl}/health`, { signal: AbortSignal.timeout(2_000) })
  .then(
    async (response) =>
      response.ok && ((await response.json()) as { status?: string }).status === "ok",
  )
  .catch(() => false);
const hasKey = process.env["OPENAI_API_KEY"] !== undefined;
if (!labUp || !hasKey) {
  console.info(
    `[skills-e2e] AC2 skipped — ${[
      ...(labUp ? [] : [`no healthy Mock Sentinel at ${labUrl}`]),
      ...(hasKey ? [] : ["OPENAI_API_KEY is not set"]),
    ].join("; ")}.`,
  );
}

const MODEL = process.env["INVESTIGATOR_MODEL"] ?? "gpt-5.6-luna";
const sentinel = createSentinelSourceBundle({ connector: "mock", baseUrl: labUrl });
const SOURCE_HASH = computePromptHash({
  primaryId: "sentinel",
  sources: new Map([["sentinel", sentinel.profile]]),
});

async function firstAlertId(): Promise<string> {
  const alerts = (await (await fetch(`${labUrl}/alerts`)).json()) as {
    value: { properties: { systemAlertId: string } }[];
  };
  const id = alerts.value[0]?.properties.systemAlertId;
  if (id === undefined) throw new Error("The lab returned no alerts.");
  return id;
}

/** Occurrences of `needle` in `haystack`, without overlaps. */
function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe.skipIf(!labUp || !hasKey)(
  "PRD-13 AC2 — skills through the built bundle and a real model",
  () => {
    test("Given `bun run build` output copied outside the repository, When it investigates one lab alert, Then the artifact's promptHash equals the source tree's", async () => {
      const outside = await mkdtemp(join(tmpdir(), "isophase-ac2-"));
      try {
        // The release build exactly as CI runs it, in its own process.
        const build = Bun.spawn(["bun", "run", "build"], {
          cwd: ROOT,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(await build.exited).toBe(0);
        await copyFile(join(ROOT, "dist", "cli.js"), join(outside, "cli.js"));
        // The bundle keeps its dependencies external (ADR 014); resolve them from the pinned install
        // rather than letting Bun auto-install whatever is newest.
        await symlink(join(ROOT, "node_modules"), join(outside, "node_modules"), "dir");

        const proc = Bun.spawn(["bun", "cli.js", "investigate", "--alert", await firstAlertId()], {
          cwd: outside,
          env: {
            ...process.env,
            SECURITY_SOURCES: "sentinel",
            SENTINEL_CONNECTOR: "mock",
            SENTINEL_BASE_URL: labUrl,
            RUNS_DIR: join(outside, ".data", "runs"),
            INVESTIGATOR_MAX_TURNS: "20",
            PUBLISH_FINDINGS: "false",
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
        expect(stdout).toContain("1/1 completed");

        const artifact = (await readdir(join(outside, ".data", "runs"))).find((name) =>
          name.endsWith(".json"),
        );
        const run = (await Bun.file(join(outside, ".data", "runs", artifact ?? "")).json()) as {
          provenance: { promptHash: string; instructionsLabel: string };
          config: { schemaCoverage?: boolean };
        };
        expect(run.provenance.promptHash).toBe(SOURCE_HASH);
        expect(run.provenance.instructionsLabel).toBe("soc-triage-v13-source-when-several");
        expect(run.config.schemaCoverage).toBe(false);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    test("Given a real model, When it uses the lab's tables, Then the provider payload carries each skill's section text exactly once", async () => {
      const payloads: string[] = [];
      const { model, streamFn } = await resolveModel("openai", MODEL);
      const client = new SentinelApiClient({ baseUrl: labUrl, timeoutMs: 60_000 });
      const bundle = { client, profile: sentinel.profile };
      const harness = new InvestigationHarness({
        securitySources: { sources: new Map([["sentinel", bundle]]), primary: bundle },
        webSearch: { search: async () => [] },
        webFetch: { fetchPage: async () => ({ url: "https://x.test", title: "", content: "" }) },
        model,
        streamFn: (requestModel, context, options) =>
          streamFn(requestModel, context, {
            ...options,
            onPayload: (payload) => {
              payloads.push(JSON.stringify(payload));
              return undefined;
            },
          }),
        instructions: DEFAULT_INSTRUCTIONS,
        maxTurns: 20,
      });

      let securityCalls = 0;
      await harness.investigate(await client.getAlert(await firstAlertId()), {
        onMetrics: (metrics) => {
          securityCalls =
            (metrics.toolCalls["get_security_schema"] ?? 0) +
            (metrics.toolCalls["query_security_data"] ?? 0);
        },
      });

      // The skills load on the first schema or query use, so the run must have made one.
      expect(securityCalls).toBeGreaterThan(0);
      const last = payloads.at(-1) ?? "";
      for (const skill of sentinel.profile.skills) {
        const encoded = JSON.stringify(skill.section).slice(1, -1);
        expect({
          section: skillSectionName(skill.name),
          count: occurrences(last, encoded),
        }).toEqual({
          section: skillSectionName(skill.name),
          count: 1,
        });
      }
      // Before any security tool ran, no skill was sent.
      const first = payloads[0] ?? "";
      for (const skill of sentinel.profile.skills) {
        expect(first).not.toContain(JSON.stringify(skill.section).slice(1, -1));
      }
    });
  },
);
