import {
  computeRefilledTokens,
  normalizePositiveInt,
  normalizeRateLimitConfig,
  tryConsumeToken,
  type RateLimitConfig,
  type TokenBucketDecision,
  type TokenBucketState,
} from "./core/rate-limiter.js";

export const DEFAULT_MAX_WORKER_BODY_BYTES = 65_536;
export const ANONYMOUS_CLIENT_IP = "unknown";
export const DEFAULT_IP_RATE_LIMIT = {
  maxRequests: 60,
  windowMs: 60_000,
} as const;
export const DEFAULT_MAX_IP_BUCKETS = 10_000;

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export interface IpRateLimiterOptions {
  maxRequests?: number;
  windowMs?: number;
  maxBuckets?: number;
  now?: () => number;
}

export type IpRateLimitDecision = TokenBucketDecision;

interface CancelableStream {
  cancel(): Promise<unknown>;
}

export function resolveClientIp(headers: Headers): string {
  const raw = headers.get("cf-connecting-ip");
  if (raw === null) {
    return ANONYMOUS_CLIENT_IP;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized.length > 0 ? normalized : ANONYMOUS_CLIENT_IP;
}

export async function cancelStreamQuietly(
  stream: CancelableStream | null | undefined,
): Promise<void> {
  if (stream == null) {
    return;
  }
  try {
    await stream.cancel();
  } catch {
    // Ignore errors when cancelling an already closed, disturbed, or errored stream.
  }
}

export class IpRateLimiter {
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly limit: RateLimitConfig;
  private readonly maxBuckets: number;
  private readonly minPruneIntervalMs: number;
  private readonly now: () => number;
  private lastPruneMs = Number.NEGATIVE_INFINITY;

  constructor(options: IpRateLimiterOptions = {}) {
    this.limit = normalizeRateLimitConfig(options, DEFAULT_IP_RATE_LIMIT);
    this.maxBuckets = normalizePositiveInt(options.maxBuckets, DEFAULT_MAX_IP_BUCKETS);
    this.minPruneIntervalMs = Math.max(1, this.limit.windowMs / this.limit.maxRequests);
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.buckets.size;
  }

  consume(rawIp: string): IpRateLimitDecision {
    const key = rawIp.trim().toLowerCase() || ANONYMOUS_CLIENT_IP;
    const currentNow = this.now();

    let bucket = this.buckets.get(key);
    if (bucket !== undefined) {
      // Refresh recency order so active/hammering IPs are not evicted before idle entries.
      this.buckets.delete(key);
      this.buckets.set(key, bucket);
    } else {
      if (this.buckets.size >= this.maxBuckets) {
        this.evictToCapacity(currentNow);
      }
      bucket = { tokens: this.limit.maxRequests, lastRefillMs: currentNow };
      this.buckets.set(key, bucket);
    }

    return tryConsumeToken(bucket, this.limit, currentNow);
  }

  private evictToCapacity(currentNow: number): void {
    // Throttle full stale sweeps to one per token-refill interval to keep burst floods O(1) amortized.
    if (currentNow - this.lastPruneMs >= this.minPruneIntervalMs) {
      this.lastPruneMs = currentNow;
      for (const [key, bucket] of this.buckets.entries()) {
        if (computeRefilledTokens(bucket, this.limit, currentNow) >= this.limit.maxRequests) {
          this.buckets.delete(key);
        }
      }
    }
    while (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}

export type ReadJsonBodyResult =
  { kind: "ok"; value: unknown } | { kind: "too_large" } | { kind: "invalid_json" };

export function normalizeMaxBodyBytes(value: number | undefined): number {
  return normalizePositiveInt(value, DEFAULT_MAX_WORKER_BODY_BYTES);
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const [onlyChunk] = chunks;
  if (chunks.length === 1 && onlyChunk !== undefined) {
    return onlyChunk;
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function readBoundedJsonBody(
  request: Request,
  maxBodyBytes: number = DEFAULT_MAX_WORKER_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  const limit = normalizeMaxBodyBytes(maxBodyBytes);

  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null && /^\d+$/.test(rawContentLength.trim())) {
    if (Number(rawContentLength.trim()) > limit) {
      await cancelStreamQuietly(request.body);
      return { kind: "too_large" };
    }
  }

  if (request.body === null) {
    return { kind: "invalid_json" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined || value.byteLength === 0) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > limit) {
        chunks.length = 0;
        await cancelStreamQuietly(reader);
        return { kind: "too_large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) {
    return { kind: "invalid_json" };
  }

  let text: string;
  try {
    text = utf8FatalDecoder.decode(concatChunks(chunks, totalBytes));
  } catch {
    return { kind: "invalid_json" };
  }

  try {
    return { kind: "ok", value: JSON.parse(text) as unknown };
  } catch {
    return { kind: "invalid_json" };
  }
}
