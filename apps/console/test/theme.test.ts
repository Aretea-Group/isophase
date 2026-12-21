import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestRenderer } from "@opentui/core/testing";

import { env } from "../src/env.ts";
import { runApp } from "../src/ui/app.ts";
import { setThemeMode } from "../src/ui/theme.ts";

let available = true;
try {
  const probe = await createTestRenderer({ width: 20, height: 5 });
  probe.renderer.destroy();
} catch {
  available = false;
}

const when = available ? describe : describe.skip;

/** The dark palette's near-white text, title and heading: invisible on a light background. */
const DARK_ONLY = new Set(["#d0d0d0", "#d7d7d7", "#ffffff"]);

type Frame = { lines: { spans: { text: string; fg: { toInts(): number[] } }[] }[] };

/** Every foreground colour that carries visible text. */
function textColours(frame: Frame): Set<string> {
  const out = new Set<string>();
  for (const line of frame.lines) {
    for (const span of line.spans) {
      if (span.text.trim() === "") continue;
      const [r = 0, g = 0, b = 0] = span.fg.toInts();
      out.add(`#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`);
    }
  }
  return out;
}

when("theme", () => {
  /**
   * The live test ran in a light terminal: body text, headings and pane titles were near-white on
   * white (2026-12-21).
   */
  test("a light terminal gets the light palette, and a later theme change repaints", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "theme-runs-"));
    const setup = await createTestRenderer({ width: 120, height: 30 });
    try {
      const app = await runApp({
        runsDir,
        tracesDir: join(runsDir, "traces"),
        env: { ...env, CONSOLE_THEME: "auto" },
        renderer: setup.renderer,
        exit: () => undefined,
      });
      await app.ready;

      setup.renderer.emit("theme_mode", "light");
      await setup.renderOnce();
      const light = textColours(setup.captureSpans() as unknown as Frame);
      expect([...light].filter((colour) => DARK_ONLY.has(colour))).toEqual([]);
      expect(light.has("#1c1c1c") || light.has("#3a3a3a")).toBe(true);

      setup.renderer.emit("theme_mode", "dark");
      await setup.renderOnce();
      const dark = textColours(setup.captureSpans() as unknown as Frame);
      expect([...dark].some((colour) => DARK_ONLY.has(colour))).toBe(true);
      app.stop();
    } finally {
      setup.renderer.destroy();
      // The palette is module state: leave it as every other test expects it.
      setThemeMode("dark");
      await rm(runsDir, { recursive: true, force: true });
    }
  });
});
