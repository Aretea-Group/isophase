import {
  AlertListResponse,
  ApiError,
  CorpusIdentity,
  CoverageResponse,
  QueryResponse,
  type SourceCoverage,
  SecurityAlert,
  SecuritySchema,
  SchemaResponse,
  SecurityAlertResource,
} from "@soc/contracts";

import {
  COVERAGE_FAILURE_BACKOFF_MS,
  EMPTY_CHECK_TTL_MS,
  INVENTORY_TTL_MS,
  TtlCache,
} from "./coverage-cache.ts";
import { SentinelApiError } from "./errors.ts";

/** Alert-oriented, read-only tabular source consumed by investigation control flow (ADR 010 §1). */
export interface SecurityDataSource {
  listAlerts(limit?: number): Promise<SecurityAlert[]>;
  getAlert(id: string): Promise<SecurityAlert>;
  getSchema(): Promise<SecuritySchema>;
  query(query: string): Promise<QueryResponse>;
  getCorpus(): Promise<CorpusIdentity | undefined>;
  /**
   * Which tables can hold evidence (PRD-13 §4.1 D7, ADR 016 §4) — optional, and only a source that
   * can prove it implements it. A source without it behaves as before coverage existed.
   *
   * `pruneAfter` is an ISO 8601 duration: a table with no rows newer than it also counts as empty.
   * Each connector writes its own fixed queries or calls its own metadata; the caller never
   * assembles KQL. These are not the agent's `query()`, so ADR 015's refusals do not apply.
   */
  getCoverage?(pruneAfter?: string): Promise<SourceCoverage>;
}

export interface SentinelApiClientOptions {
  /** Base URL of the Mock Sentinel REST facade, e.g. `http://localhost:8787`. */
  baseUrl: string;
  /** Per-request timeout. Applies to each call, not to a whole investigation. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The loud failure when the default connector meets nothing (PRD-11 §4.1 D5).
 *
 * Shared by the investigator and the console so the two cannot tell the story differently. It says
 * three things and nothing about how to start the lab: which connector is selected, that it needs
 * the lab the package does not carry, and the command that writes a `.env` for a real tenant. The
 * previous text prescribed `bun run dev:mock-sentinel`, which an npm user cannot run.
 *
 * Returns `undefined` for anything but an unreachable mock connector, so callers can fall through
 * to the error as written.
 */
export function describeMockConnectorUnreachable(
  error: unknown,
  baseUrl: string,
): string | undefined {
  if (!(error instanceof SentinelApiError) || error.code !== "unreachable") return undefined;
  return (
    `The mock Sentinel connector is selected (SENTINEL_CONNECTOR=mock) but nothing answers on ` +
    `${baseUrl.replace(/\/+$/, "")}. The mock connector needs the local lab, which is not part of ` +
    `this package. For a real tenant, run \`isophase init\` to write a .env for Defender or Sentinel.`
  );
}

/**
 * Typed client for the Mock Sentinel REST boundary (PRD-1 §7).
 *
 * This is an API client, not a generalised connector abstraction (PRD-2 §5.2), and it holds no
 * agent-runtime types — the Pi tool adapters sit above it (PRD-2 §3.4). Every response is parsed
 * through the shared `@soc/contracts` schema so a drift in the service fails here rather than
 * silently downstream.
 *
 * **This is the lab's HTTP client, and it is inert without Mock Sentinel** (PRD-11 §4.1 D5). It
 * carries no fixtures and no telemetry: it talks to `apps/mock-sentinel`, which is a clone-only
 * service over the Kusto Emulator and is not part of the published package. `SENTINEL_CONNECTOR=mock`
 * stays the default so a lab checkout keeps working with no credentials; from an installed package
 * that default meets an empty port, and `describeMockConnectorUnreachable` is what the operator
 * reads then.
 */
export class SentinelApiClient implements SecurityDataSource {
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  // One lifetime per underlying call (PRD-13 D12). The schema used to be fetched on every alert.
  readonly #schema = new TtlCache<SecuritySchema>({ ttlMs: INVENTORY_TTL_MS });
  readonly #coverage = new TtlCache<SourceCoverage>({
    ttlMs: EMPTY_CHECK_TTL_MS,
    failureBackoffMs: COVERAGE_FAILURE_BACKOFF_MS,
  });

  constructor(options: SentinelApiClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async listAlerts(limit?: number): Promise<SecurityAlert[]> {
    const path = limit === undefined ? "/alerts" : `/alerts?$top=${encodeURIComponent(limit)}`;
    return AlertListResponse.parse(await this.#request("GET", path)).value.map(normaliseMockAlert);
  }

  async getAlert(id: string): Promise<SecurityAlert> {
    const path = `/alerts/${encodeURIComponent(id)}`;
    return normaliseMockAlert(SecurityAlertResource.parse(await this.#request("GET", path)));
  }

  async getSchema(): Promise<SecuritySchema> {
    return this.#schema.get("", async () => {
      const response = SchemaResponse.parse(await this.#request("GET", "/schema"));
      return SecuritySchema.parse({ tables: response.tables });
    });
  }

  /** Mock Sentinel computes coverage inside the Kusto Emulator; this only fetches and caches it. */
  async getCoverage(pruneAfter?: string): Promise<SourceCoverage> {
    const emptyCheck = this.#coverage.has(pruneAfter ?? "") ? "hit" : "miss";
    const { tables } = await this.#coverage.get(pruneAfter ?? "", async () => {
      const path =
        pruneAfter === undefined
          ? "/coverage"
          : `/coverage?pruneAfter=${encodeURIComponent(pruneAfter)}`;
      return CoverageResponse.parse(await this.#request("GET", path));
    });
    return { tables, cache: { emptyCheck } };
  }

  /**
   * Which corpus this environment holds, or `undefined` when it cannot say (PRD-6 §6.8).
   *
   * `undefined` rather than a throw on 404, deliberately: an older Mock Sentinel, or a database
   * built before the marker table existed, must not break `bun run investigate`. The artifact then
   * records no corpus and the report prints `corpus unknown` rather than a fabricated match.
   *
   * Every other failure still throws. A Sentinel that is unreachable is not a Sentinel without a
   * corpus, and collapsing the two would hide an outage behind a missing field.
   */
  async getCorpus(): Promise<CorpusIdentity | undefined> {
    try {
      return CorpusIdentity.parse(await this.#request("GET", "/corpus"));
    } catch (error) {
      if (error instanceof SentinelApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  async query(query: string, timespan?: string): Promise<QueryResponse> {
    const body = timespan === undefined ? { query } : { query, timespan };
    return QueryResponse.parse(await this.#request("POST", "/query", body));
  }

  async #request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const url = `${this.#baseUrl}${path}`;
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";

    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.#timeoutMs) };
    if (body !== undefined) init.body = JSON.stringify(body);

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      // Connection refused, DNS failure, or the per-request timeout firing.
      const reason = error instanceof Error ? error.message : String(error);
      throw new SentinelApiError("unreachable", 0, `${method} ${url} failed: ${reason}`);
    }

    const text = await response.text();
    let payload: unknown;
    try {
      payload = text === "" ? undefined : JSON.parse(text);
    } catch {
      payload = undefined;
    }

    if (!response.ok) {
      const parsed = ApiError.safeParse(payload);
      if (parsed.success) {
        // Pass the service's message through untouched — for query failures it is the Kusto
        // diagnostic, which is the thing that lets a caller repair its own KQL.
        throw new SentinelApiError(
          parsed.data.error.code,
          response.status,
          parsed.data.error.message,
        );
      }
      const detail = text === "" ? response.statusText : text.slice(0, 500);
      throw new SentinelApiError(
        "unreachable",
        response.status,
        `${method} ${url} returned ${response.status}: ${detail}`,
      );
    }

    return payload;
  }
}

function normaliseMockAlert(resource: SecurityAlertResource): SecurityAlert {
  const { properties } = resource;
  return SecurityAlert.parse({
    id: properties.systemAlertId,
    title: properties.alertDisplayName,
    description: properties.description,
    severity: properties.severity,
    status: properties.status,
    alertType: properties.alertType,
    startTimeUtc: properties.startTimeUtc,
    endTimeUtc: properties.endTimeUtc,
    timeGenerated: properties.timeGenerated,
    tactics: properties.tactics,
    techniques: properties.techniques,
    ...(properties.compromisedEntity === undefined
      ? {}
      : { compromisedEntity: properties.compromisedEntity }),
    entities: properties.entities,
    native: resource,
  });
}
