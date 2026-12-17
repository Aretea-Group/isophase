import type { TokenCredential } from "@azure/identity";
import {
  QueryResponse,
  QueryTable,
  SecurityAlert,
  SecuritySchema,
  externalAccessRefusal,
  isoDurationMs,
  usesExternalAccess,
  type CorpusIdentity,
  type SourceCoverage,
} from "@soc/contracts";
import { z } from "zod";

import type { SecurityDataSource } from "./client.ts";
import {
  COVERAGE_FAILURE_BACKOFF_MS,
  EMPTY_CHECK_TTL_MS,
  INVENTORY_TTL_MS,
  TtlCache,
} from "./coverage-cache.ts";
import { SentinelApiError, type SentinelApiErrorCode } from "./errors.ts";
import { applyRowCap, isControlCommand, KUSTO_IDENTIFIER, withRowCap } from "./query-text.ts";

const LOGS_ENDPOINT = "https://api.loganalytics.azure.com";
const LOGS_SCOPE = "https://api.loganalytics.io/.default";
const QUERY_MAX_ROWS = 500;
const TOKEN_EXPIRY_SKEW_MS = 60_000;
const ERROR_BODY_MAX_BYTES = 32 * 1024;
/**
 * The coverage confirmation's shape (PRD-13 §4.4, Phase 0b): 840 legs answered in one query in about
 * a second, cold, on a live workspace. Batches still bound what one failure costs: a failed batch
 * leaves only its own tables `available` (D9).
 */
const CONFIRM_BATCH_LEGS = 200;
const CONFIRM_CONCURRENCY = 4;

const ErrorInfo = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  details: z
    .array(z.object({ code: z.string().optional(), message: z.string().min(1) }))
    .optional(),
  get innererror() {
    return ErrorInfo.optional();
  },
});

const ErrorResponse = z.object({ error: ErrorInfo });

const AzureQueryResponse = z.object({
  tables: z.array(QueryTable),
  error: ErrorInfo.optional(),
});

const MetadataResponse = z.object({
  tables: z.array(
    z.object({
      name: z.string().min(1),
      // The column an age threshold filters on (PRD-13 D8, D10); present on every table Phase 0b saw.
      timespanColumn: z.string().min(1).optional(),
      columns: z.array(z.object({ name: z.string().min(1), type: z.string().min(1) })),
    }),
  ),
  workspaces: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      resourceId: z.string().min(1),
    }),
  ),
});

type Metadata = z.infer<typeof MetadataResponse>;
type AzureQueryResult = z.infer<typeof AzureQueryResponse>;

export interface AzureSentinelClientOptions {
  credential: TokenCredential;
  workspaceId: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

const ALERT_COLUMNS = [
  "SystemAlertId",
  "TimeGenerated",
  "DisplayName",
  "AlertName",
  "AlertSeverity",
  "Description",
  "Status",
  "AlertType",
  "VendorOriginalId",
  "VendorName",
  "ProductName",
  "ProductComponentName",
  "ProviderName",
  "Tactics",
  "Techniques",
  "SubTechniques",
  "StartTime",
  "EndTime",
  "ProcessingEndTime",
  "ConfidenceLevel",
  "ConfidenceScore",
  "CompromisedEntity",
  "RemediationSteps",
  "AlertLink",
  "ExtendedProperties",
  "Entities",
] as const;

const ALERT_PROJECTION = ALERT_COLUMNS.join(", ");

/** Non-secret Azure Monitor target recorded in run artifacts. */
export function azureWorkspaceUrl(workspaceId: string): string {
  return `${LOGS_ENDPOINT}/v1/workspaces/${encodeURIComponent(workspaceId)}`;
}

function kqlString(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function diagnostic(error: z.infer<typeof ErrorInfo>): string {
  const details = error.details?.map((detail) => detail.message).filter(Boolean) ?? [];
  const nested = error.innererror === undefined ? [] : [diagnostic(error.innererror)];
  return [error.message, ...details, ...nested].join("; ");
}

async function boundedErrorText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return "";

  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < ERROR_BODY_MAX_BYTES) {
      // eslint-disable-next-line no-await-in-loop -- a response body stream must be read in order
      const { done, value } = await reader.read();
      if (done) break;
      const kept = value.subarray(0, ERROR_BODY_MAX_BYTES - size);
      chunks.push(kept);
      size += kept.length;
      if (kept.length < value.length || size === ERROR_BODY_MAX_BYTES) {
        void reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.trim() === "") return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function entities(value: unknown): SecurityAlert["entities"] {
  const parsed = jsonValue(value);
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((candidate) => {
    const entity = z.json().safeParse(candidate);
    return entity.success ? [entity.data] : [];
  });
}

function text(row: Readonly<Record<string, unknown>>, column: string): string {
  const value = row[column];
  return value === null || value === undefined ? "" : String(value);
}

function optionalText(row: Readonly<Record<string, unknown>>, column: string): string | undefined {
  const value = text(row, column);
  return value === "" ? undefined : value;
}

function iso(value: string): string | undefined {
  if (value === "") return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return String(value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function projectAlert(row: Readonly<Record<string, unknown>>): SecurityAlert {
  const systemAlertId = text(row, "SystemAlertId");
  const severity = optionalText(row, "AlertSeverity");
  const status = optionalText(row, "Status");
  const alertType = optionalText(row, "AlertType");
  const startTimeUtc = iso(text(row, "StartTime"));
  const endTimeUtc = iso(text(row, "EndTime"));
  const timeGenerated = iso(text(row, "TimeGenerated"));
  const compromisedEntity = optionalText(row, "CompromisedEntity");

  return SecurityAlert.parse({
    id: systemAlertId,
    title: text(row, "DisplayName") || text(row, "AlertName"),
    description: text(row, "Description"),
    ...(severity === undefined ? {} : { severity }),
    ...(status === undefined ? {} : { status }),
    ...(alertType === undefined ? {} : { alertType }),
    ...(startTimeUtc === undefined ? {} : { startTimeUtc }),
    ...(endTimeUtc === undefined ? {} : { endTimeUtc }),
    ...(timeGenerated === undefined ? {} : { timeGenerated }),
    tactics: stringList(row["Tactics"]),
    techniques: [
      ...new Set([...stringList(row["Techniques"]), ...stringList(row["SubTechniques"])]),
    ],
    ...(compromisedEntity === undefined ? {} : { compromisedEntity }),
    entities: entities(row["Entities"]),
    native: row,
  });
}

function namedRows(table: z.infer<typeof QueryTable>): Record<string, unknown>[] {
  return table.rows.map((row) =>
    Object.fromEntries(table.columns.map((column, index) => [column.name, row[index]])),
  );
}

/**
 * The tables `Usage` records as having ingested data, inside the threshold when one is set and
 * otherwise across all the span `Usage` covers (PRD-13 D8). It only proposes candidates: a table it
 * does not name is confirmed directly before it is called empty, because `Usage`'s span can be
 * shorter than a table's retention and `Usage` does not name every table (Phase 0b: not itself).
 */
function usageQuery(windowSeconds: number | undefined): string {
  return windowSeconds === undefined
    ? "Usage | distinct DataType"
    : `Usage | where TimeGenerated > ago(${windowSeconds}s) | distinct DataType`;
}

interface ConfirmationLeg {
  name: string;
  timespanColumn?: string | undefined;
}

/**
 * One leg per candidate, each answering with a row whether or not the table holds anything
 * (PRD-13 D8): `T | take 1 | count | extend Table = "T"`. With a threshold, a table whose
 * `timespanColumn` passes the identifier check is filtered to rows newer than it; any other table
 * keeps the time-unbounded leg and is never pruned by age (D10).
 *
 * Only names from the workspace's own `/metadata` are interpolated, each checked against the Kusto
 * identifier pattern by the caller.
 */
function confirmationQuery(
  legs: readonly ConfirmationLeg[],
  windowSeconds: number | undefined,
): string {
  const parts = legs.map(({ name, timespanColumn }) => {
    const filter =
      windowSeconds !== undefined &&
      timespanColumn !== undefined &&
      KUSTO_IDENTIFIER.test(timespanColumn)
        ? ` | where ${timespanColumn} > ago(${windowSeconds}s)`
        : "";
    return `(${name}${filter} | take 1 | count | extend Table = "${name}")`;
  });
  return `union isfuzzy=true ${parts.join(", ")} | project Table, Count`;
}

/** Runs `work` over `items` in batches of `size`, at most `concurrency` at once, settling each. */
async function settleInBatches<T, R>(
  items: readonly T[],
  size: number,
  concurrency: number,
  work: (batch: readonly T[]) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const batches = Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
  const settled: PromiseSettledResult<R>[] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < batches.length) {
      const index = next;
      next += 1;
      const batch = batches[index] ?? [];
      try {
        // eslint-disable-next-line no-await-in-loop -- a lane runs its batches one after another
        settled[index] = { status: "fulfilled", value: await work(batch) };
      } catch (reason) {
        settled[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, lane));
  return settled;
}

export class AzureSentinelClient implements SecurityDataSource {
  readonly #credential: TokenCredential;
  readonly #workspaceId: string;
  readonly #timeoutMs: number;

  #token: { value: string; expiresAt: number } | undefined;
  #tokenRequest: Promise<string> | undefined;
  // The metadata never expired before PRD-13 (D12): a watch loop saw the tables of its first hour
  // forever. It now lives as long as any other inventory.
  readonly #metadata = new TtlCache<Metadata>({ ttlMs: INVENTORY_TTL_MS });
  readonly #emptyCheck = new TtlCache<ReadonlySet<string>>({
    ttlMs: EMPTY_CHECK_TTL_MS,
    failureBackoffMs: COVERAGE_FAILURE_BACKOFF_MS,
  });

  constructor(options: AzureSentinelClientOptions) {
    this.#credential = options.credential;
    this.#workspaceId = options.workspaceId;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async listAlerts(top?: number): Promise<SecurityAlert[]> {
    if (top !== undefined && (!Number.isInteger(top) || top < 1 || top > QUERY_MAX_ROWS)) {
      throw new SentinelApiError(
        "bad_request",
        400,
        `top must be an integer from 1 to ${QUERY_MAX_ROWS}.`,
      );
    }

    const requested = top ?? QUERY_MAX_ROWS + 1;
    const result = await this.query(
      `SecurityAlert\n| order by TimeGenerated desc\n| take ${requested}\n| project ${ALERT_PROJECTION}`,
    );
    if (top === undefined && result.truncation.truncated) {
      throw new SentinelApiError(
        "bad_request",
        400,
        `Workspace has more than ${QUERY_MAX_ROWS} alerts. Select one alert by id or request a bounded list.`,
      );
    }

    const metadata = await this.#getMetadata();
    const table = result.tables[0];
    if (table === undefined) return [];
    this.#workspace(metadata);
    return namedRows(table).map(projectAlert);
  }

  async getAlert(id: string): Promise<SecurityAlert> {
    const result = await this.query(
      `SecurityAlert\n| where SystemAlertId == ${kqlString(id)}\n| take 1\n| project ${ALERT_PROJECTION}`,
    );
    const row = result.tables[0] === undefined ? undefined : namedRows(result.tables[0])[0];
    if (row === undefined) {
      throw new SentinelApiError("not_found", 404, `No alert with id ${id}`);
    }

    const metadata = await this.#getMetadata();
    this.#workspace(metadata);
    return projectAlert(row);
  }

  async getSchema(): Promise<SecuritySchema> {
    const metadata = await this.#getMetadata();
    this.#workspace(metadata);
    return SecuritySchema.parse({
      tables: metadata.tables.map((table) => ({
        name: table.name,
        columns: table.columns.map((column) => ({ name: column.name, type: column.type })),
      })),
    });
  }

  async query(query: string, timespan?: string): Promise<QueryResponse> {
    if (isControlCommand(query)) {
      throw new SentinelApiError(
        "query_error",
        400,
        "Control commands are not permitted. Azure Sentinel queries must be read-only KQL.",
      );
    }
    const external = usesExternalAccess(query);
    if (external !== undefined) {
      throw new SentinelApiError("query_error", 400, externalAccessRefusal(external));
    }

    // `take` and the reported cap derive from one constant. They used to be `QUERY_MAX_ROWS = 500`
    // and a hard-coded `| take 501`, two places that had to agree by hand — raise the constant
    // alone and the connector reports a complete result for a response the engine truncated
    // (PRD-8 §4.1 D15, AC16).
    const result = await this.#postQuery(withRowCap(query, QUERY_MAX_ROWS), timespan);
    if (result.error !== undefined) {
      throw new SentinelApiError("query_error", 200, diagnostic(result.error));
    }

    return QueryResponse.parse(applyRowCap(result.tables, QUERY_MAX_ROWS));
  }

  /**
   * Which tables hold anything, with or without an age threshold (PRD-13 D7, D8).
   *
   * The inventory is the cached `/metadata`. `empty` is `Usage`'s candidates confirmed by batched
   * `take 1 | count` legs, cached for an hour per threshold, and a failure is not re-issued for five
   * minutes. A leg that is missing or whose batch failed leaves its table `available` (D9); only
   * when every batch fails is coverage itself a failure.
   *
   * Nothing is `inaccessible`: Phase 0b found no permissions deny list in `/metadata` (§4.4 F4), and
   * a table the identity cannot read is one `/metadata` does not list.
   */
  async getCoverage(pruneAfter?: string): Promise<SourceCoverage> {
    const thresholdMs = pruneAfter === undefined ? undefined : isoDurationMs(pruneAfter);
    if (pruneAfter !== undefined && thresholdMs === undefined) {
      throw new Error(
        `Coverage threshold must be an ISO 8601 duration such as P90D; got "${pruneAfter}".`,
      );
    }
    const cache = {
      inventory: this.#metadata.has("") ? "hit" : "miss",
      emptyCheck: this.#emptyCheck.has(pruneAfter ?? "") ? "hit" : "miss",
    } as const;
    const metadata = await this.#getMetadata();
    this.#workspace(metadata);
    const windowSeconds = thresholdMs === undefined ? undefined : Math.floor(thresholdMs / 1000);
    const empty = await this.#emptyCheck.get(pruneAfter ?? "", () =>
      this.#emptyTables(metadata.tables, windowSeconds),
    );
    return {
      tables: Object.fromEntries(
        metadata.tables.map((table) => [table.name, empty.has(table.name) ? "empty" : "available"]),
      ),
      cache,
    };
  }

  async getCorpus(): Promise<CorpusIdentity | undefined> {
    return undefined;
  }

  async #emptyTables(
    tables: Metadata["tables"],
    windowSeconds: number | undefined,
  ): Promise<ReadonlySet<string>> {
    const usage = await this.#postQuery(usageQuery(windowSeconds));
    if (usage.error !== undefined) {
      throw new SentinelApiError("query_error", 200, diagnostic(usage.error));
    }
    const recent = new Set(
      (usage.tables[0] === undefined ? [] : namedRows(usage.tables[0])).flatMap((row) =>
        typeof row["DataType"] === "string" ? [row["DataType"]] : [],
      ),
    );
    const legs = tables.filter(
      (table) => KUSTO_IDENTIFIER.test(table.name) && !recent.has(table.name),
    );
    if (legs.length === 0) return new Set();

    const settled = await settleInBatches(
      legs,
      CONFIRM_BATCH_LEGS,
      CONFIRM_CONCURRENCY,
      async (batch) => {
        const result = await this.#postQuery(confirmationQuery(batch, windowSeconds));
        // A 200 carrying an error is a failed batch, whatever legs it did return: nothing is
        // proven about what the error cut short, so its tables stay `available` (D9).
        if (result.error !== undefined) {
          throw new SentinelApiError("query_error", 200, diagnostic(result.error));
        }
        return result;
      },
    );
    const failure = settled.find((result) => result.status === "rejected");
    if (failure !== undefined && settled.every((result) => result.status === "rejected")) {
      throw failure.reason;
    }
    return new Set(
      settled.flatMap((result) =>
        result.status === "fulfilled"
          ? result.value.tables.flatMap((table) =>
              namedRows(table).flatMap((row) =>
                typeof row["Table"] === "string" && row["Count"] === 0 ? [row["Table"]] : [],
              ),
            )
          : [],
      ),
    );
  }

  /** One POST to the query endpoint, parsed; the caller decides what a reported error means. */
  async #postQuery(query: string, timespan?: string): Promise<AzureQueryResult> {
    const body = timespan === undefined ? { query } : { query, timespan };
    const payload = await this.#authenticatedRequest(
      "POST",
      `${azureWorkspaceUrl(this.#workspaceId)}/query`,
      body,
      "query",
    );
    const parsed = AzureQueryResponse.safeParse(payload);
    if (!parsed.success) {
      throw new SentinelApiError(
        "unreachable",
        200,
        "Azure Monitor returned an invalid query response.",
      );
    }
    return parsed.data;
  }

  #workspace(metadata: Metadata): Metadata["workspaces"][number] {
    const workspace = metadata.workspaces.find(
      (candidate) => candidate.id.toLowerCase() === this.#workspaceId.toLowerCase(),
    );
    if (workspace === undefined) {
      throw new SentinelApiError(
        "authorization_error",
        403,
        `Azure Monitor metadata did not include workspace ${this.#workspaceId}.`,
      );
    }
    return workspace;
  }

  async #getMetadata(): Promise<Metadata> {
    return this.#metadata.get("", async () => {
      const payload = await this.#authenticatedRequest(
        "GET",
        `${azureWorkspaceUrl(this.#workspaceId)}/metadata`,
        undefined,
        "metadata",
      );
      const parsed = MetadataResponse.safeParse(payload);
      if (!parsed.success) {
        throw new SentinelApiError(
          "unreachable",
          200,
          "Azure Monitor returned invalid workspace metadata.",
        );
      }
      return parsed.data;
    });
  }

  async #accessToken(): Promise<string> {
    if (this.#token !== undefined && Date.now() < this.#token.expiresAt - TOKEN_EXPIRY_SKEW_MS) {
      return this.#token.value;
    }
    if (this.#tokenRequest !== undefined) return this.#tokenRequest;

    const request = this.#acquireToken();
    this.#tokenRequest = request;
    try {
      return await request;
    } finally {
      if (this.#tokenRequest === request) this.#tokenRequest = undefined;
    }
  }

  async #acquireToken(): Promise<string> {
    let token;
    try {
      token = await this.#credential.getToken(LOGS_SCOPE, {
        abortSignal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new SentinelApiError(
        "authentication_error",
        0,
        "Azure Identity could not acquire a Log Analytics token. Check the configured service principal or sign in with Azure CLI or Azure PowerShell.",
      );
    }
    if (
      token === null ||
      token.token.trim() === "" ||
      !Number.isFinite(token.expiresOnTimestamp) ||
      token.expiresOnTimestamp <= Date.now()
    ) {
      throw new SentinelApiError(
        "authentication_error",
        0,
        "Azure Identity returned an invalid Log Analytics token.",
      );
    }

    this.#token = {
      value: token.token,
      expiresAt: token.expiresOnTimestamp,
    };
    return token.token;
  }

  async #authenticatedRequest(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    purpose: "metadata" | "query",
  ): Promise<unknown> {
    const token = await this.#accessToken();
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    };
    const init: RequestInit = { headers };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return this.#request(method, url, init, purpose, token);
  }

  async #request(
    method: "GET" | "POST",
    url: string,
    init: RequestInit,
    purpose: "metadata" | "query",
    token?: string,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        method,
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new SentinelApiError(
        "unreachable",
        0,
        this.#sanitize(`${method} ${url} failed: ${reason}`, token),
      );
    }

    const body = response.ok ? await response.text() : await boundedErrorText(response);
    let payload: unknown;
    try {
      payload = body === "" ? undefined : JSON.parse(body);
    } catch {
      payload = undefined;
    }

    if (!response.ok) {
      const oneApi = ErrorResponse.safeParse(payload);
      const message = oneApi.success
        ? diagnostic(oneApi.data.error)
        : `${method} ${url} returned ${response.status} ${response.statusText}`.trim();
      throw new SentinelApiError(
        this.#errorCode(response.status, purpose),
        response.status,
        this.#sanitize(message, token),
      );
    }

    return payload;
  }

  #errorCode(status: number, purpose: "metadata" | "query"): SentinelApiErrorCode {
    if (status === 401) return "authentication_error";
    if (status === 403) return "authorization_error";
    if (status === 429) return "rate_limited";
    if (status >= 500) return "upstream_unavailable";
    if (purpose === "query") return "query_error";
    return "bad_request";
  }

  #sanitize(message: string, token?: string): string {
    return [token]
      .filter((value): value is string => value !== undefined && value !== "")
      .reduce((safe, value) => safe.replaceAll(value, "[redacted]"), message);
  }
}
