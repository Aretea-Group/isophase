/**
 * Connector-side caching for schema and coverage (PRD-13 §4.1 D12, D13).
 *
 * One cache per underlying call, each with its own lifetime, so a fact is always derived from the
 * same cached response as the facts it pairs with. Concurrent callers share one in-flight request,
 * and a failure is never cached. With a backoff set, a failed key is not re-issued until the backoff
 * ends: the last error is thrown instead, so a 429 is never answered with an immediate retry.
 *
 * Reads `Date.now()` rather than a monotonic clock so tests can move it with `setSystemTime`.
 */

/** Inventory — the table list, columns and what is inaccessible (D12). */
export const INVENTORY_TTL_MS = 6 * 60 * 60_000;
/** The empty check (D12). */
export const EMPTY_CHECK_TTL_MS = 60 * 60_000;
/** How long a failed coverage call is not re-issued (D13). */
export const COVERAGE_FAILURE_BACKOFF_MS = 5 * 60_000;

export class TtlCache<T> {
  readonly #ttlMs: number;
  readonly #backoffMs: number;
  readonly #entries = new Map<string, { value: T; expiresAt: number }>();
  readonly #inFlight = new Map<string, Promise<T>>();
  readonly #failures = new Map<string, { error: unknown; until: number }>();

  constructor(options: { ttlMs: number; failureBackoffMs?: number }) {
    this.#ttlMs = options.ttlMs;
    this.#backoffMs = options.failureBackoffMs ?? 0;
  }

  /** Whether `get(key)` would answer from a fresh entry right now, without a call. */
  has(key: string): boolean {
    const hit = this.#entries.get(key);
    return hit !== undefined && Date.now() < hit.expiresAt;
  }

  get(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.#entries.get(key);
    if (hit !== undefined && now < hit.expiresAt) return Promise.resolve(hit.value);
    const failed = this.#failures.get(key);
    if (failed !== undefined && now < failed.until) return Promise.reject(failed.error);
    const pending = this.#inFlight.get(key);
    if (pending !== undefined) return pending;

    const request = (async () => {
      try {
        const value = await load();
        this.#entries.set(key, { value, expiresAt: Date.now() + this.#ttlMs });
        this.#failures.delete(key);
        return value;
      } catch (error) {
        this.#entries.delete(key);
        if (this.#backoffMs > 0) {
          this.#failures.set(key, { error, until: Date.now() + this.#backoffMs });
        }
        throw error;
      } finally {
        this.#inFlight.delete(key);
      }
    })();
    this.#inFlight.set(key, request);
    return request;
  }
}
