import { isoDurationMs } from "@soc/contracts";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/**
 * The console's configuration contract.
 *
 * Every key has a default and none is required, which is the whole point. The investigator's
 * `env.ts` validates and throws at import so a missing provider key stops a sweep before it starts
 * (ADR 005 §6); reusing it here would make the console refuse to open a two-week-old run because a
 * key for a model it is never going to call is absent (ADR 006 §3, PRD-3 §6.3).
 *
 * The investigator settings below supply console-started runs. The configuration view selects only
 * non-secret fields to show beside what a given run actually did (PRD-3 §8.6).
 */
export const env = createEnv({
  server: {
    /** Where run artifacts live. Resolved against the working directory, as the investigator does. */
    RUNS_DIR: z.string().min(1).default("runs"),
    INVESTIGATOR_TRACE_DIR: z.string().min(1).default("runs/traces"),
    /** Generated ids-only alert-to-scenario map (PRD-5 §7). Absent means "no markers", not an error. */
    BENCHMARK_MAP_PATH: z.string().min(1).default("fixtures/benchmark-map.generated.json"),
    /** Ceiling on concurrent in-process runs — the only cost ceiling in the repo (PRD-5 §8). */
    CONSOLE_MAX_CONCURRENT_RUNS: z.coerce.number().int().positive().default(2),
    /**
     * Light or dark palette. `auto` follows the background the terminal reports and its later
     * changes; the two fixed values are for terminals that never answer the query.
     */
    CONSOLE_THEME: z.enum(["auto", "dark", "light"]).default("auto"),

    // Used by console-started investigations; the configuration view exposes only safe fields.
    SENTINEL_CONNECTOR: z.enum(["mock", "azure"]).default("mock"),
    SENTINEL_BASE_URL: z.string().min(1).default("http://localhost:8787"),
    SENTINEL_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    AZURE_TENANT_ID: z.string().min(1).optional(),
    AZURE_CLIENT_ID: z.string().min(1).optional(),
    AZURE_CLIENT_SECRET: z.string().min(1).optional(),
    AZURE_LOG_ANALYTICS_WORKSPACE_ID: z.string().min(1).optional(),

    // Defender, on the same terms as everything else here: defaulted or optional, never required.
    // A console must open a two-week-old run without a credential for a tenant it will never call
    // (PRD-8 §4.1 D13 — nothing in the console may assume a Sentinel profile exists either).
    SECURITY_SOURCES: z.string().min(1).default("sentinel"),
    PRIMARY_ALERT_SOURCE: z.string().min(1).optional(),
    DEFENDER_TENANT_ID: z.string().min(1).optional(),
    DEFENDER_CLIENT_ID: z.string().min(1).optional(),
    DEFENDER_CLIENT_SECRET: z.string().min(1).optional(),
    DEFENDER_WORKSPACE_ID: z.string().min(1).optional(),
    DEFENDER_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    DEFENDER_QUERY_MAX_ROWS: z.coerce.number().int().positive().default(500),
    DEFENDER_ALERT_WINDOW: z.string().min(1).default("P7D"),

    INVESTIGATOR_PROVIDER: z.string().min(1).default("openai"),
    INVESTIGATOR_MODEL: z.string().min(1).default("gpt-5.6-luna"),
    INVESTIGATOR_THINKING_LEVEL: z
      .enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
      .default("medium"),
    INVESTIGATOR_MAX_TURNS: z.coerce.number().int().positive().default(50),
    INVESTIGATOR_TIMEOUT_MS: z.coerce.number().int().positive().default(1_200_000),
    INVESTIGATOR_RESULT_MAX_CHARS: z.coerce.number().int().positive().default(40_000),
    /**
     * Schema coverage at investigation start (PRD-13 G3, D14). Off by default: turn 0 then lists
     * every table, exactly as before. On, each source that can prove it lists only tables holding
     * data, names the ones this tenant cannot query and counts the empty ones.
     */
    INVESTIGATOR_SCHEMA_COVERAGE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    /**
     * Opt-in age threshold, an ISO 8601 duration such as `P90D` (D10). Unset, only a table with no
     * rows at all counts as empty. Set, a table whose newest row is older also counts — never for
     * a table without a time column, and never for an alert older than the threshold. Lab eras
     * span 2019 to 2026, so a scored lab run must not set it.
     */
    INVESTIGATOR_SCHEMA_PRUNE_AFTER: z
      .string()
      .min(1)
      .refine((value) => isoDurationMs(value) !== undefined, {
        message: "must be an ISO 8601 duration of days, hours or minutes such as P90D",
      })
      .optional(),
    LLAMA_SERVER_BASE_URL: z.string().min(1).optional(),
    LLAMA_SERVER_MODEL: z.string().min(1).optional(),
    LLAMA_SERVER_CONTEXT_WINDOW: z.coerce.number().int().positive().optional(),
    LLAMA_SERVER_MAX_TOKENS: z.coerce.number().int().positive().optional(),
    LLAMA_SERVER_REASONING_PROFILE: z.enum(["off", "binary", "effort"]).default("off"),
    LLAMA_SERVER_BEARER_TOKEN: z.string().min(1).optional(),
    BRAVE_API_KEY: z.string().min(1).optional(),
    INVESTIGATOR_TRACE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});

export type ConsoleEnv = typeof env;
