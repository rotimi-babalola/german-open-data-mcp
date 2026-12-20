import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { expect, vi } from "vitest";
import type { CachedJsonEnvelope, EdgeCache, TtlLruCache } from "../../src/core/cache.js";
import {
  resolveRequestConfig,
  type EnvRecord,
  type HeadersInput,
  type PackName,
} from "../../src/core/config.js";
import { createHttpClient, type HttpClient } from "../../src/core/http.js";
import { createStderrLogger, type Logger } from "../../src/core/logger.js";
import {
  collectActiveSecrets,
  registerToolPacks,
  type AnyToolDefinition,
  type ToolContext,
  type ToolPack,
} from "../../src/core/registry.js";
import { STATUS_RESOURCE_URI, type ServerStatusPayload } from "../../src/server.js";

export function loadJsonFixture(relativePath: string): unknown {
  const url = new URL(`../fixtures/${relativePath}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as unknown;
}

export function loadTextFixture(relativePath: string): string {
  const url = new URL(`../fixtures/${relativePath}`, import.meta.url);
  return readFileSync(url, "utf8");
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function xmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/xml;charset=utf-8" },
  });
}

export function createMockEdgeCache() {
  const store = new Map<string, Response>();
  const match = vi.fn(async (request: Request) => store.get(request.url)?.clone());
  const put = vi.fn(async (request: Request, response: Response) => {
    store.set(request.url, response.clone());
  });
  return { cache: { match, put } satisfies EdgeCache, match, put };
}

export type ToolCallOutput =
  | Awaited<ReturnType<Client["callTool"]>>
  | CallToolResult
  | { content: ReadonlyArray<{ type: string; text?: string }> };

export function getToolText(result: ToolCallOutput): string {
  const content = "content" in result ? result.content : undefined;
  expect(Array.isArray(content)).toBe(true);
  if (!Array.isArray(content)) {
    throw new Error("Expected tool result to contain a content array.");
  }
  const first: unknown = content[0];
  if (
    typeof first !== "object" ||
    first === null ||
    !("type" in first) ||
    first.type !== "text" ||
    !("text" in first) ||
    typeof first.text !== "string"
  ) {
    throw new Error("Expected first tool content item to be a text block.");
  }
  return first.text;
}

export function parseToolPayload<T = Record<string, unknown>>(result: ToolCallOutput): T {
  return JSON.parse(getToolText(result)) as T;
}

export async function readStatusResource(client: Client): Promise<{
  uri: string;
  mimeType: string | undefined;
  rawText: string;
  payload: ServerStatusPayload;
}> {
  const result = await client.readResource({ uri: STATUS_RESOURCE_URI });
  expect(result.contents).toHaveLength(1);
  const first = result.contents[0];
  if (!first || !("text" in first) || typeof first.text !== "string") {
    throw new Error("Expected de://status resource to return a text content block.");
  }
  return {
    uri: first.uri,
    mimeType: first.mimeType,
    rawText: first.text,
    payload: JSON.parse(first.text) as ServerStatusPayload,
  };
}

export type CreateToolHarnessOptions = (
  | {
      packId: PackName;
      tools: readonly AnyToolDefinition[];
      packs?: never;
    }
  | {
      packs: readonly ToolPack[];
      packId?: never;
      tools?: never;
    }
) & {
  serverName?: string;
  omitHttp?: boolean;
  enabledPacks?: string;
  headers?: HeadersInput;
  baseEnv?: EnvRecord;
  cache?: TtlLruCache<CachedJsonEnvelope>;
  edgeCache?: EdgeCache | null;
  logger?: Logger;
};

export async function createToolTestHarness(options: CreateToolHarnessOptions) {
  let url: URL | undefined;
  if (options.enabledPacks !== undefined) {
    url = new URL("http://localhost/mcp");
    url.searchParams.set("packs", options.enabledPacks);
  }
  const config = resolveRequestConfig({
    ...(options.baseEnv !== undefined ? { baseEnv: options.baseEnv } : {}),
    ...(options.headers !== undefined ? { headers: options.headers } : {}),
    ...(url !== undefined ? { url } : {}),
  });
  const activeSecrets = collectActiveSecrets(config.keys);
  const logger = options.logger ?? createStderrLogger({ secrets: activeSecrets });
  const edgeCache = options.edgeCache === undefined ? null : options.edgeCache;
  const buildHttpClient = (): HttpClient =>
    createHttpClient({
      requestTimeoutMs: config.requestTimeoutMs,
      edgeCache,
      logger,
      secrets: activeSecrets,
      ...(options.cache !== undefined ? { cache: options.cache } : {}),
    });
  const injectedHttp: HttpClient | undefined = options.omitHttp ? undefined : buildHttpClient();

  const packsToRegister: readonly ToolPack[] = options.packs ?? [
    {
      id: options.packId,
      description: `${options.packId} test pack`,
      tools: options.tools,
    },
  ];

  const server = new McpServer({
    name: options.serverName ?? `test-${packsToRegister[0]?.id ?? "mcp"}`,
    version: "0.1.0",
  });
  const summary = registerToolPacks(
    server,
    packsToRegister,
    config,
    injectedHttp !== undefined ? { http: injectedHttp, logger } : { logger },
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const ctx: ToolContext = {
    config,
    logger,
    http: injectedHttp ?? buildHttpClient(),
  };

  return {
    client,
    summary,
    ctx,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}
