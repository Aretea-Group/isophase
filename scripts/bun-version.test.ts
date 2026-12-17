import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";

/**
 * `.bun-version` is the one place Bun's version is set. CI's `setup-bun` steps read it, and the Mock
 * Sentinel image, which cannot read a file for its base tag, must name the same version. A bump
 * edits `.bun-version` and the Dockerfile's `FROM` line; this test fails if the two drift apart or a
 * workflow pins its own version again.
 */
const ROOT = resolve(import.meta.dir, "..");
const version = (await Bun.file(join(ROOT, ".bun-version")).text()).trim();

interface Workflow {
  jobs: Record<string, { steps?: { uses?: string; with?: Record<string, string> }[] }>;
}

describe("the Bun version has one source", () => {
  test(".bun-version holds one exact version", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("the Mock Sentinel image is built on that version", async () => {
    const dockerfile = await Bun.file(join(ROOT, "apps/mock-sentinel/Dockerfile")).text();
    const tags = [...dockerfile.matchAll(/^FROM oven\/bun:(\S+)/gm)].map((match) => match[1]);
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag?.split("-")[0]).toBe(version);
  });

  test("every setup-bun step in CI reads .bun-version", async () => {
    const files = await Array.fromAsync(
      new Bun.Glob("*.yml").scan({ cwd: join(ROOT, ".github/workflows"), absolute: true }),
    );
    const steps = (
      await Promise.all(
        files.map(async (file) => {
          const workflow = Bun.YAML.parse(await Bun.file(file).text()) as Workflow;
          return Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
        }),
      )
    )
      .flat()
      .filter((step) => step.uses?.startsWith("oven-sh/setup-bun@"));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(step.with).toEqual({ "bun-version-file": ".bun-version" });
  });
});
