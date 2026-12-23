import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "./core/cache.js";
import {
  ConfigValidationError,
  collectHeaderSecrets,
  resolveRequestConfig,
  type ServerConfig,
} from "./core/config.js";
import { collectErrorMessages } from "./core/errors.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "./core/http.js";
import { createRedactingLogger, createStderrLogger, type Logger } from "./core/logger.js";
import { HostRateLimiter } from "./core/rate-limiter.js";
import { redactSecrets } from "./core/redact.js";
import {
  MCP_CORS_HEADERS,
  STATELESS_MCP_METHOD_NOT_ALLOWED_MESSAGE,
  createMcpServer,
  summarizeServerTools,
} from "./server.js";
import { buildDiscoveryDocument, shouldServeHtml } from "./worker-discovery.js";
import {
  IpRateLimiter,
  cancelStreamQuietly,
  normalizeMaxBodyBytes,
  readBoundedJsonBody,
  resolveClientIp,
} from "./worker-hardening.js";

export interface CreateWorkerHandlerOptions {
  cache?: TtlLruCache<CachedJsonEnvelope>;
  rateLimiter?: HostRateLimiter;
  ipRateLimiter?: IpRateLimiter;
  edgeCache?: EdgeCache | null;
  maxBodyBytes?: number;
  version?: string;
  docsUrl?: string;
  now?: () => number;
  logger?: Logger;
}

export interface WorkerHandler {
  fetch(request: Request, env?: Env, ctx?: ExecutionContext): Promise<Response>;
}

const DEFAULT_ZERO_KEY_TOOL_COUNT =
  summarizeServerTools(resolveRequestConfig()).registeredTools.length;

const ROOT_VARY_HEADER = "Accept, User-Agent";
const ROOT_ALLOWED_METHODS = ["GET", "HEAD"] as const;
const HEALTHZ_ALLOWED_METHODS = ["GET"] as const;

function mergeVaryHeader(headers: Headers, incomingValue: string): void {
  const existingRaw = headers.get("vary");
  const combined = [existingRaw, incomingValue]
    .filter((part): part is string => part !== null && part.trim().length > 0)
    .flatMap((part) => part.split(","))
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (combined.includes("*")) {
    headers.set("Vary", "*");
    return;
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const token of combined) {
    const lower = token.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(token);
    }
  }

  if (unique.length > 0) {
    headers.set("Vary", unique.join(", "));
  }
}

function buildCorsHeaders(extra?: Readonly<Record<string, string>>): Headers {
  const headers = new Headers(MCP_CORS_HEADERS);
  headers.set("X-Content-Type-Options", "nosniff");
  if (extra) {
    for (const [name, value] of Object.entries(extra)) {
      if (name.toLowerCase() === "vary") {
        mergeVaryHeader(headers, value);
      } else {
        headers.set(name, value);
      }
    }
  }
  return headers;
}

function withCorsHeaders(
  response: Response,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(name, value);
  }
  if (!headers.has("X-Content-Type-Options")) {
    headers.set("X-Content-Type-Options", "nosniff");
  }
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) {
      if (name.toLowerCase() === "vary") {
        mergeVaryHeader(headers, value);
      } else {
        headers.set(name, value);
      }
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
  method = "GET",
): Response {
  const headers = buildCorsHeaders({
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status, headers });
}

function corsPreflightResponse(): Response {
  return new Response(null, { status: 204, headers: buildCorsHeaders() });
}

function methodGuardResponse(method: string, allowedMethods: readonly string[]): Response | null {
  if (method === "OPTIONS") {
    return corsPreflightResponse();
  }
  if (!allowedMethods.includes(method)) {
    return jsonResponse(
      405,
      { error: "Method Not Allowed" },
      { Allow: [...allowedMethods, "OPTIONS"].join(", ") },
    );
  }
  return null;
}

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  return jsonResponse(
    status,
    {
      jsonrpc: "2.0",
      error: { code, message },
      id: null,
    },
    extraHeaders,
  );
}

function parseRequestUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function logInternalServerError(logger: Logger, message: string, error: unknown): Response {
  logger.error(message, {
    error: collectErrorMessages(error),
  });
  return jsonRpcErrorResponse(500, -32603, "Internal server error");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function buildFallbackLandingHtmlResponse(
  discovery: ReturnType<typeof buildDiscoveryDocument>,
  method: string,
): Response {
  const escapedName = escapeHtml(discovery.name);
  const escapedEndpoint = escapeHtml(discovery.mcpEndpoint);
  const escapedDocsUrl = escapeHtml(discovery.docsUrl);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapedName}</title></head><body><h1>${escapedName}</h1><p>Remote MCP endpoint: <code>${escapedEndpoint}</code></p><p><a href="${escapedDocsUrl}">Documentation</a></p></body></html>`;
  return new Response(method === "HEAD" ? null : html, {
    status: 200,
    headers: buildCorsHeaders({
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      Vary: ROOT_VARY_HEADER,
    }),
  });
}

type AdmittedMcpPostRequest =
  | { ok: true; parsedBody: unknown; requestConfig: ServerConfig }
  | { ok: false; response: Response };

export function createWorkerHandler(options: CreateWorkerHandlerOptions = {}): WorkerHandler {
  const version = options.version ?? DEFAULT_VERSION;
  const docsUrl = options.docsUrl ?? PROJECT_REPO_URL;
  const now = options.now ?? Date.now;
  const maxBodyBytes = normalizeMaxBodyBytes(options.maxBodyBytes);
  const cache = options.cache ?? new TtlLruCache<CachedJsonEnvelope>({ now });
  const rateLimiter = options.rateLimiter ?? new HostRateLimiter({ now });
  const ipRateLimiter = options.ipRateLimiter ?? new IpRateLimiter({ now });
  const defaultStderrLogger = createStderrLogger();

  function createRequestLogger(secrets: readonly string[]): Logger {
    if (options.logger !== undefined) {
      return createRedactingLogger(options.logger, secrets);
    }
    return secrets.length > 0 ? createStderrLogger({ secrets }) : defaultStderrLogger;
  }

  async function admitMcpPostRequest(
    request: Request,
    url: URL,
    requestSecrets: readonly string[],
    requestLogger: Logger,
  ): Promise<AdmittedMcpPostRequest> {
    try {
      const rateLimitDecision = ipRateLimiter.consume(resolveClientIp(request.headers));
      if (!rateLimitDecision.allowed) {
        await cancelStreamQuietly(request.body);
        return {
          ok: false,
          response: jsonRpcErrorResponse(
            429,
            -32000,
            `Too Many Requests: rate limit exceeded. Retry after ${rateLimitDecision.retryAfterSeconds}s.`,
            {
              "Retry-After": String(rateLimitDecision.retryAfterSeconds),
            },
          ),
        };
      }

      const bodyResult = await readBoundedJsonBody(request, maxBodyBytes);
      if (bodyResult.kind === "too_large") {
        return {
          ok: false,
          response: jsonRpcErrorResponse(
            413,
            -32000,
            `Payload Too Large: request body exceeds ${maxBodyBytes} bytes.`,
          ),
        };
      }
      if (bodyResult.kind === "invalid_json") {
        return {
          ok: false,
          response: jsonRpcErrorResponse(400, -32700, "Parse error: Invalid JSON"),
        };
      }

      const requestConfig = resolveRequestConfig({
        headers: request.headers,
        url,
      });

      return { ok: true, parsedBody: bodyResult.value, requestConfig };
    } catch (error: unknown) {
      if (error instanceof ConfigValidationError) {
        return {
          ok: false,
          response: jsonRpcErrorResponse(400, -32602, redactSecrets(error.message, requestSecrets)),
        };
      }
      return {
        ok: false,
        response: logInternalServerError(
          requestLogger,
          "Unhandled error while admitting /mcp request",
          error,
        ),
      };
    }
  }

  async function handleMcpPost(request: Request, url: URL): Promise<Response> {
    const requestSecrets = collectHeaderSecrets(request.headers);
    const requestLogger = createRequestLogger(requestSecrets);

    const admitted = await admitMcpPostRequest(request, url, requestSecrets, requestLogger);
    if (!admitted.ok) {
      return admitted.response;
    }

    let mcpServer: ReturnType<typeof createMcpServer> | undefined;
    let transport: WebStandardStreamableHTTPServerTransport | undefined;

    try {
      mcpServer = createMcpServer(admitted.requestConfig, {
        version,
        cache,
        rateLimiter,
        logger: requestLogger,
        now,
        ...(options.edgeCache !== undefined ? { edgeCache: options.edgeCache } : {}),
      });
      transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      await mcpServer.connect(transport);
      const response = await transport.handleRequest(request, {
        parsedBody: admitted.parsedBody,
      });
      return withCorsHeaders(response);
    } catch (error: unknown) {
      return logInternalServerError(
        requestLogger,
        "Unhandled error while serving /mcp request",
        error,
      );
    } finally {
      const closers: Promise<unknown>[] = [];
      if (transport !== undefined) {
        closers.push(transport.close());
      }
      if (mcpServer !== undefined) {
        closers.push(mcpServer.close());
      }
      if (closers.length > 0) {
        await Promise.allSettled(closers);
      }
    }
  }

  return {
    async fetch(request: Request, env?: Env): Promise<Response> {
      const url = parseRequestUrl(request.url);
      if (url === null) {
        return jsonResponse(400, { error: "Invalid request URL" });
      }

      if (url.pathname === "/") {
        const guard = methodGuardResponse(request.method, ROOT_ALLOWED_METHODS);
        if (guard !== null) {
          return guard;
        }
        if (shouldServeHtml(request.headers.get("accept"), request.headers.get("user-agent"))) {
          if (env?.ASSETS !== undefined) {
            try {
              const assetResponse = await env.ASSETS.fetch(request);
              return withCorsHeaders(assetResponse, { Vary: ROOT_VARY_HEADER });
            } catch (error: unknown) {
              createRequestLogger([]).error("Failed to fetch landing asset from env.ASSETS", {
                error: collectErrorMessages(error),
              });
            }
          }
          return buildFallbackLandingHtmlResponse(
            buildDiscoveryDocument({ version, docsUrl }),
            request.method,
          );
        }
        return jsonResponse(
          200,
          buildDiscoveryDocument({ version, docsUrl }),
          { Vary: ROOT_VARY_HEADER },
          request.method,
        );
      }

      if (url.pathname === "/healthz") {
        const guard = methodGuardResponse(request.method, HEALTHZ_ALLOWED_METHODS);
        if (guard !== null) {
          return guard;
        }
        return jsonResponse(200, {
          status: "ok",
          runtime: "cloudflare-workers",
          version,
          defaultTools: DEFAULT_ZERO_KEY_TOOL_COUNT,
        });
      }

      if (url.pathname === "/mcp") {
        if (request.method === "OPTIONS") {
          return corsPreflightResponse();
        }
        if (request.method !== "POST") {
          return jsonRpcErrorResponse(405, -32000, STATELESS_MCP_METHOD_NOT_ALLOWED_MESSAGE, {
            Allow: "POST, OPTIONS",
          });
        }
        return handleMcpPost(request, url);
      }

      return jsonResponse(404, { error: "Not Found" });
    },
  };
}

const worker = createWorkerHandler();

export default worker satisfies ExportedHandler<Env>;
