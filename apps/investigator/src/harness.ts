import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type StreamFn,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, type Api, type Model } from "@earendil-works/pi-ai";
import type { SecurityAlert } from "@soc/contracts";
import {
  classifyQueryOutcome,
  emptyOutcomeCounts,
  queryArgument,
  type QueryOutcomeClass,
} from "@soc/contracts";

import type { WebSearchClient } from "./clients/brave.ts";
import type { WebFetchClient } from "./clients/fetch.ts";
import { buildInitialContext } from "./context.ts";
import type { InvestigationSummary } from "./contracts/summary.ts";
import {
  coverageForSource,
  type SchemaCoverageSettings,
  type SchemaCoverageEvent,
  type SourceCoverageRecord,
} from "./coverage.ts";
import {
  InvestigationAbortedError,
  InvestigationIncompleteError,
  InvestigationModelError,
  InvestigationStepLimitError,
  InvestigationTimeoutError,
} from "./errors.ts";
import { SUBMISSION_DEADLINE_REMINDER, SUBMISSION_FOLLOW_UP } from "./instructions.ts";
import { skillSectionName } from "./skills.ts";
import type { SecuritySourceSet } from "./source-profile.ts";
import { CitationRegistry, type CitedCall } from "./tools/citations.ts";
import { createInvestigationTools, INVESTIGATION_TOOL_NAMES } from "./tools/index.ts";
import { QUERY_SECURITY_DATA } from "./tools/query-security-data.ts";

/**
 * One `query_security_data` call's outcome class, as the harness classified it (PRD-15 D4).
 *
 * Emitted for every query call when it ends — successes, engine errors and argument-validation
 * failures alike. A thrown tool reaches Pi as `details: {}`, so the class cannot ride on the tool
 * result; the console reads it from here instead of re-deriving it. Harness-owned and
 * model-invisible like `schema_coverage`: it goes to the event sink only, never into the model's
 * context. Its own emission moves no hash (PRD-15 AC6).
 */
export interface QueryStepEvent {
  type: "query_step";
  toolCallId: string;
  outcome: QueryOutcomeClass;
  /** The id the tool layer gave a successful call (PRD-15 D11); absent on a failed call. */
  citationId?: string;
}

/** What an investigation's event sink receives: Pi's events, plus the harness's own (PRD-13 §7). */
export type HarnessEvent = AgentEvent | SchemaCoverageEvent | QueryStepEvent;

export interface InvestigateOptions {
  /**
   * Observer for this investigation's Pi events. Off by default: the run artifact is the durable
   * output and a transcript is a debugging aid (PRD-2 §19). Passed per call rather than per
   * harness so a trace belongs to exactly one investigation.
   */
  onEvent?: (event: HarnessEvent) => void;
  /**
   * Stop this investigation from outside (PRD-5 §6).
   *
   * The CLI never passes one — it stops by dying, which is what `SIGINT` does today. A caller that
   * shares a process with the agent has no process to kill, so cancellation has to be a signal.
   */
  signal?: AbortSignal;
  /**
   * An operator premise for turn 0 (PRD-5 §9).
   *
   * It arrives as part of the user message, not as a sixth tool — the agent's capability surface is
   * unchanged. `buildInitialContext` owns the envelope and its sanitisation.
   */
  analystContext?: string;
  /**
   * What this investigation cost, in effort and in money (PRD-6 §6.7).
   *
   * A callback rather than a widened return type, and that is load-bearing: every failure path
   * below throws, so a return value would lose exactly the most expensive runs — the timeout that
   * burned its whole budget is the one a cost comparison most needs. This fires from the `finally`
   * that wraps `agent.prompt()`, before any of them.
   */
  onMetrics?: (metrics: InvestigationMetrics) => void;
}

/**
 * Fixed-size counters, never a trace (ADR 008 §1).
 *
 * `toolCalls` is a record over the five closed tool names and nothing else — not a per-table tally,
 * because once the artifact says which tables were touched the next patch scores whether they were
 * the right ones, and PRD-2 §23's rule is gone without anyone deciding to remove it.
 * `toolCalls.query_security_data` answers *did it do less work for the same answer*, which is the
 * question a memory experiment actually asks, without naming a table.
 */
export interface InvestigationMetrics {
  turns: number;
  toolCalls: Record<string, number>;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    costUsd: number;
  };
  /** What the provider actually served, when it says. `model.id` is only an alias (**D16**). */
  servedModelId?: string;
  /**
   * Every `query_security_data` call, counted by outcome class (PRD-13 §4.1 D18).
   *
   * Counters over a closed set of classes, as `toolCalls` is over a closed set of tools: never the
   * query, never the table. Derived from exactly what a trace records, so
   * `scripts/query-outcomes.ts` counts the same run the same way (AC17).
   */
  queryOutcomes: Record<QueryOutcomeClass, number>;
  /**
   * Per source, what schema coverage did for this investigation (PRD-13 D15). Counters, never a
   * table name: `outcome` says whether turn 0 was pruned at all, which is what lets `evaluate` tell
   * a failed draw from one that never had the flag.
   */
  schemaCoverage: Record<string, SourceCoverageRecord>;
  /** How the submission's citations resolved (PRD-15 D11). Absent without a submission. */
  citations?: { resolved: number; unresolved: number; unresolvedIds: string[] };
  /** The cited calls the result keeps: at most 8 queries and 8 web calls, never a result. */
  citedQueries?: CitedCall[];
}

export interface InvestigationHarnessOptions {
  securitySources: SecuritySourceSet;
  webSearch: WebSearchClient;
  webFetch: WebFetchClient;
  model: Model<Api>;
  streamFn: StreamFn;
  /** Stable system prompt. Injected here so replacing it is a constructor argument (PRD-2 §8). */
  instructions: string;
  thinkingLevel?: ThinkingLevel;
  /** Ceiling on completed agent turns (PRD-2 §17). */
  maxTurns?: number;
  /** Ceiling on elapsed time for one investigation (PRD-2 §17). */
  timeoutMs?: number;
  /** Character budget for a single query result (ADR 002, "result-size limits"). */
  resultMaxChars?: number;
  /** Schema coverage at investigation start (PRD-13 G3). Off when absent. */
  schemaCoverage?: SchemaCoverageSettings;
  log?: (message: string) => void;
}

/**
 * Fold the transcript's assistant messages into one set of counters.
 *
 * Reads `agent.state.messages` rather than `prompt()`'s return value, for the same reason
 * `onMetrics` is a callback: the return value does not exist on the paths that matter.
 */
function collectMetrics(
  messages: readonly AgentMessage[],
  turns: number,
  toolCalls: Record<string, number>,
  queryOutcomes: Record<QueryOutcomeClass, number>,
  schemaCoverage: Record<string, SourceCoverageRecord>,
): InvestigationMetrics {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0 };
  let servedModelId: string | undefined;

  for (const message of messages) {
    if (message.role !== "assistant") continue;
    servedModelId ??= message.responseModel;
    usage.input += message.usage.input;
    usage.output += message.usage.output;
    usage.cacheRead += message.usage.cacheRead;
    usage.cacheWrite += message.usage.cacheWrite;
    usage.totalTokens += message.usage.totalTokens;
    usage.costUsd += message.usage.cost.total;
  }

  // `reasoning` is deliberately not summed: pi-ai documents it as a subset of `output`, so adding
  // it would double-count the most expensive tokens in the run.
  return {
    turns,
    toolCalls,
    usage,
    ...(servedModelId === undefined ? {} : { servedModelId }),
    queryOutcomes,
    schemaCoverage,
  };
}

/** The text a tool result carried to the model, as the trace records it. */
function resultText(result: unknown): string {
  const content = (result as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { type: "text"; text: string } =>
        typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text",
    )
    .map((part) => part.text)
    .join("");
}

/**
 * Prepares, executes, constrains and completes one autonomous SOC investigation.
 *
 * The harness owns the run environment — dependencies, startup context, capabilities, limits and
 * completion semantics — and nothing about security. It never decides how an alert should be
 * investigated; that is the model's job, and encoding a playbook here would defeat the experiment
 * (PRD-2 §3.2).
 *
 * This is the only file in the repository that imports Pi. ADR 002 asks for Pi to sit behind one
 * replaceable boundary, and PRD-2 §24 rules out building a generic agent framework to get it — so
 * the boundary is this class rather than a wrapper package (ADR 005).
 *
 * Instance state is immutable dependencies only. Everything that changes during a run is local to
 * `investigate()`, which is what will let the same harness run investigations concurrently later
 * even though PRD-2 processes alerts sequentially (PRD-2 §5.1).
 */
export class InvestigationHarness {
  readonly #options: InvestigationHarnessOptions;

  constructor(options: InvestigationHarnessOptions) {
    this.#options = options;
  }

  async investigate(
    alert: SecurityAlert,
    options: InvestigateOptions = {},
  ): Promise<InvestigationSummary> {
    const { securitySources, webSearch, webFetch, model, streamFn, instructions } = this.#options;
    const primaryEntry = [...securitySources.sources].find(
      ([, bundle]) => bundle === securitySources.primary,
    );
    if (primaryEntry === undefined) throw new Error("Primary security source is not active.");
    const [primaryId, primary] = primaryEntry;
    const maxTurns = this.#options.maxTurns ?? 50;
    const timeoutMs = this.#options.timeoutMs ?? 1_200_000;

    // Fetched once per investigation, and deliberately not placed into model context. The agent
    // gets table names and pulls the schemas it decides are relevant (PRD-2 §7).
    const loaded = await Promise.all(
      [...securitySources.sources].map(async ([id, bundle]) => {
        const schema = await bundle.client.getSchema();
        return [id, bundle, new Map(schema.tables.map((table) => [table.name, table]))] as const;
      }),
    );
    // Coverage per source, all at once (PRD-13 D12, D13). Each waits at most its budget; with the
    // flag off it is a no-op that reports `off` and lists every table, exactly as before.
    const coverage = await Promise.all(
      loaded.map(([id, bundle, tables]) =>
        coverageForSource({
          client: bundle.client,
          profile: bundle.profile,
          sourceId: id,
          tableNames: [...tables.keys()],
          alert,
          settings: this.#options.schemaCoverage,
          ...(this.#options.log === undefined ? {} : { log: this.#options.log }),
        }),
      ),
    );
    for (const [index, [id]] of loaded.entries()) {
      const view = coverage[index];
      if (view === undefined || view.record.outcome === "off") continue;
      options.onEvent?.({ type: "schema_coverage", source: id, ...view.record, ...view.trace });
    }
    const schemaCoverage = Object.fromEntries(
      loaded
        .map(([id], index) => [id, coverage[index]?.record] as const)
        .flatMap(([id, record]) => (record === undefined ? [] : [[id, record] as const])),
    );
    const toolSources = new Map(
      loaded.map(([id, bundle, tables], index) => {
        const view = coverage[index];
        return [
          id,
          {
            ...bundle,
            tables,
            ...(view?.states === undefined
              ? {}
              : {
                  coverage: {
                    states: view.states,
                    ...(view.pruneAfter === undefined ? {} : { pruneAfter: view.pruneAfter }),
                  },
                }),
          },
        ] as const;
      }),
    );

    let submission: InvestigationSummary | undefined;
    let turns = 0;
    let timedOut = false;
    let aborted = false;
    // Sources the agent has reached through a skill-activating tool. Which of
    // their skills are already loaded is not tracked here: it is read back from the transcript, so
    // the sections Pi replays and the sections this harness believes it sent cannot disagree (D4).
    const activatedSources = new Set<string>();

    // This investigation's citation ids (PRD-15 D11): one registry per investigation, so a second
    // investigation restarts at q1 and never resolves another's ids.
    const citations = new CitationRegistry();
    const tools = createInvestigationTools({
      citations,
      security: {
        sources: toolSources,
        primaryId,
        onUse: (sourceId, toolName) => {
          const profile = toolSources.get(sourceId)?.profile;
          if (profile?.skillActivationTools.includes(toolName) === true) {
            activatedSources.add(sourceId);
          }
        },
      },
      webSearch,
      webFetch,
      ...(this.#options.resultMaxChars === undefined
        ? {}
        : { resultMaxChars: this.#options.resultMaxChars }),
      // First valid submission wins. A second one cannot overwrite an assessment already made.
      onSubmit: (summary) => {
        submission ??= summary;
      },
    });

    // Pi 1.x carries the system prompt and the tool declarations in the transcript's leading system
    // message. Tools go in `initialState` so they are declared there; assigned afterwards, Pi would
    // announce them to the model in a second, mid-conversation system message.
    const agent = new Agent({
      initialState: {
        systemPrompt: instructions,
        model,
        tools,
        ...(this.#options.thinkingLevel === undefined
          ? {}
          : { thinkingLevel: this.#options.thinkingLevel }),
      },
      streamFn,
      // Pi has no built-in turn limit, so the ceiling is ours to enforce. This is also the
      // authoritative stop on submission: a tool's `terminate` flag only halts the loop when every
      // result in the batch sets it, so a submission issued alongside a parallel query would
      // otherwise be ignored and the agent would keep going after it had finished. Error and aborted
      // responses are hard exits in Pi and are not counted, as under 0.x's `shouldStopAfterTurn`.
      finishTurn: ({ message }) => {
        if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
        turns += 1;
        return submission !== undefined || turns >= maxTurns ? { action: "end" } : undefined;
      },
      // Query skills are irrelevant until the agent chooses telemetry, so a source's skills load
      // after its first activating tool use (PRD-13 D3) — the harness decides, never the model.
      // Each skill is one named Pi system-message section (D4): a skill two sources share has one
      // name and is sent once, and a later message can replace or withdraw it by name, which
      // appended `content` never could. Providers that take mid-conversation system messages get
      // the section in place; the rest have the leading system message rebuilt with it.
      prepareNextTurnWithContext: ({ context }) => {
        if (activatedSources.size === 0) return undefined;
        const sent = getCurrentSystemMessage(context.messages)?.sections ?? {};
        const sections: Record<string, string> = {};
        for (const [id, bundle] of securitySources.sources) {
          if (!activatedSources.has(id)) continue;
          for (const skill of bundle.profile.skills) {
            const name = skillSectionName(skill.name);
            if (name in sent || name in sections) continue;
            sections[name] = skill.section;
          }
        }
        if (Object.keys(sections).length === 0) return undefined;
        return { messages: [{ role: "system", content: "", sections, timestamp: Date.now() }] };
      },
    });

    // Fixed keys from the start, so "searched zero times" and "not recorded" are different facts.
    const toolCalls: Record<string, number> = Object.fromEntries(
      INVESTIGATION_TOOL_NAMES.map((name) => [name, 0]),
    );

    const unsubscribe =
      options.onEvent === undefined ? undefined : agent.subscribe(options.onEvent);

    const queryOutcomes = emptyOutcomeCounts();
    // The query text of each in-flight `query_security_data` call, until its result is classified.
    const pendingQueries = new Map<string, string | undefined>();

    // A second subscriber, always on. Tracing writes 0.16-23 MB per investigation and is off by
    // default; a count of tool calls is a number and belongs on the artifact regardless (PRD-6 §6.7).
    const unsubscribeMetrics = agent.subscribe((event) => {
      if (event.type === "tool_execution_start") {
        // Only the closed set: an unknown name would make the record grow with what the agent did.
        const seen = toolCalls[event.toolName];
        if (seen !== undefined) toolCalls[event.toolName] = seen + 1;
        if (event.toolName === QUERY_SECURITY_DATA.name) {
          pendingQueries.set(event.toolCallId, queryArgument(event.args));
        }
        return;
      }
      if (event.type !== "tool_execution_end" || event.toolName !== QUERY_SECURITY_DATA.name) {
        return;
      }
      const outcome = classifyQueryOutcome({
        query: pendingQueries.get(event.toolCallId),
        isError: event.isError,
        text: resultText(event.result),
      });
      pendingQueries.delete(event.toolCallId);
      queryOutcomes[outcome] += 1;
      // The id the tool layer gave a successful call travels with its class, so the console never
      // learns it by parsing the result text (PRD-15 D11).
      const citationId = citations.idFor(event.toolCallId);
      options.onEvent?.({
        type: "query_step",
        toolCallId: event.toolCallId,
        outcome,
        ...(citationId === undefined ? {} : { citationId }),
      });
    });

    // Pi drains a follow-up only when the model would otherwise stop. A valid submission stops the
    // loop first; prose-only completion gets one corrective turn and must still satisfy the same
    // TypeBox tool contract. Nothing here converts or interprets the assistant's prose.
    agent.followUp({
      role: "user",
      content: SUBMISSION_FOLLOW_UP,
      timestamp: Date.now(),
    });

    // Reserve enough wall time for one final provider turn. `steer` is Pi's native way to inject a
    // user message after the active turn; it does not interrupt a tool batch or add a custom loop.
    const reminderLeadMs = Math.min(120_000, Math.floor(timeoutMs / 4));
    const reminderTimer = setTimeout(() => {
      if (submission !== undefined) return;
      agent.steer({
        role: "user",
        content: SUBMISSION_DEADLINE_REMINDER,
        timestamp: Date.now(),
      });
    }, timeoutMs - reminderLeadMs);

    // An Agent owns its AbortSignal and will not accept one, so both the timeout and the caller's
    // signal bridge into abort(). Each sets its own flag first, because abort() alone is
    // indistinguishable afterwards — see the error ladder below.
    const timer = setTimeout(() => {
      timedOut = true;
      agent.abort();
    }, timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      agent.abort();
    };
    // Already-aborted signals never fire the event, so the flag is set from the current state.
    if (options.signal?.aborted === true) aborted = true;
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      if (aborted) throw new InvestigationAbortedError();
      await agent.prompt(
        buildInitialContext(
          primary.profile,
          alert,
          loaded.map(([id, bundle, tables], index) => {
            const view = coverage[index];
            const entry: Parameters<typeof buildInitialContext>[2][number] = {
              id,
              profile: bundle.profile,
              tableNames: view?.tableNames ?? [...tables.keys()],
            };
            if (view?.coverageBlock !== undefined) entry.coverageBlock = view.coverageBlock;
            return entry;
          }),
          options.analystContext,
        ),
      );
    } finally {
      clearTimeout(timer);
      clearTimeout(reminderTimer);
      options.signal?.removeEventListener("abort", onAbort);
      unsubscribe?.();
      unsubscribeMetrics();
      // Inside the `finally`, so the ladder of throws below cannot skip it. The aggregate is
      // already in process — `agent.state` is public and assistant messages carry `usage` — so this
      // recovers a number the harness used to discard rather than reconstructing it from a JSONL.
      options.onMetrics?.({
        ...collectMetrics(agent.state.messages, turns, toolCalls, queryOutcomes, schemaCoverage),
        ...(submission === undefined ? {} : citations.resolve(submission)),
      });
    }

    if (submission) return submission;

    // Order matters below. Timeout and caller-abort are checked first because abort() sets an
    // "aborted" stop reason and populates errorMessage, which would otherwise be misreported as a
    // provider failure — the whole reason both keep their own flag.
    if (timedOut) throw new InvestigationTimeoutError(timeoutMs);
    if (aborted) throw new InvestigationAbortedError();

    // pi-ai's StreamFn contract forbids throwing for request or runtime failures: they arrive as a
    // stop reason plus errorMessage on a normally-resolved prompt(). Without this branch every
    // provider outage would be misreported as the agent simply declining to submit.
    const errorMessage = agent.state.errorMessage;
    if (errorMessage !== undefined) throw new InvestigationModelError(errorMessage);

    if (turns >= maxTurns) throw new InvestigationStepLimitError(maxTurns);

    throw new InvestigationIncompleteError();
  }
}
