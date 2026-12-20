import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { TtlLruCache, type CachedJsonEnvelope } from "../core/cache.js";
import {
  ConfigValidationError,
  KEY_HEADERS,
  PACKS_HEADER,
  resolveRequestConfig,
  type ServerConfig,
} from "../core/config.js";
import { collectErrorMessages } from "../core/errors.js";
import { DEFAULT_VERSION } from "../core/http.js";
import { createStderrLogger, type Logger } from "../core/logger.js";
import { HostRateLimiter } from "../core/rate-limiter.js";
import { redactSecrets } from "../core/redact.js";
import { collectActiveSecrets } from "../core/registry.js";
import { assembleMcpServer, createMcpServer } from "../server.js";

export const MAX_HTTP_BODY_BYTES = 65_536;

export const MCP_CORS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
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

export interface StartHttpServerOptions {
  version?: string;
  cache?: TtlLruCache<CachedJsonEnvelope>;
  rateLimiter?: HostRateLimiter;
  maxBodyBytes?: number;
}

export interface StartedHttpServer {
  server: Server;
  host: string;
  port: number;
  url: string;
  baseToolCount: number;
  close: () => Promise<void>;
}

type BodyReadResult =
  | { kind: "ok"; value: unknown }
  | { kind: "too_large" }
  | { kind: "invalid_json" }
  | { kind: "aborted" };

const noopErrorHandler = (): void => {};

function formatHostForUrl(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(payload)),
    ...extraHeaders,
  });
  res.end(payload);
}

function writeJsonRpcError(
  res: ServerResponse,
  statusCode: number,
  code: number,
  message: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  writeJsonResponse(
    res,
    statusCode,
    {
      jsonrpc: "2.0",
      error: { code, message },
      id: null,
    },
    extraHeaders,
  );
}

function setCorsHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) {
    res.setHeader(name, value);
  }
}

function respondUnexpectedMcpError(
  res: ServerResponse,
  logger: Logger,
  logMessage: string,
  error: unknown,
  secrets: readonly string[],
): void {
  logger.error(logMessage, {
    error: redactSecrets(collectErrorMessages(error), secrets),
  });
  if (!res.headersSent) {
    writeJsonRpcError(res, 500, -32603, "Internal server error", MCP_CORS_HEADERS);
  } else if (!res.writableEnded) {
    res.end();
  }
}

function collectRequestSecrets(config: ServerConfig, req: IncomingMessage): string[] {
  const secrets = new Set<string>(collectActiveSecrets(config.keys));
  for (const headerName of Object.values(KEY_HEADERS)) {
    const raw = req.headers[headerName.toLowerCase()];
    const values = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
    for (const value of values) {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        secrets.add(value);
        secrets.add(trimmed);
      }
    }
  }
  return [...secrets];
}

function readJsonBody(req: IncomingMessage, maxBodyBytes: number): Promise<BodyReadResult> {
  const contentLengthHeader = req.headers["content-length"];
  const rawContentLength = Array.isArray(contentLengthHeader)
    ? contentLengthHeader[0]
    : contentLengthHeader;
  if (rawContentLength !== undefined && /^\d+$/.test(rawContentLength.trim())) {
    const declaredLength = Number(rawContentLength.trim());
    if (declaredLength > maxBodyBytes) {
      req.on("error", noopErrorHandler);
      req.pause();
      return Promise.resolve({ kind: "too_large" });
    }
  }

  return new Promise<BodyReadResult>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: BodyReadResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onAbort);
      req.off("aborted", onAbort);
      req.off("close", onClose);
      if (result.kind === "too_large") {
        // Guard against unhandled stream errors if the client resets mid-upload while 413 flushes
        req.on("error", noopErrorHandler);
      }
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBodyBytes) {
        chunks.length = 0;
        req.pause();
        finish({ kind: "too_large" });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      const text = Buffer.concat(chunks, totalBytes).toString("utf8");
      try {
        finish({ kind: "ok", value: JSON.parse(text) as unknown });
      } catch {
        finish({ kind: "invalid_json" });
      }
    };

    const onAbort = (): void => {
      chunks.length = 0;
      finish({ kind: "aborted" });
    };

    const onClose = (): void => {
      if (!req.readableEnded) {
        chunks.length = 0;
        finish({ kind: "aborted" });
      }
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onAbort);
    req.on("aborted", onAbort);
    req.on("close", onClose);
  });
}

function resolvePathname(rawUrl: string | undefined): string | null {
  try {
    return new URL(rawUrl ?? "/", "http://localhost").pathname;
  } catch {
    return null;
  }
}

function handleHealthz(
  req: IncomingMessage,
  res: ServerResponse,
  version: string,
  tools: number,
): void {
  if (req.method !== "GET") {
    writeJsonResponse(res, 405, { error: "Method Not Allowed" }, { Allow: "GET" });
    return;
  }

  writeJsonResponse(res, 200, {
    status: "ok",
    version,
    tools,
  });
}

async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: {
    baseConfig: ServerConfig;
    version: string;
    cache: TtlLruCache<CachedJsonEnvelope>;
    rateLimiter: HostRateLimiter;
    maxBodyBytes: number;
    logger: Logger;
  },
): Promise<void> {
  if (req.method === "OPTIONS") {
    res.writeHead(204, MCP_CORS_HEADERS);
    res.end();
    return;
  }

  if (req.method !== "POST") {
    writeJsonRpcError(
      res,
      405,
      -32000,
      "Method not allowed: server runs in stateless Streamable HTTP mode. Use POST /mcp.",
      {
        ...MCP_CORS_HEADERS,
        Allow: "POST, OPTIONS",
      },
    );
    return;
  }

  const requestSecrets = collectRequestSecrets(context.baseConfig, req);
  const bodyResult = await readJsonBody(req, context.maxBodyBytes);

  if (bodyResult.kind === "aborted") {
    if (!res.writableEnded) {
      res.end();
    }
    return;
  }

  if (bodyResult.kind === "too_large") {
    writeJsonRpcError(
      res,
      413,
      -32000,
      `Payload Too Large: request body exceeds ${context.maxBodyBytes} bytes.`,
      {
        ...MCP_CORS_HEADERS,
        Connection: "close",
      },
    );
    return;
  }

  if (bodyResult.kind === "invalid_json") {
    writeJsonRpcError(res, 400, -32700, "Parse error: Invalid JSON", MCP_CORS_HEADERS);
    return;
  }

  let requestConfig: ServerConfig;
  try {
    requestConfig = resolveRequestConfig({
      baseConfig: context.baseConfig,
      headers: req.headers,
      ...(req.url !== undefined ? { url: req.url } : {}),
    });
  } catch (error: unknown) {
    if (error instanceof ConfigValidationError) {
      writeJsonRpcError(
        res,
        400,
        -32602,
        redactSecrets(error.message, requestSecrets),
        MCP_CORS_HEADERS,
      );
      return;
    }
    throw error;
  }

  setCorsHeaders(res);

  const mcpServer = createMcpServer(requestConfig, {
    version: context.version,
    cache: context.cache,
    rateLimiter: context.rateLimiter,
    edgeCache: null,
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= Promise.allSettled([transport.close(), mcpServer.close()]).then(() => {});
    return cleanupPromise;
  };

  const onResponseDone = (): void => {
    void cleanup();
  };
  res.once("close", onResponseDone);
  res.once("finish", onResponseDone);

  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, bodyResult.value);
  } catch (error: unknown) {
    respondUnexpectedMcpError(
      res,
      context.logger,
      "Unhandled error while serving /mcp request",
      error,
      requestSecrets,
    );
  } finally {
    res.off("close", onResponseDone);
    res.off("finish", onResponseDone);
    await cleanup();
  }
}

export async function startHttpServer(
  config: ServerConfig,
  options: StartHttpServerOptions = {},
): Promise<StartedHttpServer> {
  const version = options.version ?? DEFAULT_VERSION;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_HTTP_BODY_BYTES;
  const cache = options.cache ?? new TtlLruCache<CachedJsonEnvelope>();
  const rateLimiter = options.rateLimiter ?? new HostRateLimiter();
  const baseSecrets = collectActiveSecrets(config.keys);
  const logger = createStderrLogger({ secrets: baseSecrets });

  const baseToolCount = assembleMcpServer(config, {
    version,
    cache,
    rateLimiter,
    edgeCache: null,
  }).summary.registeredTools.length;

  const server = createServer((req, res) => {
    const pathname = resolvePathname(req.url);
    if (pathname === null) {
      writeJsonResponse(res, 400, { error: "Invalid request URL" });
      return;
    }

    if (pathname === "/healthz") {
      handleHealthz(req, res, version, baseToolCount);
      return;
    }

    if (pathname === "/mcp") {
      void handleMcpRequest(req, res, {
        baseConfig: config,
        version,
        cache,
        rateLimiter,
        maxBodyBytes,
        logger,
      }).catch((error: unknown) => {
        respondUnexpectedMcpError(
          res,
          logger,
          "Unexpected HTTP handler error",
          error,
          collectRequestSecrets(config, req),
        );
      });
      return;
    }

    writeJsonResponse(res, 404, { error: "Not Found" });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(config.port, config.host);
  });

  const address = server.address();
  const boundHost = address !== null && typeof address === "object" ? address.address : config.host;
  const boundPort = address !== null && typeof address === "object" ? address.port : config.port;
  const url = `http://${formatHostForUrl(boundHost)}:${boundPort}`;

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closePromise ??= new Promise<void>((resolveClose, rejectClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      server.close((error) => {
        if (error) {
          rejectClose(error);
          return;
        }
        resolveClose();
      });
      server.closeIdleConnections();
    });
    return closePromise;
  };

  return {
    server,
    host: boundHost,
    port: boundPort,
    url,
    baseToolCount,
    close,
  };
}
