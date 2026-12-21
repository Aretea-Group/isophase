import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestRenderer } from "@opentui/core/testing";
import type { SecurityAlert } from "@soc/contracts";
import type { InvestigationControl } from "@soc/investigator/control";

import { env } from "../src/env.ts";
import { runApp } from "../src/ui/app.ts";

let available = true;
try {
  const probe = await createTestRenderer({ width: 20, height: 5 });
  probe.renderer.destroy();
} catch {
  available = false;
}

const when = available ? describe : describe.skip;

const MODELS = Array.from({ length: 12 }, (_, at) => ({
  provider: "openai",
  id: `model-${String(at).padStart(2, "0")}`,
}));

const ALERT: SecurityAlert = {
  id: "cccccccc-1111-1111-1111-111111111111",
  title: "Picker alert",
  description: "d",
  tactics: [],
  techniques: [],
  entities: [],
  native: { id: "cccccccc-1111-1111-1111-111111111111" },
};

/** A control that offers twelve models and never runs anything. */
const control: InvestigationControl = {
  listAlerts: () => Promise.resolve([ALERT]),
  listModels: () => Promise.resolve(MODELS),
  listTools: () => ["query_security_data", "submit_investigation"],
  start: () => {
    throw new Error("the picker test never starts a run");
  },
  cancel: () => undefined,
  subscribe: () => () => undefined,
  live: () => [],
  shutdown: () => undefined,
};

when("model picker on a short terminal", () => {
  /**
   * A fixed eight-row list overflowed the overlay at 24 rows: the box clipped, the cursor walked
   * past the clip, and the visible rows never moved — `↓` looked dead (live test, 2026-12-21).
   */
  test("↓ keeps the selected model on screen all the way down the list", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "picker-runs-"));
    const setup = await createTestRenderer({ width: 140, height: 24 });
    try {
      const app = await runApp({
        runsDir,
        tracesDir: join(runsDir, "traces"),
        env: { ...env, INVESTIGATOR_PROVIDER: "openai", INVESTIGATOR_MODEL: "model-00" },
        control,
        renderer: setup.renderer,
        exit: () => undefined,
      });
      await app.ready;
      const settle = async (): Promise<void> => {
        await setup.renderOnce();
        await Bun.sleep(50);
        await setup.renderOnce();
      };
      await settle();
      setup.mockInput.pressKey("1");
      await settle();
      setup.mockInput.pressKey("n");
      await settle();
      // The overlay opens on the confirm strip; ↓ reaches context, then the model row.
      setup.mockInput.pressArrow("down");
      setup.mockInput.pressArrow("down");
      await settle();

      for (let at = 0; at < MODELS.length; at += 1) {
        const frame = setup.captureCharFrame();
        const cursorRow = frame.split("\n").find((line) => line.includes("▸ openai/"));
        expect(cursorRow).toContain(`▸ openai/model-${String(at).padStart(2, "0")}`);
        expect(frame).toContain(`${at + 1} of ${MODELS.length}`);
        // The last ↓ would leave the list for the confirm strip; stop on the last model.
        if (at === MODELS.length - 1) break;
        setup.mockInput.pressArrow("down");
        // Each frame depends on the keypress before it, so these cannot run in parallel.
        // eslint-disable-next-line no-await-in-loop
        await settle();
      }

      // ↑ moves the cursor inside the window before the window moves (build review): the
      // full-height layout pass used to clamp the offset, so ↑ dragged the window instead.
      const shown = (): string[] =>
        setup
          .captureCharFrame()
          .split("\n")
          .flatMap((line) => line.match(/openai\/model-\d\d/g) ?? [])
          .filter((name, at, all) => all.indexOf(name) === at)
          .toSorted();
      const before = shown();
      setup.mockInput.pressArrow("up");
      await settle();
      expect(shown()).toEqual(before);
      expect(setup.captureCharFrame()).toContain("▸ openai/model-10");
      app.stop();
    } finally {
      setup.renderer.destroy();
      await rm(runsDir, { recursive: true, force: true });
    }
  });
});
