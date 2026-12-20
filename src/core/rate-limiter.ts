import { RateLimitError, normalizeRetryAfterSeconds } from "./errors.js";

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
}

export type HostRateLimit = RateLimitConfig;

export interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export type TokenBucketDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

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

export function normalizePositiveInt(value: number | undefined, fallback: number): number {
  if (value !== undefined && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  return fallback;
}

export function normalizePositiveNumber(value: number | undefined, fallback: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return value;
  }
  return fallback;
}

export function normalizeRateLimitConfig(
  limit: Partial<RateLimitConfig> | undefined,
  fallback: RateLimitConfig,
): RateLimitConfig {
  return {
    maxRequests: normalizePositiveInt(limit?.maxRequests, fallback.maxRequests),
    windowMs: normalizePositiveNumber(limit?.windowMs, fallback.windowMs),
  };
}

export function computeRefilledTokens(
  bucket: Readonly<TokenBucketState>,
  limit: Readonly<RateLimitConfig>,
  currentNow: number,
): number {
  const elapsedMs = Math.max(0, currentNow - bucket.lastRefillMs);
  const gainedTokens = (elapsedMs * limit.maxRequests) / limit.windowMs;
  return Math.min(limit.maxRequests, bucket.tokens + gainedTokens);
}

export function tryConsumeToken(
  bucket: TokenBucketState,
  limit: Readonly<RateLimitConfig>,
  currentNow: number,
): TokenBucketDecision {
  if (currentNow > bucket.lastRefillMs) {
    bucket.tokens = computeRefilledTokens(bucket, limit, currentNow);
    bucket.lastRefillMs = currentNow;
  }

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true };
  }

  const missingTokens = 1 - bucket.tokens;
  const waitSeconds = (missingTokens * limit.windowMs) / limit.maxRequests / 1000;
  return {
    allowed: false,
    retryAfterSeconds: normalizeRetryAfterSeconds(waitSeconds),
  };
}

export class HostRateLimiter {
  private readonly hostLimits = new Map<string, HostRateLimit>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly defaultLimit: HostRateLimit;
  private readonly now: () => number;

  constructor(options: HostRateLimiterOptions = {}) {
    this.defaultLimit = normalizeRateLimitConfig(options.defaultLimit, DEFAULT_HOST_RATE_LIMIT);
    this.now = options.now ?? Date.now;

    for (const [host, limit] of Object.entries(DEFAULT_HOST_RATE_LIMITS)) {
      this.hostLimits.set(
        host.trim().toLowerCase(),
        normalizeRateLimitConfig(limit, DEFAULT_HOST_RATE_LIMIT),
      );
    }
    if (options.hostLimits) {
      for (const [host, limit] of Object.entries(options.hostLimits)) {
        this.hostLimits.set(
          host.trim().toLowerCase(),
          normalizeRateLimitConfig(limit, DEFAULT_HOST_RATE_LIMIT),
        );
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

    const decision = tryConsumeToken(bucket, limit, currentNow);
    if (!decision.allowed) {
      throw new RateLimitError(normalizedHost, decision.retryAfterSeconds);
    }
  }
}
