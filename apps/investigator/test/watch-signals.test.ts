import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Subprocess } from "bun";

/**
 * Stopping the loop as a supervisor does it.
 *
 * `bunx isophase` is two processes, and `bunx` passes SIGTERM on. A supervisor that signals the
 * whole group (systemd's default) therefore delivers it to the loop twice within milliseconds, which
 * must not be read as an operator's second Ctrl-C.
 */
const CLI = join(import.meta.dir, "..", "..", "cli", "src", "index.ts");

describe("stop signals", () => {
  let cwd: string;
  let polled: Promise<void>;
  let answer: () => void;
  let source: { url: URL; stop: (force: boolean) => Promise<void> };
  let loop: Subprocess;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "isophase-signals-"));
    const arrived = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    polled = arrived.promise;
    answer = held.resolve;
    // Holds the poll, so the loop cannot have finished stopping when the next signal arrives.
    source = Bun.serve({
      port: 0,
      fetch: async () => {
        arrived.resolve();
        await held.promise;
        return Response.json({ value: [] });
      },
    });
    loop = Bun.spawn(["bun", CLI, "investigate", "--watch"], {
      cwd,
      env: {
        ...process.env,
        SECURITY_SOURCES: "sentinel",
        SENTINEL_CONNECTOR: "mock",
        SENTINEL_BASE_URL: source.url.origin,
        RUNS_DIR: "runs",
        WATCH_CONTROL_SOCKET: "control.sock",
        INVESTIGATOR_TRACE: "false",
      },
      stdout: "ignore",
      stderr: "ignore",
    });
    await polled;
  });

  afterEach(async () => {
    loop.kill("SIGKILL");
    answer();
    await source.stop(true);
    await rm(cwd, { recursive: true, force: true });
  });

  const state = async (): Promise<unknown> =>
    ((await Bun.file(join(cwd, "runs", ".watch", "status.json")).json()) as { state: string })
      .state;

  test("Given one stop delivered twice at once, When the loop is stopped, Then it still stops in good order", async () => {
    loop.kill("SIGTERM");
    await Bun.sleep(100);
    loop.kill("SIGTERM");
    await Bun.sleep(100);
    expect(loop.exitCode).toBeNull();

    answer();
    expect(await loop.exited).toBe(130);
    expect(await state()).toBe("stopped");
  });

  test("Given a loop that is slow to stop, When the operator signals again, Then it exits at once", async () => {
    loop.kill("SIGINT");
    await Bun.sleep(1_200);
    expect(loop.exitCode).toBeNull();

    loop.kill("SIGINT");
    expect(await loop.exited).toBe(130);
    expect(await state()).toBe("polling");
  });
});
