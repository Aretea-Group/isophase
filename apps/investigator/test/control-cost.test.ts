import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import type { SecurityAlert } from "@soc/contracts";
import type { SecurityDataSource } from "@soc/sentinel-client";

import { InProcessControl, type ControlEvent } from "../src/control.ts";
import { testSourceSet } from "./fixtures/source.ts";

/** What an investigation spent has to leave the control however it ends: the watch loop adds it up. */
const ALERT: SecurityAlert = {
  id: "a1",
  title: "t",
  description: "d",
  tactics: [],
  techniques: [],
  entities: [],
  native: { id: "a1" },
};

describe("the cost of a run that did not complete", () => {
  let runsDir: string;

  beforeEach(async () => {
    runsDir = await mkdtemp(join(tmpdir(), "isophase-cost-"));
  });

  afterEach(async () => {
    await rm(runsDir, { recursive: true, force: true });
  });

  /** One run whose only model reply costs $0.31 and is an error; `onReply` runs just before it. */
  async function settle(onReply: (control: InProcessControl) => void): Promise<ControlEvent> {
    const client = {
      listAlerts: () => Promise.resolve([ALERT]),
      getAlert: () => Promise.resolve(ALERT),
      getSchema: () => Promise.resolve({ tables: [] }),
      getCorpus: () => Promise.resolve(undefined),
    } as unknown as SecurityDataSource;
    const control: InProcessControl = new InProcessControl({
      config: {
        provider: "faux",
        modelId: "faux",
        maxTurns: 10,
        timeoutMs: 60_000,
        resultMaxChars: 40_000,
        webSearchConfigured: false,
        runsDir,
        trace: false,
        traceDir: join(runsDir, "traces"),
        traceStream: false,
      },
      deps: {
        securitySources: testSourceSet(client),
        resolveModel: () =>
          Promise.resolve({
            model: fauxProvider().getModel() as unknown as Model<Api>,
            // Not the faux provider's own stream, which prices every reply at zero.
            streamFn: () => {
              onReply(control);
              const message = fauxAssistantMessage([], {
                stopReason: "error",
                errorMessage: "connect ECONNREFUSED",
              });
              message.usage = {
                ...message.usage,
                cost: { input: 0.3, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.31 },
              };
              const stream = createAssistantMessageEventStream();
              stream.push({ type: "error", reason: "error", error: message });
              stream.end(message);
              return stream;
            },
          }),
      },
    });
    const events: ControlEvent[] = [];
    control.subscribe((event) => events.push(event));
    await control.start({ runId: "r1", alertId: "a1" }).settled;
    const last = events.at(-1);
    if (last === undefined) throw new Error("The control reported nothing.");
    return last;
  }

  test("Given a model that fails, When the run settles, Then run_failed carries what it spent", async () => {
    expect(await settle(() => undefined)).toMatchObject({ type: "run_failed", costUsd: 0.31 });
  });

  test("Given an operator who cancels, When the run settles, Then run_cancelled carries what it spent", async () => {
    expect(await settle((control) => control.cancel("r1"))).toMatchObject({
      type: "run_cancelled",
      costUsd: 0.31,
    });
  });

  test("Given a fault outside the run, When it is pinned on the run, Then run_failed carries what it spent", async () => {
    expect(
      await settle((control) => control.containUnhandledRejection(new Error("stray"))),
    ).toMatchObject({ type: "run_failed", error: { message: "stray" }, costUsd: 0.31 });
  });
});
