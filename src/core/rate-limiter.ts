import { RateLimitError, normalizeRetryAfterSeconds } from "./errors.js";

export interface HostRateLimit {
  maxRequests: number;
  windowMs: number;
}

export const DEFAULT_HOST_RATE_LIMIT: HostRateLimit = {
  maxRequests: 60,
  windowMs: 60_000,
};

export const DEFAULT_HOST_RATE_LIMITS: Readonly<Record<string, HostRateLimit>> = {
  "www.tagesschau.de": { maxRequests: 50, windowMs: 60 * 60_000 },
  "www.abgeordnetenwatch.de": { maxRequests: 25, windowMs: 60_000 },
};

export interface HostRateLimiterOptions {
  hostLimits?: Readonly<Record<string, HostRateLimit>>;
  defaultLimit?: HostRateLimit;
  now?: () => number;
}

interface TokenBucket {
  tokens: number;
  lastRefillMs: number;
}

function normalizeLimit(limit: HostRateLimit): HostRateLimit {
  const maxRequests =
    Number.isFinite(limit.maxRequests) && limit.maxRequests >= 1
      ? Math.floor(limit.maxRequests)
      : DEFAULT_HOST_RATE_LIMIT.maxRequests;
  const windowMs =
    Number.isFinite(limit.windowMs) && limit.windowMs > 0
      ? limit.windowMs
      : DEFAULT_HOST_RATE_LIMIT.windowMs;
  return { maxRequests, windowMs };
}

export class HostRateLimiter {
  private readonly hostLimits = new Map<string, HostRateLimit>();
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly defaultLimit: HostRateLimit;
  private readonly now: () => number;

  constructor(options: HostRateLimiterOptions = {}) {
    this.defaultLimit = normalizeLimit(options.defaultLimit ?? DEFAULT_HOST_RATE_LIMIT);
    this.now = options.now ?? Date.now;

    for (const [host, limit] of Object.entries(DEFAULT_HOST_RATE_LIMITS)) {
      this.hostLimits.set(host.trim().toLowerCase(), normalizeLimit(limit));
    }
    if (options.hostLimits) {
      for (const [host, limit] of Object.entries(options.hostLimits)) {
        this.hostLimits.set(host.trim().toLowerCase(), normalizeLimit(limit));
      }
    }
  }

  consume(host: string): void {
    const normalizedHost = host.trim().toLowerCase();
    const limit = this.hostLimits.get(normalizedHost) ?? this.defaultLimit;
    const currentNow = this.now();

    let bucket = this.buckets.get(normalizedHost);
    if (!bucket) {
      bucket = { tokens: limit.maxRequests, lastRefillMs: currentNow };
      this.buckets.set(normalizedHost, bucket);
    }

    const elapsedMs = Math.max(0, currentNow - bucket.lastRefillMs);
    const refillRatePerMs = limit.maxRequests / limit.windowMs;
    if (elapsedMs > 0) {
      bucket.tokens = Math.min(limit.maxRequests, bucket.tokens + elapsedMs * refillRatePerMs);
      bucket.lastRefillMs = currentNow;
    }

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return;
    }

    const missingTokens = 1 - bucket.tokens;
    const waitSeconds = missingTokens / refillRatePerMs / 1000;
    throw new RateLimitError(normalizedHost, normalizeRetryAfterSeconds(waitSeconds));
  }
}
