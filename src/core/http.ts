import { ZodError, z } from "zod";
import {
  TtlLruCache,
  readCachedJson,
  resolveCachePlan,
  resolveDefaultEdgeCache,
  writeCachedJson,
  type CacheStats,
  type CachedJsonEnvelope,
  type EdgeCache,
} from "./cache.js";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "./config.js";
import {
  RateLimitError,
  UpstreamHttpError,
  collectErrorMessages,
  getTimeoutErrorName,
  normalizeRetryAfterSeconds,
} from "./errors.js";
import { createStderrLogger, type Logger } from "./logger.js";
import { HostRateLimiter } from "./rate-limiter.js";
import {
  isSensitiveHeader,
  isSensitiveQueryParam,
  redactSecrets,
  scrubZodError,
} from "./redact.js";

export const DEFAULT_VERSION = "0.1.0";
export const PROJECT_REPO_URL = "https://github.com/rotimi-babalola/german-open-data-mcp";

export function buildUserAgent(version: string = DEFAULT_VERSION): string {
  return `german-open-data-mcp/${version} (+${PROJECT_REPO_URL})`;
}

export interface FetchTextOptions {
  ttlSeconds?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: unknown;
  cacheKey?: string;
  apiKey?: string;
  keyed?: boolean;
}

export interface FetchJsonOptions<T> extends FetchTextOptions {
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
}

export interface FetchJsonResult<T> {
  data: T;
  cached: boolean;
  retrievedAt: string;
}

export type FetchTextResult = FetchJsonResult<string>;

export interface HttpClient {
  fetchJson<T>(url: string, options: FetchJsonOptions<T>): Promise<FetchJsonResult<T>>;
  fetchText(url: string, options?: FetchTextOptions): Promise<FetchTextResult>;
}

export interface CreateHttpClientOptions {
  requestTimeoutMs?: number;
  version?: string;
  userAgent?: string;
  cache?: TtlLruCache<CachedJsonEnvelope>;
  rateLimiter?: HostRateLimiter;
  edgeCache?: EdgeCache | null;
  logger?: Logger;
  secrets?: readonly string[];
  now?: () => number;
}

export interface PoliteHttpClient extends HttpClient {
  getCacheStats(): CacheStats;
}

interface RequestCredentials {
  material: string[];
  secrets: string[];
}

interface PreparedRequest {
  parsedUrl: URL;
  redactedUrl: string;
  method: "GET" | "POST";
  headers: Headers;
  body?: string;
  timeoutMs: number;
  isKeyed: boolean;
  credentials: RequestCredentials;
}

function resolvePositiveFinite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function compareEntryPairs([aKey, aVal]: [string, string], [bKey, bVal]: [string, string]): number {
  return aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey);
}

function extractRequestCredentials(
  parsedUrl: URL,
  headers: Readonly<Record<string, string>> | undefined,
  explicitApiKey: string | undefined,
  baseSecrets: readonly string[],
): RequestCredentials {
  const material: string[] = [];
  const secrets = new Set<string>();

  for (const secret of baseSecrets) {
    if (secret.length > 0) {
      secrets.add(secret);
    }
  }

  const trimmedExplicit = explicitApiKey?.trim();
  if (trimmedExplicit && trimmedExplicit.length > 0) {
    material.push(`apiKey:${trimmedExplicit}`);
    secrets.add(trimmedExplicit);
  }

  const queryEntries: Array<[string, string]> = [];
  for (const [key, value] of parsedUrl.searchParams.entries()) {
    const trimmed = value.trim();
    if (isSensitiveQueryParam(key) && trimmed.length > 0) {
      queryEntries.push([key.toLowerCase(), trimmed]);
      secrets.add(value);
      secrets.add(trimmed);
    }
  }
  queryEntries.sort(compareEntryPairs);
  for (const [key, value] of queryEntries) {
    material.push(`query:${key}=${value}`);
  }

  if (headers) {
    const headerEntries: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(headers)) {
      const trimmed = value.trim();
      if (!isSensitiveHeader(name) || trimmed.length === 0) {
        continue;
      }
      headerEntries.push([name.toLowerCase(), trimmed]);
      secrets.add(trimmed);
      const spaceIdx = trimmed.indexOf(" ");
      if (spaceIdx !== -1) {
        const token = trimmed.slice(spaceIdx + 1).trim();
        if (token.length > 0) {
          secrets.add(token);
        }
      }
    }
    headerEntries.sort(compareEntryPairs);
    for (const [name, value] of headerEntries) {
      material.push(`header:${name}=${value}`);
    }
  }

  return { material, secrets: [...secrets] };
}

const TEXT_RESPONSE_SCHEMA = z.string();
const DEFAULT_TEXT_ACCEPT = "text/plain, application/xml, text/xml;q=0.9, */*;q=0.8";

function prepareRequest(
  url: string,
  callOptions: FetchTextOptions,
  defaults: {
    userAgent: string;
    defaultAccept: string;
    defaultTimeoutMs: number;
    baseSecrets: readonly string[];
  },
): PreparedRequest {
  const parsedUrl = new URL(url);
  const credentials = extractRequestCredentials(
    parsedUrl,
    callOptions.headers,
    callOptions.apiKey,
    defaults.baseSecrets,
  );
  const redactedUrl = redactSecrets(parsedUrl.toString(), credentials.secrets);
  const method = callOptions.method ?? "GET";
  const isKeyed =
    Boolean(callOptions.keyed) ||
    callOptions.apiKey !== undefined ||
    credentials.material.length > 0;
  const timeoutMs = resolvePositiveFinite(callOptions.timeoutMs, defaults.defaultTimeoutMs);

  const headers = new Headers();
  headers.set("User-Agent", defaults.userAgent);
  headers.set("Accept", defaults.defaultAccept);
  if (callOptions.headers) {
    for (const [key, value] of Object.entries(callOptions.headers)) {
      headers.set(key, value);
    }
  }

  let body: string | undefined;
  if (method === "POST" && callOptions.body !== undefined) {
    body =
      typeof callOptions.body === "string" ? callOptions.body : JSON.stringify(callOptions.body);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
  }

  return {
    parsedUrl,
    redactedUrl,
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
    timeoutMs,
    isKeyed,
    credentials,
  };
}

function parseRetryAfterHeader(raw: string | null, nowMs: number): number | undefined {
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  if (/^[+-]?\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return seconds > 0 ? normalizeRetryAfterSeconds(seconds) : undefined;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedDateMs)) {
    return undefined;
  }
  const deltaSeconds = (parsedDateMs - nowMs) / 1000;
  return deltaSeconds > 0 ? normalizeRetryAfterSeconds(deltaSeconds) : undefined;
}

function createNamedError(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function rethrowTransportFailure(
  error: unknown,
  redactedUrl: string,
  timeoutMs: number,
  requestSecrets: readonly string[],
  logger: Logger,
): never {
  const safeDetail = redactSecrets(collectErrorMessages(error), requestSecrets);
  const timeoutName = getTimeoutErrorName(error);
  if (timeoutName !== undefined) {
    const message = safeDetail || `Request timed out after ${timeoutMs}ms for ${redactedUrl}`;
    logger.error("Upstream request timed out", {
      url: redactedUrl,
      timeoutMs,
      error: message,
    });
    throw createNamedError(timeoutName, message);
  }
  const message = safeDetail
    ? `Network error for ${redactedUrl}: ${safeDetail}`
    : `Network error for ${redactedUrl}`;
  logger.error("Upstream network request failed", { url: redactedUrl, error: message });
  throw new Error(message);
}

async function fetchUpstreamText(
  prepared: PreparedRequest,
  now: () => number,
  logger: Logger,
): Promise<string> {
  const { parsedUrl, redactedUrl, method, headers, body, timeoutMs, credentials } = prepared;

  let response: Response;
  try {
    response = await fetch(parsedUrl.toString(), {
      method,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      ...(body !== undefined ? { body } : {}),
    });
  } catch (error: unknown) {
    rethrowTransportFailure(error, redactedUrl, timeoutMs, credentials.secrets, logger);
  }

  if (!response.ok) {
    const retryAfterSeconds = parseRetryAfterHeader(response.headers.get("retry-after"), now());
    const statusSuffix = response.statusText ? ` ${response.statusText}` : "";
    const safeMessage = redactSecrets(
      `Upstream HTTP ${response.status}${statusSuffix} for ${redactedUrl}`,
      credentials.secrets,
    );
    await response.body?.cancel().catch(() => {});
    logger.warn("Upstream HTTP error response", {
      url: redactedUrl,
      status: response.status,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    });
    throw new UpstreamHttpError(response.status, safeMessage, {
      url: redactedUrl,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    });
  }

  try {
    return await response.text();
  } catch (error: unknown) {
    rethrowTransportFailure(error, redactedUrl, timeoutMs, credentials.secrets, logger);
  }
}

async function executeUpstreamFetch<T>(
  prepared: PreparedRequest,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  now: () => number,
  logger: Logger,
): Promise<{ data: T; rawJson: unknown }> {
  const { redactedUrl, credentials } = prepared;
  const rawText = await fetchUpstreamText(prepared, now, logger);

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText) as unknown;
  } catch {
    const safeMessage = redactSecrets(
      `Invalid JSON response from ${redactedUrl}`,
      credentials.secrets,
    );
    logger.warn("Upstream returned invalid JSON", { url: redactedUrl });
    throw new UpstreamHttpError(502, safeMessage, { url: redactedUrl });
  }

  try {
    const data = schema.parse(rawJson);
    return { data, rawJson };
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      const scrubbedError = scrubZodError(error, credentials.secrets);
      const safeSummary = scrubbedError.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      logger.warn("Upstream payload failed schema validation", {
        url: redactedUrl,
        issues: safeSummary,
      });
      throw scrubbedError;
    }
    throw error;
  }
}

export function createHttpClient(options: CreateHttpClientOptions = {}): PoliteHttpClient {
  const defaultTimeoutMs = resolvePositiveFinite(
    options.requestTimeoutMs,
    DEFAULT_REQUEST_TIMEOUT_MS,
  );
  const userAgent = options.userAgent ?? buildUserAgent(options.version);
  const baseSecrets = options.secrets ?? [];
  const logger = options.logger ?? createStderrLogger({ secrets: baseSecrets });
  const now = options.now ?? Date.now;
  const cache = options.cache ?? new TtlLruCache<CachedJsonEnvelope>({ now });
  const rateLimiter = options.rateLimiter ?? new HostRateLimiter({ now });

  const resolveEdgeCache = (): EdgeCache | undefined => {
    if (options.edgeCache === null) {
      return undefined;
    }
    return options.edgeCache ?? resolveDefaultEdgeCache();
  };

  async function executeCachedRequest<T>(
    url: string,
    callOptions: FetchTextOptions,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    defaultAccept: string,
    executeLive: (prepared: PreparedRequest) => Promise<{ data: T; raw: unknown }>,
  ): Promise<FetchJsonResult<T>> {
    const prepared = prepareRequest(url, callOptions, {
      userAgent,
      defaultAccept,
      defaultTimeoutMs,
      baseSecrets,
    });

    const edgeCache = resolveEdgeCache();
    const cachePlan = await resolveCachePlan({
      method: prepared.method,
      parsedUrl: prepared.parsedUrl,
      ...(prepared.body !== undefined ? { body: prepared.body } : {}),
      ...(callOptions.cacheKey !== undefined ? { customCacheKey: callOptions.cacheKey } : {}),
      ...(callOptions.ttlSeconds !== undefined ? { ttlSeconds: callOptions.ttlSeconds } : {}),
      isKeyed: prepared.isKeyed,
      credentialMaterial: prepared.credentials.material,
      ...(edgeCache !== undefined ? { edgeCache } : {}),
    });

    if (cachePlan !== undefined) {
      const hit = await readCachedJson({
        plan: cachePlan,
        memoryCache: cache,
        schema,
        now,
        redactedUrl: prepared.redactedUrl,
        requestSecrets: prepared.credentials.secrets,
        logger,
      });
      if (hit !== undefined) {
        return { ...hit, cached: true };
      }
    }

    try {
      rateLimiter.consume(prepared.parsedUrl.hostname);
    } catch (error: unknown) {
      if (error instanceof RateLimitError) {
        logger.warn("Per-host fair-use rate limit exceeded", {
          host: error.host,
          retryAfterSeconds: error.retryAfterSeconds,
        });
      }
      throw error;
    }

    const { data, raw } = await executeLive(prepared);

    const retrievedAt = new Date(now()).toISOString();
    if (cachePlan !== undefined) {
      await writeCachedJson({
        plan: cachePlan,
        memoryCache: cache,
        envelope: { raw, retrievedAt },
        redactedUrl: prepared.redactedUrl,
        requestSecrets: prepared.credentials.secrets,
        logger,
      });
    }

    return {
      data,
      cached: false,
      retrievedAt,
    };
  }

  async function fetchJson<T>(
    url: string,
    callOptions: FetchJsonOptions<T>,
  ): Promise<FetchJsonResult<T>> {
    return executeCachedRequest(
      url,
      callOptions,
      callOptions.schema,
      "application/json",
      async (prepared) => {
        const { data, rawJson } = await executeUpstreamFetch(
          prepared,
          callOptions.schema,
          now,
          logger,
        );
        return { data, raw: rawJson };
      },
    );
  }

  async function fetchText(
    url: string,
    callOptions: FetchTextOptions = {},
  ): Promise<FetchTextResult> {
    return executeCachedRequest(
      url,
      callOptions,
      TEXT_RESPONSE_SCHEMA,
      DEFAULT_TEXT_ACCEPT,
      async (prepared) => {
        const text = await fetchUpstreamText(prepared, now, logger);
        return { data: text, raw: text };
      },
    );
  }

  return {
    fetchJson,
    fetchText,
    getCacheStats: () => cache.getStats(),
  };
}
