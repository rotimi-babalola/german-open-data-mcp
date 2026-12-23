import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CacheStats, CachedJsonEnvelope, EdgeCache, TtlLruCache } from "./core/cache.js";
import { KEY_HEADERS, PACKS_HEADER, type PackName, type ServerConfig } from "./core/config.js";
import {
  DEFAULT_VERSION,
  createHttpClient,
  type HttpClient,
  type PoliteHttpClient,
} from "./core/http.js";
import { createStderrLogger, type Logger } from "./core/logger.js";
import type { HostRateLimiter } from "./core/rate-limiter.js";
import {
  collectActiveSecrets,
  planToolPackRegistration,
  registerToolPacks,
  type KeyedToolAvailability,
  type RegistrationSummary,
  type ToolPack,
} from "./core/registry.js";
import { businessPack, civicPack } from "./packs/business-civic/index.js";
import { geoCalendarPack } from "./packs/geo-calendar/index.js";
import { keyedOptionalPack } from "./packs/keyed-optional/index.js";
import { mobilityEnergyPack } from "./packs/mobility-energy/index.js";
import { weatherSafetyPack } from "./packs/weather-safety/index.js";
import { registerBuiltInPrompts } from "./prompts/index.js";

export const SERVER_NAME = "opende-mcp";
export const STATUS_RESOURCE_URI = "de://status";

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

export const STATELESS_MCP_METHOD_NOT_ALLOWED_MESSAGE =
  "Method not allowed: server runs in stateless Streamable HTTP mode. Use POST /mcp.";

export const ALL_TOOL_PACKS: readonly ToolPack[] = Object.freeze([
  geoCalendarPack,
  weatherSafetyPack,
  mobilityEnergyPack,
  businessPack,
  civicPack,
  keyedOptionalPack,
]);

export interface CreateMcpServerOptions {
  version?: string;
  packs?: readonly ToolPack[];
  logger?: Logger;
  http?: HttpClient | PoliteHttpClient;
  cache?: TtlLruCache<CachedJsonEnvelope>;
  rateLimiter?: HostRateLimiter;
  edgeCache?: EdgeCache | null;
  now?: () => number;
}

export interface AssembledMcpServer {
  server: McpServer;
  summary: RegistrationSummary;
  version: string;
  registeredPrompts: string[];
}

export interface ServerStatusPayload {
  name: string;
  version: string;
  activePacks: PackName[];
  skippedPacks: PackName[];
  toolCount: number;
  registeredTools: string[];
  cache: CacheStats | null;
  availableWithKey: KeyedToolAvailability[];
}

function readCacheStats(http: HttpClient): CacheStats | null {
  if (typeof (http as Partial<PoliteHttpClient>).getCacheStats === "function") {
    return (http as PoliteHttpClient).getCacheStats();
  }
  return null;
}

function registerStatusResource(
  server: McpServer,
  version: string,
  summary: RegistrationSummary,
  http: HttpClient,
): void {
  server.registerResource(
    "server-status",
    STATUS_RESOURCE_URI,
    {
      title: "OpenDE MCP Server Status",
      description:
        "Live server status including version, active/skipped tool packs, registered tools, cache metrics, and instructions for optional API-key-gated tools.",
      mimeType: "application/json",
    },
    (uri) => {
      const payload: ServerStatusPayload = {
        name: SERVER_NAME,
        version,
        activePacks: [...summary.activePacks],
        skippedPacks: [...summary.skippedPacks],
        toolCount: summary.registeredTools.length,
        registeredTools: [...summary.registeredTools],
        cache: readCacheStats(http),
        availableWithKey: summary.availableWithKey.map((item) => ({ ...item })),
      };

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(payload),
          },
        ],
      };
    },
  );
}

export function summarizeServerTools(
  config: ServerConfig,
  packs: readonly ToolPack[] = ALL_TOOL_PACKS,
): RegistrationSummary {
  return planToolPackRegistration(packs, config).summary;
}

export function assembleMcpServer(
  config: ServerConfig,
  options: CreateMcpServerOptions = {},
): AssembledMcpServer {
  const version = options.version ?? DEFAULT_VERSION;
  const packs = options.packs ?? ALL_TOOL_PACKS;
  const activeSecrets = collectActiveSecrets(config.keys);
  const logger = options.logger ?? createStderrLogger({ secrets: activeSecrets });
  const http: HttpClient =
    options.http ??
    createHttpClient({
      requestTimeoutMs: config.requestTimeoutMs,
      version,
      logger,
      secrets: activeSecrets,
      ...(options.cache !== undefined ? { cache: options.cache } : {}),
      ...(options.rateLimiter !== undefined ? { rateLimiter: options.rateLimiter } : {}),
      ...(options.edgeCache !== undefined ? { edgeCache: options.edgeCache } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    });

  const server = new McpServer({
    name: SERVER_NAME,
    version,
  });

  const summary = registerToolPacks(server, packs, config, {
    logger,
    http,
  });

  const registeredPrompts = registerBuiltInPrompts(server, summary);

  registerStatusResource(server, version, summary, http);

  return {
    server,
    summary,
    version,
    registeredPrompts,
  };
}

export function createMcpServer(
  config: ServerConfig,
  options: CreateMcpServerOptions = {},
): McpServer {
  return assembleMcpServer(config, options).server;
}
