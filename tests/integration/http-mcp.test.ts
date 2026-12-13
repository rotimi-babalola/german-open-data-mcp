import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { resolveRequestConfig } from "../../src/core/config.js";
import { formatToolResult } from "../../src/core/format.js";
import { createHttpClient } from "../../src/core/http.js";
import { createStderrLogger } from "../../src/core/logger.js";
import { HostRateLimiter } from "../../src/core/rate-limiter.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  registerToolPacks,
  type ToolPack,
} from "../../src/core/registry.js";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("HTTP client + MCP server end-to-end integration (InMemoryTransport)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("serves cached responses and secret-redacted isError results through registerToolPacks and McpServer", async () => {
    const secret = "tk-mcp-e2e-secret";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ stations: [{ name: "Berlin Mitte", e10: 1.719 }] }))
      .mockResolvedValueOnce(new Response(`Unauthorized ${secret}`, { status: 401 }))
      .mockResolvedValueOnce(new Response("Upstream down", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({ stations: "not-an-array" }))
      .mockRejectedValueOnce(new DOMException(`Timed out for ${secret}`, "TimeoutError"));
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const config = resolveRequestConfig({
      headers: new Headers({ "X-Tankerkoenig-Api-Key": secret }),
    });
    const logger = createStderrLogger({ secrets: [secret] });
    const http = createHttpClient({
      requestTimeoutMs: config.requestTimeoutMs,
      logger,
      secrets: [secret],
    });

    const packs: ToolPack[] = [
      {
        id: "keyed",
        description: "Keyed test pack",
        tools: [
          defineTool({
            name: "de_fuel_prices",
            pack: "keyed",
            title: "Fuel Prices",
            description: "Fetch fuel prices",
            inputSchema: { city: z.string() },
            annotations: READ_ONLY_TOOL_ANNOTATIONS,
            requiredKey: "tankerkoenig",
            docsUrl: "https://creativecommons.tankerkoenig.de/",
            async execute(input, ctx) {
              const res = await ctx.http!.fetchJson(
                `https://creativecommons.tankerkoenig.de/json/list.php?city=${encodeURIComponent(input.city)}&apikey=${ctx.config.keys.tankerkoenig}`,
                {
                  schema: z.object({
                    stations: z.array(z.object({ name: z.string(), e10: z.number() })),
                  }),
                },
              );
              return formatToolResult({
                source: "tankerkoenig.de",
                cached: res.cached,
                retrievedAt: res.retrievedAt,
                data: res.data,
              });
            },
          }),
        ],
      },
    ];

    const server = new McpServer({ name: "test-http-mcp", version: "0.1.0" });
    registerToolPacks(server, packs, config, { logger, http });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const ok = await client.callTool({ name: "de_fuel_prices", arguments: { city: "Berlin" } });
      expect(ok.isError).toBeUndefined();
      const okJson = JSON.parse((ok as { content: Array<{ text: string }> }).content[0]!.text) as {
        source: string;
        cached: boolean;
        data: { stations: Array<{ name: string }> };
      };
      expect(okJson.source).toBe("tankerkoenig.de");
      expect(okJson.cached).toBe(false);
      expect(okJson.data.stations[0]?.name).toBe("Berlin Mitte");

      const cachedCall = await client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "Berlin" },
      });
      expect(cachedCall.isError).toBeUndefined();
      const cachedJson = JSON.parse(
        (cachedCall as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { cached: boolean };
      expect(cachedJson.cached).toBe(true);

      const authErr = await client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "Munich" },
      });
      expect(authErr.isError).toBe(true);
      const authText = (authErr as { content: Array<{ text: string }> }).content[0]!.text;
      expect(authText).not.toContain(secret);
      expect(JSON.parse(authText).error.code).toBe("UPSTREAM_AUTH_ERROR");

      const srvErr = await client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "Hamburg" },
      });
      expect(srvErr.isError).toBe(true);
      const srvText = (srvErr as { content: Array<{ text: string }> }).content[0]!.text;
      expect(JSON.parse(srvText).error.code).toBe("UPSTREAM_SERVER_ERROR");

      const zodErr = await client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "Cologne" },
      });
      expect(zodErr.isError).toBe(true);
      const zodText = (zodErr as { content: Array<{ text: string }> }).content[0]!.text;
      expect(JSON.parse(zodText).error.code).toBe("UPSTREAM_SCHEMA_ERROR");

      const timeoutErr = await client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "Frankfurt" },
      });
      expect(timeoutErr.isError).toBe(true);
      const timeoutText = (timeoutErr as { content: Array<{ text: string }> }).content[0]!.text;
      expect(timeoutText).not.toContain(secret);
      expect(JSON.parse(timeoutText).error.code).toBe("UPSTREAM_TIMEOUT");

      expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
      expect(stdoutSpy).not.toHaveBeenCalled();
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it("surfaces RATE_LIMITED in MCP tool responses and recovers after token refill", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const limiter = new HostRateLimiter();
    for (let i = 0; i < 50; i += 1) {
      limiter.consume("www.tagesschau.de");
    }

    const http = createHttpClient({ rateLimiter: limiter });
    const schema = z.object({ ok: z.boolean() });
    const config = resolveRequestConfig();
    const server = new McpServer({ name: "test-rl-mcp", version: "0.1.0" });

    registerToolPacks(
      server,
      [
        {
          id: "civic",
          description: "Civic test pack",
          tools: [
            defineTool({
              name: "de_news",
              pack: "civic",
              title: "German News",
              description: "Fetch Tagesschau news",
              inputSchema: { page: z.number().int() },
              annotations: READ_ONLY_TOOL_ANNOTATIONS,
              async execute(input, ctx) {
                const res = await ctx.http!.fetchJson(
                  `https://www.tagesschau.de/api2u/news/?page=${input.page}`,
                  { schema },
                );
                return formatToolResult({
                  source: "tagesschau.de",
                  cached: res.cached,
                  retrievedAt: res.retrievedAt,
                  data: res.data,
                });
              },
            }),
          ],
        },
      ],
      config,
      { http },
    );

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);

    try {
      const rlResult = await mcpClient.callTool({ name: "de_news", arguments: { page: 999 } });
      expect(rlResult.isError).toBe(true);
      const payload = JSON.parse(
        (rlResult as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { error: { code: string; host: string; retryAfterSeconds: number } };
      expect(payload.error.code).toBe("RATE_LIMITED");
      expect(payload.error.host).toBe("www.tagesschau.de");
      expect(payload.error.retryAfterSeconds).toBe(72);

      vi.advanceTimersByTime(72_000);
      const recovered = await mcpClient.callTool({ name: "de_news", arguments: { page: 999 } });
      expect(recovered.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.all([mcpClient.close(), server.close()]);
    }
  });
});
