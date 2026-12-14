import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { expect } from "vitest";
import { resolveRequestConfig, type PackName } from "../../src/core/config.js";
import { createHttpClient, type HttpClient } from "../../src/core/http.js";
import { createStderrLogger } from "../../src/core/logger.js";
import {
  registerToolPacks,
  type AnyToolDefinition,
  type ToolContext,
  type ToolPack,
} from "../../src/core/registry.js";

export function loadJsonFixture(relativePath: string): unknown {
  const url = new URL(`../fixtures/${relativePath}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as unknown;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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
};

export async function createToolTestHarness(options: CreateToolHarnessOptions) {
  const config = resolveRequestConfig({
    ...(options.enabledPacks !== undefined
      ? { headers: { "X-Mcp-Packs": options.enabledPacks } }
      : {}),
  });
  const logger = createStderrLogger();
  const injectedHttp: HttpClient | undefined = options.omitHttp
    ? undefined
    : createHttpClient({
        requestTimeoutMs: config.requestTimeoutMs,
        edgeCache: null,
        logger,
      });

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
    http:
      injectedHttp ??
      createHttpClient({
        requestTimeoutMs: config.requestTimeoutMs,
        edgeCache: null,
        logger,
      }),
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
