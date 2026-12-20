import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "../../src/core/cache.js";
import { DEFAULT_VERSION } from "../../src/core/http.js";
import type { Logger } from "../../src/core/logger.js";
import { HostRateLimiter } from "../../src/core/rate-limiter.js";
import {
  BUNDESTAG_DIP_DOCS_URL,
  LOBBYREGISTER_DOCS_URL,
  TANKERKOENIG_DOCS_URL,
} from "../../src/packs/keyed-optional/index.js";
import { SERVER_NAME, STATUS_RESOURCE_URI, type ServerStatusPayload } from "../../src/server.js";
import defaultWorker, { createWorkerHandler, type WorkerHandler } from "../../src/worker.js";
import tagesschauSearchFixture from "../fixtures/business-civic/tagesschau-search.json" with { type: "json" };
import feiertageBy2026Fixture from "../fixtures/geo-calendar/feiertage-by-2026.json" with { type: "json" };

const WORKER_ORIGIN = "https://mcp.example.dev";
const WORKER_MCP_URL = `${WORKER_ORIGIN}/mcp`;
const WORKER_HEALTHZ_URL = `${WORKER_ORIGIN}/healthz`;

const EXPECTED_CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Tankerkoenig-Api-Key, X-Bundestag-Dip-Api-Key, X-Lobbyregister-Api-Key, X-Mcp-Packs",
  "access-control-expose-headers": "Mcp-Session-Id",
};

const EXPECTED_DEFAULT_TOOLS = [
  "de_lookup_postcode",
  "de_geocode",
  "de_public_holidays",
  "de_school_holidays",
  "de_weather",
  "de_official_warnings",
  "de_river_levels",
  "de_air_quality",
  "de_food_recalls",
  "de_travel_advisory",
  "de_autobahn_status",
  "de_electricity_grid",
  "eu_exchange_rates",
  "eu_check_vat",
  "de_news",
  "de_politicians_votes",
] as const;

function expectCorsHeaders(headers: Headers): void {
  for (const [name, expected] of Object.entries(EXPECTED_CORS_HEADERS)) {
    expect(headers.get(name)).toBe(expected);
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createMockEdgeCache() {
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

function createSpyLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function parseToolPayload<T = Record<string, unknown>>(
  result: Awaited<ReturnType<Client["callTool"]>>,
): T {
  const content = "content" in result ? result.content : undefined;
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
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
  return JSON.parse(first.text) as T;
}

async function readStatusResource(
  client: Client,
): Promise<{ rawText: string; payload: ServerStatusPayload }> {
  const result = await client.readResource({ uri: STATUS_RESOURCE_URI });
  expect(result.contents).toHaveLength(1);
  const first = result.contents[0];
  if (!first || !("text" in first) || typeof first.text !== "string") {
    throw new Error("Expected de://status resource to return a text content block.");
  }
  return { rawText: first.text, payload: JSON.parse(first.text) as ServerStatusPayload };
}

async function withWorkerClient<T>(
  worker: WorkerHandler,
  run: (client: Client) => Promise<T>,
  options?: {
    url?: string;
    headers?: Record<string, string>;
    env?: Env;
    onResponse?: (response: Response) => void;
  },
): Promise<T> {
  const fetchAdapter: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input.href;
    const response = await worker.fetch(
      new Request(url, init as RequestInit | undefined),
      options?.env,
    );
    options?.onResponse?.(response);
    return response;
  };
  const transport = new StreamableHTTPClientTransport(new URL(options?.url ?? WORKER_MCP_URL), {
    fetch: fetchAdapter,
    ...(options?.headers !== undefined ? { requestInit: { headers: options.headers } } : {}),
  });
  const client = new Client({ name: "worker-integration-test-client", version: "0.1.0" });
  await client.connect(transport);
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

describe("Cloudflare Worker remote MCP server", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("routing, /healthz, CORS, and method guards", () => {
    it("serves GET /healthz with 200 JSON liveness payload and CORS headers", async () => {
      const response = await createWorkerHandler().fetch(new Request(WORKER_HEALTHZ_URL));

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        status: "ok",
        runtime: "cloudflare-workers",
        version: DEFAULT_VERSION,
        defaultTools: 16,
      });
    });

    it("honors version and docsUrl overrides on createWorkerHandler", async () => {
      const worker = createWorkerHandler({ version: "9.8.7", docsUrl: "https://example.dev/docs" });
      const response = await worker.fetch(new Request(WORKER_HEALTHZ_URL));

      expect(response.status).toBe(200);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        status: "ok",
        runtime: "cloudflare-workers",
        version: "9.8.7",
        defaultTools: 16,
      });
    });

    it("handles OPTIONS /healthz with 204 No Content and CORS headers", async () => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_HEALTHZ_URL, { method: "OPTIONS" }),
      );

      expect(response.status).toBe(204);
      expectCorsHeaders(response.headers);
      expect(await response.text()).toBe("");
    });

    it.each(["POST", "PUT", "DELETE", "PATCH"])(
      "returns 405 with Allow: GET, OPTIONS and CORS headers for %s /healthz",
      async (method) => {
        const response = await createWorkerHandler().fetch(
          new Request(WORKER_HEALTHZ_URL, { method }),
        );

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, OPTIONS");
        expect(response.headers.get("content-type")).toContain("application/json");
        expectCorsHeaders(response.headers);
        expect(await response.json()).toEqual({ error: "Method Not Allowed" });
      },
    );

    it("handles OPTIONS /mcp with 204 No Content and the full CORS header contract", async () => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_MCP_URL, { method: "OPTIONS" }),
      );

      expect(response.status).toBe(204);
      expectCorsHeaders(response.headers);
      expect(await response.text()).toBe("");
    });

    it.each(["GET", "DELETE", "PUT", "PATCH"])(
      "returns 405 with Allow: POST, OPTIONS, CORS headers, and stateless JSON-RPC error for %s /mcp",
      async (method) => {
        const response = await createWorkerHandler().fetch(new Request(WORKER_MCP_URL, { method }));

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("POST, OPTIONS");
        expect(response.headers.get("content-type")).toContain("application/json");
        expectCorsHeaders(response.headers);
        expect(await response.json()).toEqual({
          jsonrpc: "2.0",
          error: {
            code: -32000,
            message:
              "Method not allowed: server runs in stateless Streamable HTTP mode. Use POST /mcp.",
          },
          id: null,
        });
      },
    );

    it("returns 404 JSON { error: 'Not Found' } with CORS headers on unrecognized paths", async () => {
      const response = await createWorkerHandler().fetch(
        new Request(`${WORKER_ORIGIN}/unknown-path`),
      );

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({ error: "Not Found" });
    });

    it("returns 400 JSON with CORS headers on unparseable request URLs", async () => {
      const malformedRequest = {
        url: "http://[::1",
        method: "GET",
        headers: new Headers(),
      } as unknown as Request;
      const response = await createWorkerHandler().fetch(malformedRequest);

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toContain("application/json");
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({ error: "Invalid request URL" });
    });

    it("exposes a working default Worker export for /healthz", async () => {
      const response = await defaultWorker.fetch(new Request(WORKER_HEALTHZ_URL));

      expect(response.status).toBe(200);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        status: "ok",
        runtime: "cloudflare-workers",
        version: DEFAULT_VERSION,
        defaultTools: 16,
      });
    });
  });

  describe("stateless zero-key MCP endpoint (/mcp)", () => {
    it("exposes strictly the 16 zero-key tools and de://status availableWithKey metadata over Streamable HTTP", async () => {
      const seenResponses: Response[] = [];
      await withWorkerClient(
        createWorkerHandler({ edgeCache: null }),
        async (client) => {
          expect(client.getServerVersion()).toEqual({
            name: SERVER_NAME,
            version: DEFAULT_VERSION,
          });

          const { tools } = await client.listTools();
          expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_DEFAULT_TOOLS]);
          for (const tool of tools) {
            expect(tool.annotations).toEqual({
              readOnlyHint: true,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: true,
            });
          }

          const { payload } = await readStatusResource(client);
          expect(payload).toMatchObject({
            name: SERVER_NAME,
            version: DEFAULT_VERSION,
            activePacks: ["geo", "weather", "mobility", "business", "civic"],
            skippedPacks: ["keyed"],
            toolCount: 16,
            registeredTools: [...EXPECTED_DEFAULT_TOOLS],
            availableWithKey: [
              {
                tool: "de_fuel_prices",
                headerName: "X-Tankerkoenig-Api-Key",
                envVar: "TANKERKOENIG_API_KEY",
                docsUrl: TANKERKOENIG_DOCS_URL,
              },
              {
                tool: "de_bundestag_bills",
                headerName: "X-Bundestag-Dip-Api-Key",
                envVar: "BUNDESTAG_DIP_API_KEY",
                docsUrl: BUNDESTAG_DIP_DOCS_URL,
              },
              {
                tool: "de_lobbyregister",
                headerName: "X-Lobbyregister-Api-Key",
                envVar: "LOBBYREGISTER_API_KEY",
                docsUrl: LOBBYREGISTER_DOCS_URL,
              },
            ],
          });
        },
        { onResponse: (res) => seenResponses.push(res) },
      );

      expect(seenResponses.length).toBeGreaterThan(0);
      for (const res of seenResponses) {
        expectCorsHeaders(res.headers);
      }
    });

    it("never forwards Worker env secrets into MCP server configuration", async () => {
      const envWithSecrets = {
        TANKERKOENIG_API_KEY: "should-never-unlock-tk",
        BUNDESTAG_DIP_API_KEY: "should-never-unlock-dip",
        LOBBYREGISTER_API_KEY: "should-never-unlock-lobby",
      } as unknown as Env;

      await withWorkerClient(
        createWorkerHandler({ edgeCache: null }),
        async (client) => {
          const { tools } = await client.listTools();
          expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_DEFAULT_TOOLS]);

          const { rawText, payload } = await readStatusResource(client);
          expect(payload.toolCount).toBe(16);
          expect(payload.availableWithKey).toHaveLength(3);
          expect(rawText).not.toContain("should-never-unlock-");
        },
        { env: envWithSecrets },
      );
    });

    it("executes a zero-key tool over stateless Streamable HTTP and returns compact source-attributed JSON", async () => {
      const fixedNow = Date.parse("2026-03-15T10:00:00.000Z");
      const upstreamFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(feiertageBy2026Fixture));
      vi.stubGlobal("fetch", upstreamFetch);

      await withWorkerClient(
        createWorkerHandler({ edgeCache: null, now: () => fixedNow }),
        async (client) => {
          const result = await client.callTool({
            name: "de_public_holidays",
            arguments: { year: 2026, state: "BY" },
          });
          expect(result.isError).toBeUndefined();

          const payload = parseToolPayload<{
            source: string;
            retrievedAt: string;
            cached: boolean;
            data: { year: number; state: string; count: number; holidays: Array<{ name: string }> };
          }>(result);
          expect(payload.source).toBe("feiertage-api.de");
          expect(payload.retrievedAt).toBe("2026-03-15T10:00:00.000Z");
          expect(payload.cached).toBe(false);
          expect(payload.data.count).toBe(6);
          expect(payload.data.holidays[0]?.name).toBe("Neujahrstag");
          expect(upstreamFetch).toHaveBeenCalledTimes(1);
        },
      );
    });

    it("merges CORS headers onto transport-generated error responses on POST /mcp", async () => {
      const response = await createWorkerHandler({ edgeCache: null }).fetch(
        new Request(WORKER_MCP_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );

      expect(response.status).toBe(406);
      expectCorsHeaders(response.headers);
    });

    it("serves default zero-key MCP tools/list through the default Worker export", async () => {
      await withWorkerClient(defaultWorker, async (client) => {
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_DEFAULT_TOOLS]);
      });
    });

    it("closes both transport and McpServer on normal completion and when handling throws", async () => {
      const transportCloseSpy = vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "close",
      );
      const serverCloseSpy = vi.spyOn(McpServer.prototype, "close");
      const logger = createSpyLogger();
      const worker = createWorkerHandler({ edgeCache: null, logger });

      const makePost = (id: number) =>
        new Request(WORKER_MCP_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }),
        });

      const okResponse = await worker.fetch(makePost(1));
      expect(okResponse.status).toBe(200);
      expectCorsHeaders(okResponse.headers);
      expect(transportCloseSpy).toHaveBeenCalledTimes(1);
      expect(serverCloseSpy).toHaveBeenCalledTimes(1);

      vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "handleRequest",
      ).mockRejectedValueOnce(new Error("transport boom"));

      const errorResponse = await worker.fetch(makePost(2));
      expect(errorResponse.status).toBe(500);
      expectCorsHeaders(errorResponse.headers);
      expect(await errorResponse.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
      expect(logger.error).toHaveBeenCalledWith(
        "Unhandled error while serving /mcp request",
        expect.objectContaining({ error: expect.stringContaining("transport boom") }),
      );
      expect(transportCloseSpy).toHaveBeenCalledTimes(2);
      expect(serverCloseSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe("two-tier edge caching and isolate-shared upstream rate limiting", () => {
    it("populates edgeCache with Cache-Control max-age and hydrates a second cold-start Worker instance with remaining TTL", async () => {
      let currentNow = Date.parse("2026-03-15T10:00:00.000Z");
      const mockEdge = createMockEdgeCache();
      const upstreamFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(feiertageBy2026Fixture));
      vi.stubGlobal("fetch", upstreamFetch);

      const firstWorker = createWorkerHandler({ edgeCache: mockEdge.cache, now: () => currentNow });
      await withWorkerClient(firstWorker, async (client) => {
        const res = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(parseToolPayload<{ cached: boolean; retrievedAt: string }>(res)).toMatchObject({
          cached: false,
          retrievedAt: "2026-03-15T10:00:00.000Z",
        });
      });

      expect(upstreamFetch).toHaveBeenCalledTimes(1);
      expect(mockEdge.put).toHaveBeenCalledTimes(1);
      const cachedEdgeRequest = mockEdge.put.mock.calls[0]?.[0];
      expect(mockEdge.getStored(cachedEdgeRequest!.url)?.headers.get("cache-control")).toBe(
        "public, max-age=86400",
      );

      // Advance 60s and spin up a fresh cold-start Worker sharing only edgeCache
      currentNow += 60_000;
      const coldStartWorker = createWorkerHandler({
        edgeCache: mockEdge.cache,
        now: () => currentNow,
      });
      await withWorkerClient(coldStartWorker, async (client) => {
        const second = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(parseToolPayload<{ cached: boolean; retrievedAt: string }>(second)).toMatchObject({
          cached: true,
          retrievedAt: "2026-03-15T10:00:00.000Z",
        });
        expect(upstreamFetch).toHaveBeenCalledTimes(1);

        // Next call in the cold-start isolate hits hydrated L1 without re-querying edgeCache
        const matchesAfterHydration = mockEdge.match.mock.calls.length;
        const third = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(parseToolPayload<{ cached: boolean }>(third).cached).toBe(true);
        expect(mockEdge.match).toHaveBeenCalledTimes(matchesAfterHydration);

        // Advancing past the original 86,400s TTL expires the hydrated L1 entry
        currentNow += 86_340_000;
        upstreamFetch.mockResolvedValueOnce(jsonResponse(feiertageBy2026Fixture));
        const expired = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(parseToolPayload<{ cached: boolean }>(expired).cached).toBe(false);
        expect(upstreamFetch).toHaveBeenCalledTimes(2);
      });
    });

    it("automatically resolves global caches.default when edgeCache option is omitted", async () => {
      const mockEdge = createMockEdgeCache();
      vi.stubGlobal("caches", { default: mockEdge.cache });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(feiertageBy2026Fixture)),
      );

      const worker = createWorkerHandler({ now: () => Date.parse("2026-03-15T10:00:00.000Z") });
      await withWorkerClient(worker, async (client) => {
        const res = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(res.isError).toBeUndefined();
      });

      expect(mockEdge.match).toHaveBeenCalledTimes(1);
      expect(mockEdge.put).toHaveBeenCalledTimes(1);
    });

    it("shares the isolate L1 TtlLruCache across separate stateless /mcp requests", async () => {
      const fixedNow = Date.parse("2026-03-15T10:00:00.000Z");
      const sharedCache = new TtlLruCache<CachedJsonEnvelope>({
        maxEntries: 32,
        now: () => fixedNow,
      });
      const upstreamFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(feiertageBy2026Fixture));
      vi.stubGlobal("fetch", upstreamFetch);

      const worker = createWorkerHandler({
        cache: sharedCache,
        edgeCache: null,
        now: () => fixedNow,
      });
      await withWorkerClient(worker, async (client) => {
        const first = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(parseToolPayload<{ cached: boolean }>(first).cached).toBe(false);
      });

      await withWorkerClient(worker, async (client) => {
        const second = await client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        });
        expect(parseToolPayload<{ cached: boolean }>(second).cached).toBe(true);
        expect(upstreamFetch).toHaveBeenCalledTimes(1);

        const { payload } = await readStatusResource(client);
        expect(payload.cache).toEqual({ size: 1, maxEntries: 32, hits: 1, misses: 1 });
      });
    });

    it("shares the isolate HostRateLimiter across separate stateless /mcp requests (www.tagesschau.de <= 50/hr)", async () => {
      const fixedNow = Date.parse("2026-12-18T12:00:00.000Z");
      const upstreamFetch = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => jsonResponse(tagesschauSearchFixture));
      vi.stubGlobal("fetch", upstreamFetch);

      const rateLimiter = new HostRateLimiter({ now: () => fixedNow });
      for (let i = 0; i < 49; i += 1) {
        rateLimiter.consume("www.tagesschau.de");
      }

      const worker = createWorkerHandler({
        rateLimiter,
        edgeCache: null,
        now: () => fixedNow,
        logger: createSpyLogger(),
      });

      await withWorkerClient(worker, async (client) => {
        const ok = await client.callTool({
          name: "de_news",
          arguments: { mode: "search", query: "Bundestag" },
        });
        expect(ok.isError).toBeUndefined();
        expect(upstreamFetch).toHaveBeenCalledTimes(1);
      });

      await withWorkerClient(worker, async (client) => {
        const limited = await client.callTool({
          name: "de_news",
          arguments: { mode: "search", query: "Haushalt" },
        });
        expect(limited.isError).toBe(true);
        expect(
          parseToolPayload<{ error: { code: string; host: string; retryAfterSeconds: number } }>(
            limited,
          ).error,
        ).toMatchObject({
          code: "RATE_LIMITED",
          host: "www.tagesschau.de",
          retryAfterSeconds: 72,
        });
        expect(upstreamFetch).toHaveBeenCalledTimes(1);
      });
    });
  });
});
