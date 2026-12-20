import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { expect, vi } from "vitest";
import type { EdgeCache } from "../../src/core/cache.js";
import type { Logger } from "../../src/core/logger.js";
import { STATUS_RESOURCE_URI, type ServerStatusPayload } from "../../src/server.js";

export const EXPECTED_CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Tankerkoenig-Api-Key, X-Bundestag-Dip-Api-Key, X-Lobbyregister-Api-Key, X-Mcp-Packs",
  "access-control-expose-headers": "Mcp-Session-Id",
};

export function expectCorsHeaders(headers: Headers): void {
  for (const [name, expected] of Object.entries(EXPECTED_CORS_HEADERS)) {
    expect(headers.get(name)).toBe(expected);
  }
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
  return {
    cache: { match, put } satisfies EdgeCache,
    match,
    put,
    getStored: (url: string): Response | undefined => store.get(url),
  };
}

export function createSpyLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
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
