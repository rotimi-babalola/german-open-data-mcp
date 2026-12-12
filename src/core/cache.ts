import type { z } from "zod";
import { collectErrorMessages } from "./errors.js";
import type { Logger } from "./logger.js";
import { isSensitiveQueryParam, redactSecrets } from "./redact.js";

export const DEFAULT_CACHE_MAX_ENTRIES = 500;
export const DEFAULT_CACHE_TTL_SECONDS = 300;

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface CachedJsonEnvelope {
  raw: unknown;
  retrievedAt: string;
}

export interface CachePlan {
  memoryKey: string;
  ttlSeconds: number;
  edge?: {
    cache: EdgeCache;
    request: Request;
  };
}

export interface ResolveCachePlanInput {
  method: "GET" | "POST";
  parsedUrl: URL;
  body?: string;
  customCacheKey?: string;
  ttlSeconds?: number;
  isKeyed: boolean;
  credentialMaterial: readonly string[];
  edgeCache?: EdgeCache;
}

export interface ReadCachedJsonOptions<T> {
  plan: CachePlan;
  memoryCache: TtlLruCache<CachedJsonEnvelope>;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  now: () => number;
  redactedUrl: string;
  requestSecrets: readonly string[];
  logger: Logger;
}

export interface WriteCachedJsonOptions {
  plan: CachePlan;
  memoryCache: TtlLruCache<CachedJsonEnvelope>;
  envelope: CachedJsonEnvelope;
  redactedUrl: string;
  requestSecrets: readonly string[];
  logger: Logger;
}

export function resolveDefaultEdgeCache(): EdgeCache | undefined {
  const candidate = (globalThis as { caches?: { default?: unknown } }).caches?.default;
  if (
    candidate !== null &&
    typeof candidate === "object" &&
    typeof (candidate as { match?: unknown }).match === "function" &&
    typeof (candidate as { put?: unknown }).put === "function"
  ) {
    return candidate as EdgeCache;
  }
  return undefined;
}

export async function fingerprintApiKey(secret: string): Promise<string> {
  const bytes = new TextEncoder().encode(secret);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isCachedJsonEnvelope(value: unknown): value is CachedJsonEnvelope {
  return (
    value !== null &&
    typeof value === "object" &&
    "raw" in value &&
    "retrievedAt" in value &&
    typeof (value as { retrievedAt?: unknown }).retrievedAt === "string"
  );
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
  keyFingerprint: string | undefined,
): string {
  const scopeSuffix = keyFingerprint !== undefined ? `:key:${keyFingerprint}` : "";
  const safeUrl = stripSensitiveQueryParams(parsedUrl);
  if (customCacheKey !== undefined && customCacheKey.length > 0) {
    return `${method}:${safeUrl}:custom:${customCacheKey}${scopeSuffix}`;
  }
  if (method === "POST") {
    return `POST:${safeUrl}:${body ?? ""}${scopeSuffix}`;
  }
  return `GET:${safeUrl}${scopeSuffix}`;
}

function buildEdgeCacheRequest(parsedUrl: URL, customCacheKey: string | undefined): Request {
  if (customCacheKey !== undefined && customCacheKey.length > 0) {
    const edgeUrl = new URL(parsedUrl.toString());
    edgeUrl.searchParams.set("__de_mcp_cache_key", customCacheKey);
    return new Request(edgeUrl.toString(), { method: "GET" });
  }
  return new Request(parsedUrl.toString(), { method: "GET" });
}

export async function resolveCachePlan(
  input: ResolveCachePlanInput,
): Promise<CachePlan | undefined> {
  const ttlSeconds = resolveEffectiveTtlSeconds(
    input.method,
    input.ttlSeconds,
    input.customCacheKey,
  );
  if (ttlSeconds <= 0) {
    return undefined;
  }

  // Never pool keyed requests in memory when no credential material is present to fingerprint
  if (input.isKeyed && input.credentialMaterial.length === 0) {
    return undefined;
  }

  const keyFingerprint =
    input.credentialMaterial.length > 0
      ? await fingerprintApiKey(input.credentialMaterial.join("\n"))
      : undefined;

  const memoryKey = buildMemoryCacheKey(
    input.method,
    input.parsedUrl,
    input.body,
    input.customCacheKey,
    keyFingerprint,
  );

  const edge =
    !input.isKeyed &&
    input.method === "GET" &&
    input.edgeCache !== undefined &&
    Math.floor(ttlSeconds) >= 1
      ? {
          cache: input.edgeCache,
          request: buildEdgeCacheRequest(input.parsedUrl, input.customCacheKey),
        }
      : undefined;

  return {
    memoryKey,
    ttlSeconds,
    ...(edge !== undefined ? { edge } : {}),
  };
}

export async function readCachedJson<T>(
  options: ReadCachedJsonOptions<T>,
): Promise<{ data: T; retrievedAt: string } | undefined> {
  const { plan, memoryCache, schema, now, redactedUrl, requestSecrets, logger } = options;

  const memoryHit = memoryCache.get(plan.memoryKey);
  if (memoryHit !== undefined) {
    const parsed = schema.safeParse(memoryHit.raw);
    if (parsed.success) {
      return {
        data: parsed.data,
        retrievedAt: memoryHit.retrievedAt,
      };
    }
  }

  if (plan.edge === undefined) {
    return undefined;
  }

  try {
    const edgeMatch = await plan.edge.cache.match(plan.edge.request);
    if (edgeMatch === undefined) {
      return undefined;
    }

    const parsedEdge = JSON.parse(await edgeMatch.text()) as unknown;
    if (!isCachedJsonEnvelope(parsedEdge)) {
      return undefined;
    }

    const retrievedMs = Date.parse(parsedEdge.retrievedAt);
    if (!Number.isFinite(retrievedMs)) {
      return undefined;
    }

    const remainingTtlSeconds = Math.min(
      plan.ttlSeconds,
      plan.ttlSeconds - (now() - retrievedMs) / 1000,
    );
    if (remainingTtlSeconds <= 0) {
      return undefined;
    }

    const data = schema.parse(parsedEdge.raw);
    memoryCache.set(
      plan.memoryKey,
      { raw: parsedEdge.raw, retrievedAt: parsedEdge.retrievedAt },
      remainingTtlSeconds,
    );
    return {
      data,
      retrievedAt: parsedEdge.retrievedAt,
    };
  } catch (error: unknown) {
    logger.warn("Edge cache read failed; falling back to live fetch", {
      url: redactedUrl,
      error: redactSecrets(collectErrorMessages(error), requestSecrets),
    });
    return undefined;
  }
}

export async function writeCachedJson(options: WriteCachedJsonOptions): Promise<void> {
  const { plan, memoryCache, envelope, redactedUrl, requestSecrets, logger } = options;

  memoryCache.set(plan.memoryKey, envelope, plan.ttlSeconds);

  if (plan.edge === undefined) {
    return;
  }

  const edgeResponse = new Response(JSON.stringify(envelope), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${Math.floor(plan.ttlSeconds)}`,
    },
  });

  try {
    await plan.edge.cache.put(plan.edge.request, edgeResponse);
  } catch (error: unknown) {
    logger.warn("Edge cache write failed; continuing with in-memory cache", {
      url: redactedUrl,
      error: redactSecrets(collectErrorMessages(error), requestSecrets),
    });
  }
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
