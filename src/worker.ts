import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "./core/cache.js";
import { KEY_HEADERS, PACKS_HEADER, resolveRequestConfig } from "./core/config.js";
import { collectErrorMessages } from "./core/errors.js";
import { DEFAULT_VERSION } from "./core/http.js";
import { createStderrLogger, type Logger } from "./core/logger.js";
import { HostRateLimiter } from "./core/rate-limiter.js";
import { assembleMcpServer, createMcpServer } from "./server.js";

export const WORKER_CORS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": [
    "Content-Type",
    "Accept",
    "Mcp-Session-Id",
    "MCP-Protocol-Version",
    ...Object.values(KEY_HEADERS),
    PACKS_HEADER,
  ].join(", "),
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
});

export interface CreateWorkerHandlerOptions {
  cache?: TtlLruCache<CachedJsonEnvelope>;
  rateLimiter?: HostRateLimiter;
  edgeCache?: EdgeCache | null;
  version?: string;
  docsUrl?: string;
  now?: () => number;
  logger?: Logger;
}

export interface WorkerHandler {
  fetch(request: Request, env?: Env, ctx?: ExecutionContext): Promise<Response>;
}

function buildCorsHeaders(extra?: Readonly<Record<string, string>>): Headers {
  const headers = new Headers(WORKER_CORS_HEADERS);
  if (extra) {
    for (const [name, value] of Object.entries(extra)) {
      headers.set(name, value);
    }
  }
  return headers;
}

function withCorsHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(WORKER_CORS_HEADERS)) {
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

export function createWorkerHandler(options: CreateWorkerHandlerOptions = {}): WorkerHandler {
  const version = options.version ?? DEFAULT_VERSION;
  const now = options.now ?? Date.now;
  const cache = options.cache ?? new TtlLruCache<CachedJsonEnvelope>({ now });
  const rateLimiter = options.rateLimiter ?? new HostRateLimiter({ now });
  const logger = options.logger ?? createStderrLogger();

  let defaultToolsCount: number | undefined;
  const getDefaultToolsCount = (): number => {
    if (defaultToolsCount === undefined) {
      defaultToolsCount = assembleMcpServer(resolveRequestConfig(), {
        version,
        cache,
        rateLimiter,
        edgeCache: null,
        logger,
        now,
      }).summary.registeredTools.length;
    }
    return defaultToolsCount;
  };

  async function handleMcpPost(request: Request): Promise<Response> {
    const requestConfig = resolveRequestConfig();
    const mcpServer = createMcpServer(requestConfig, {
      version,
      cache,
      rateLimiter,
      logger,
      now,
      ...(options.edgeCache !== undefined ? { edgeCache: options.edgeCache } : {}),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    try {
      await mcpServer.connect(transport);
      const response = await transport.handleRequest(request);
      return withCorsHeaders(response);
    } catch (error: unknown) {
      logger.error("Unhandled error while serving /mcp request", {
        error: collectErrorMessages(error),
      });
      return jsonRpcErrorResponse(500, -32603, "Internal server error");
    } finally {
      await Promise.allSettled([transport.close(), mcpServer.close()]);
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
          defaultTools: getDefaultToolsCount(),
        });
      }

      if (url.pathname === "/mcp") {
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: buildCorsHeaders() });
        }
        if (request.method !== "POST") {
          return jsonRpcErrorResponse(
            405,
            -32000,
            "Method not allowed: server runs in stateless Streamable HTTP mode. Use POST /mcp.",
            { Allow: "POST, OPTIONS" },
          );
        }
        return handleMcpPost(request);
      }

      return jsonResponse(404, { error: "Not Found" });
    },
  };
}

const worker = createWorkerHandler();

export default worker satisfies ExportedHandler<Env>;
