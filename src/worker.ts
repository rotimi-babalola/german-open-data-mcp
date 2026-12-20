import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "./core/cache.js";
import {
  ConfigValidationError,
  collectHeaderSecrets,
  resolveRequestConfig,
  type ServerConfig,
} from "./core/config.js";
import { collectErrorMessages } from "./core/errors.js";
import { DEFAULT_VERSION } from "./core/http.js";
import { createRedactingLogger, createStderrLogger, type Logger } from "./core/logger.js";
import { HostRateLimiter } from "./core/rate-limiter.js";
import { redactSecrets } from "./core/redact.js";
import {
  MCP_CORS_HEADERS,
  STATELESS_MCP_METHOD_NOT_ALLOWED_MESSAGE,
  createMcpServer,
  summarizeServerTools,
} from "./server.js";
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
  now?: () => number;
  logger?: Logger;
}

export interface WorkerHandler {
  fetch(request: Request, env?: Env, ctx?: ExecutionContext): Promise<Response>;
}

const DEFAULT_ZERO_KEY_TOOL_COUNT =
  summarizeServerTools(resolveRequestConfig()).registeredTools.length;

function buildCorsHeaders(extra?: Readonly<Record<string, string>>): Headers {
  const headers = new Headers(MCP_CORS_HEADERS);
  if (extra) {
    for (const [name, value] of Object.entries(extra)) {
      headers.set(name, value);
    }
  }
  return headers;
}

function withCorsHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(name, value);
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
): Response {
  const headers = buildCorsHeaders({
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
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

export function createWorkerHandler(options: CreateWorkerHandlerOptions = {}): WorkerHandler {
  const version = options.version ?? DEFAULT_VERSION;
  const now = options.now ?? Date.now;
  const maxBodyBytes = normalizeMaxBodyBytes(options.maxBodyBytes);
  const cache = options.cache ?? new TtlLruCache<CachedJsonEnvelope>({ now });
  const rateLimiter = options.rateLimiter ?? new HostRateLimiter({ now });
  const ipRateLimiter = options.ipRateLimiter ?? new IpRateLimiter({ now });
  const defaultStderrLogger = createStderrLogger();

  async function handleMcpPost(request: Request, url: URL): Promise<Response> {
    const rateLimitDecision = ipRateLimiter.consume(resolveClientIp(request.headers));
    if (!rateLimitDecision.allowed) {
      await cancelStreamQuietly(request.body);
      return jsonRpcErrorResponse(
        429,
        -32000,
        `Too Many Requests: rate limit exceeded. Retry after ${rateLimitDecision.retryAfterSeconds}s.`,
        {
          "Retry-After": String(rateLimitDecision.retryAfterSeconds),
        },
      );
    }

    const requestSecrets = collectHeaderSecrets(request.headers);
    const requestLogger =
      options.logger !== undefined
        ? createRedactingLogger(options.logger, requestSecrets)
        : requestSecrets.length > 0
          ? createStderrLogger({ secrets: requestSecrets })
          : defaultStderrLogger;

    let bodyResult: Awaited<ReturnType<typeof readBoundedJsonBody>>;
    try {
      bodyResult = await readBoundedJsonBody(request, maxBodyBytes);
    } catch (error: unknown) {
      return logInternalServerError(
        requestLogger,
        "Unhandled error while reading /mcp request body",
        error,
      );
    }

    if (bodyResult.kind === "too_large") {
      return jsonRpcErrorResponse(
        413,
        -32000,
        `Payload Too Large: request body exceeds ${maxBodyBytes} bytes.`,
      );
    }

    if (bodyResult.kind === "invalid_json") {
      return jsonRpcErrorResponse(400, -32700, "Parse error: Invalid JSON");
    }

    let requestConfig: ServerConfig;
    try {
      requestConfig = resolveRequestConfig({
        headers: request.headers,
        url,
      });
    } catch (error: unknown) {
      if (error instanceof ConfigValidationError) {
        return jsonRpcErrorResponse(400, -32602, redactSecrets(error.message, requestSecrets));
      }
      return logInternalServerError(
        requestLogger,
        "Unhandled error while resolving /mcp request config",
        error,
      );
    }

    let mcpServer: ReturnType<typeof createMcpServer> | undefined;
    let transport: WebStandardStreamableHTTPServerTransport | undefined;

    try {
      mcpServer = createMcpServer(requestConfig, {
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
      const response = await transport.handleRequest(request, { parsedBody: bodyResult.value });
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
    async fetch(request: Request): Promise<Response> {
      const url = parseRequestUrl(request.url);
      if (url === null) {
        return jsonResponse(400, { error: "Invalid request URL" });
      }

      if (url.pathname === "/healthz") {
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: buildCorsHeaders() });
        }
        if (request.method !== "GET") {
          return jsonResponse(405, { error: "Method Not Allowed" }, { Allow: "GET, OPTIONS" });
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
          return new Response(null, { status: 204, headers: buildCorsHeaders() });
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
