import type { z } from "zod";
import { isSensitiveQueryParam } from "./redact.js";

export const DEFAULT_CACHE_MAX_ENTRIES = 500;
export const DEFAULT_CACHE_TTL_SECONDS = 300;

export interface CachedJsonEnvelope {
  raw: unknown;
  retrievedAt: string;
}

export interface CachePlan {
  memoryKey: string;
  ttlSeconds: number;
}

export interface ResolveCachePlanInput {
  method: "GET" | "POST";
  parsedUrl: URL;
  body?: string;
  customCacheKey?: string;
  ttlSeconds?: number;
}

export interface ReadCachedJsonOptions<T> {
  plan: CachePlan;
  memoryCache: TtlLruCache<CachedJsonEnvelope>;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
}

export interface WriteCachedJsonOptions {
  plan: CachePlan;
  memoryCache: TtlLruCache<CachedJsonEnvelope>;
  envelope: CachedJsonEnvelope;
}

function stripSensitiveQueryParams(parsedUrl: URL): string {
  const clean = new URL(parsedUrl.toString());
  const keysToDelete: string[] = [];
  for (const key of clean.searchParams.keys()) {
    if (isSensitiveQueryParam(key)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    clean.searchParams.delete(key);
  }
  return clean.toString();
}

function resolveEffectiveTtlSeconds(
  method: "GET" | "POST",
  ttlSeconds: number | undefined,
  cacheKey: string | undefined,
): number {
  if (ttlSeconds !== undefined) {
    return Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 0;
  }
  if (method === "GET") {
    return DEFAULT_CACHE_TTL_SECONDS;
  }
  return cacheKey !== undefined && cacheKey.length > 0 ? DEFAULT_CACHE_TTL_SECONDS : 0;
}

function buildMemoryCacheKey(
  method: "GET" | "POST",
  parsedUrl: URL,
  body: string | undefined,
  customCacheKey: string | undefined,
): string {
  const safeUrl = stripSensitiveQueryParams(parsedUrl);
  if (customCacheKey !== undefined && customCacheKey.length > 0) {
    return `${method}:${safeUrl}:custom:${customCacheKey}`;
  }
  if (method === "POST") {
    return `POST:${safeUrl}:${body ?? ""}`;
  }
  return `GET:${safeUrl}`;
}

export function resolveCachePlan(input: ResolveCachePlanInput): CachePlan | undefined {
  const ttlSeconds = resolveEffectiveTtlSeconds(
    input.method,
    input.ttlSeconds,
    input.customCacheKey,
  );
  if (ttlSeconds <= 0) {
    return undefined;
  }

  return {
    memoryKey: buildMemoryCacheKey(input.method, input.parsedUrl, input.body, input.customCacheKey),
    ttlSeconds,
  };
}

export function readCachedJson<T>(
  options: ReadCachedJsonOptions<T>,
): { data: T; retrievedAt: string } | undefined {
  const memoryHit = options.memoryCache.get(options.plan.memoryKey);
  if (memoryHit === undefined) {
    return undefined;
  }
  const parsed = options.schema.safeParse(memoryHit.raw);
  if (!parsed.success) {
    return undefined;
  }
  return {
    data: parsed.data,
    retrievedAt: memoryHit.retrievedAt,
  };
}

export function writeCachedJson(options: WriteCachedJsonOptions): void {
  options.memoryCache.set(options.plan.memoryKey, options.envelope, options.plan.ttlSeconds);
}

export interface CacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
}

export interface TtlLruCacheOptions {
  maxEntries?: number;
  now?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlLruCache<T = unknown> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  private hits = 0;
  private misses = 0;

  constructor(options: TtlLruCacheOptions = {}) {
    const requestedMax = options.maxEntries;
    this.maxEntries =
      requestedMax !== undefined && Number.isFinite(requestedMax) && requestedMax >= 1
        ? Math.floor(requestedMax)
        : DEFAULT_CACHE_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }

    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      this.misses += 1;
      return undefined;
    }

    // Refresh LRU recency by moving entry to the end of Map iteration order
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: string, value: T, ttlSeconds: number): void {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      return;
    }

    this.entries.delete(key);

    if (this.entries.size >= this.maxEntries) {
      this.pruneExpired();
    }

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }

    this.entries.set(key, {
      value,
      expiresAt: this.now() + ttlSeconds * 1000,
    });
  }

  clear(): void {
    this.entries.clear();
  }

  getStats(): CacheStats {
    this.pruneExpired();
    return {
      size: this.entries.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
    };
  }

  private pruneExpired(): void {
    const currentTime = this.now();
    for (const [key, entry] of this.entries) {
      if (currentTime >= entry.expiresAt) {
        this.entries.delete(key);
      }
    }
  }
}
