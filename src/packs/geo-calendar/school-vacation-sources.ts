import { classifyToolError } from "../../core/format.js";
import type { FetchResult, HttpClient } from "../../core/http.js";
import type { Logger } from "../../core/logger.js";
import type { BundeslandCode } from "./bundesland.js";

/** One school-vacation period, already mapped from the upstream's own field names. */
export interface SchoolVacationPeriod {
  name: string;
  startDate: string;
  endDate: string;
}

/** Inclusive date window sent to every source, so both upstreams answer the same question. */
export interface VacationWindow {
  from: string;
  to: string;
}

export interface SchoolVacationSource {
  readonly id: string;
  fetch(
    http: HttpClient,
    state: BundeslandCode,
    window: VacationWindow,
  ): Promise<FetchResult<SchoolVacationPeriod[]>>;
}

export interface SourcedVacations {
  result: FetchResult<SchoolVacationPeriod[]>;
  source: string;
  fallback?: { primarySource: string; reason: string };
}

export interface FallbackRequest {
  http: HttpClient;
  logger: Logger;
  cooldown: SourceCooldown;
  state: BundeslandCode;
  window: VacationWindow;
}

export const SOURCE_COOLDOWN_MS = 10 * 60_000;

/**
 * Remembers that a source failed recently, so the next calls skip it for a while instead of
 * paying for a request that is likely to fail again. On Workers this lives per isolate (like the
 * in-memory LRU cache): it is a best-effort hint, never needed for correctness.
 */
export class SourceCooldown {
  private readonly entries = new Map<string, { until: number; reason: string }>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? SOURCE_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  /** The failure reason if the source is still cooling down, otherwise `undefined`. */
  reasonFor(id: string): string | undefined {
    const entry = this.entries.get(id);
    if (entry === undefined) return undefined;
    if (entry.until <= this.now()) {
      this.entries.delete(id);
      return undefined;
    }
    return entry.reason;
  }

  markFailed(id: string, reason: string): void {
    this.entries.set(id, { until: this.now() + this.ttlMs, reason });
  }

  clear(id: string): void {
    this.entries.delete(id);
  }
}

/** Client and auth errors mean the request itself is wrong, so another source won't help. */
function isRequestError(error: unknown): boolean {
  const { code } = classifyToolError(error);
  return code === "UPSTREAM_CLIENT_ERROR" || code === "UPSTREAM_AUTH_ERROR";
}

export function describeFailure(error: unknown): string {
  const { code, status } = classifyToolError(error);
  if (status !== undefined) return `HTTP ${status}`;
  // Inside an upstream fetch, the only errors core/http.ts leaves untyped are transport failures.
  return code === "TOOL_EXECUTION_ERROR" ? "NETWORK_ERROR" : code;
}

/**
 * Try `primary`, then `backup` if the primary is unavailable. If both fail, the primary's error is
 * thrown because it is the tool's documented source. While the primary is cooling down after a
 * recent failure, go straight to the backup and only retry the primary if the backup fails too.
 */
export async function fetchWithFallback(
  primary: SchoolVacationSource,
  backup: SchoolVacationSource,
  request: FallbackRequest,
): Promise<SourcedVacations> {
  const { http, logger, cooldown, state, window } = request;

  const tryPrimary = async (): Promise<SourcedVacations> => {
    try {
      const result = await primary.fetch(http, state, window);
      cooldown.clear(primary.id);
      return { result, source: primary.id };
    } catch (error: unknown) {
      if (!isRequestError(error)) cooldown.markFailed(primary.id, describeFailure(error));
      throw error;
    }
  };

  const tryBackup = async (reason: string): Promise<SourcedVacations> => {
    logger.warn(`${primary.id} unavailable; using ${backup.id}`, { state, reason });
    try {
      const result = await backup.fetch(http, state, window);
      return { result, source: backup.id, fallback: { primarySource: primary.id, reason } };
    } catch (error: unknown) {
      logger.warn(`${backup.id} fallback also failed`, { state, reason: describeFailure(error) });
      throw error;
    }
  };

  const recentFailure = cooldown.reasonFor(primary.id);
  if (recentFailure !== undefined) {
    return tryBackup(recentFailure).catch(() => tryPrimary());
  }

  try {
    return await tryPrimary();
  } catch (primaryError: unknown) {
    if (isRequestError(primaryError)) throw primaryError;
    return tryBackup(describeFailure(primaryError)).catch(() => {
      throw primaryError;
    });
  }
}
