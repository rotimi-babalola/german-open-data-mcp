import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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

export function parseToolPayload(result: {
  content: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  const first = result.content[0];
  expect(first?.type).toBe("text");
  expect(typeof first?.text).toBe("string");
  return JSON.parse(first!.text!) as Record<string, unknown>;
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
