import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope } from "../../src/core/cache.js";
import { KEY_HEADERS } from "../../src/core/config.js";
import { DEFAULT_VERSION } from "../../src/core/http.js";
import { HostRateLimiter } from "../../src/core/rate-limiter.js";
import {
  BUNDESTAG_DIP_DOCS_URL,
  LOBBYREGISTER_DOCS_URL,
  TANKERKOENIG_DOCS_URL,
} from "../../src/packs/keyed-optional/index.js";
import { SERVER_NAME } from "../../src/server.js";
import defaultWorker, { createWorkerHandler, type WorkerHandler } from "../../src/worker.js";
import tagesschauSearchFixture from "../fixtures/business-civic/tagesschau-search.json" with { type: "json" };
import feiertageBy2026Fixture from "../fixtures/geo-calendar/feiertage-by-2026.json" with { type: "json" };
import tankerkoenigListE10Fixture from "../fixtures/keyed-optional/tankerkoenig-list-e10.json" with { type: "json" };
import {
  createMockEdgeCache,
  createSpyLogger,
  expectCorsHeaders,
  getToolText,
  jsonResponse,
  parseToolPayload,
  readStatusResource,
} from "../helpers/web-test-helpers.js";

const WORKER_ORIGIN = "https://mcp.example.dev";
const WORKER_MCP_URL = `${WORKER_ORIGIN}/mcp`;
const WORKER_HEALTHZ_URL = `${WORKER_ORIGIN}/healthz`;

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

const EXPECTED_GEO_MOBILITY_TOOLS = [
  "de_lookup_postcode",
  "de_geocode",
  "de_public_holidays",
  "de_school_holidays",
  "de_autobahn_status",
  "de_electricity_grid",
] as const;

function makeToolsListPost(
  url: string = WORKER_MCP_URL,
  extraHeaders?: Record<string, string>,
): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

async function listToolNames(
  worker: WorkerHandler,
  options?: { url?: string; headers?: Record<string, string>; env?: Env },
): Promise<string[]> {
  return withWorkerClient(
    worker,
    async (client) => (await client.listTools()).tools.map((tool) => tool.name),
    options,
  );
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

    it("honors version override on createWorkerHandler across /healthz and /mcp", async () => {
      const worker = createWorkerHandler({ version: "9.8.7", edgeCache: null });
      const response = await worker.fetch(new Request(WORKER_HEALTHZ_URL));

      expect(response.status).toBe(200);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        status: "ok",
        runtime: "cloudflare-workers",
        version: "9.8.7",
        defaultTools: 16,
      });

      await withWorkerClient(worker, async (client) => {
        expect(client.getServerVersion()).toEqual({
          name: SERVER_NAME,
          version: "9.8.7",
        });
        const { payload } = await readStatusResource(client);
        expect(payload.version).toBe("9.8.7");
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

    it("never forwards Worker env secrets or DE_MCP_PACKS into MCP server configuration", async () => {
      const envWithSecrets = {
        DE_MCP_PACKS: "geo",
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

    it("redacts sensitive query params and headers before logging unhandled /mcp errors to custom loggers", async () => {
      const logger = createSpyLogger();
      const worker = createWorkerHandler({ edgeCache: null, logger });

      vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "handleRequest",
      ).mockRejectedValueOnce(
        new Error(
          "Upstream failed for https://api.example.de/v1?apikey=secret-query-123 with Authorization: Bearer secret-bearer-456 and X-Tankerkoenig-Api-Key: secret-tk-789",
        ),
      );

      const response = await worker.fetch(
        new Request(WORKER_MCP_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );

      expect(response.status).toBe(500);
      expect(logger.error).toHaveBeenCalledTimes(1);
      const loggedMeta = vi.mocked(logger.error).mock.calls[0]?.[1];
      const loggedError = String(loggedMeta?.error ?? "");
      expect(loggedError).toContain("[REDACTED]");
      expect(loggedError).not.toContain("secret-query-123");
      expect(loggedError).not.toContain("secret-bearer-456");
      expect(loggedError).not.toContain("secret-tk-789");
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

  describe("per-request pack filtering (?packs= and X-Mcp-Packs)", () => {
    it.each([
      ["?packs=geo,mobility query parameter", `${WORKER_MCP_URL}?packs=geo,mobility`, undefined],
      ["X-Mcp-Packs: geo,mobility header", WORKER_MCP_URL, { "X-Mcp-Packs": "geo,mobility" }],
    ])(
      "registers strictly the 6 tools from geo and mobility via %s without affecting /healthz or subsequent requests",
      async (_label, url, headers) => {
        const worker = createWorkerHandler({ edgeCache: null });

        await withWorkerClient(
          worker,
          async (client) => {
            const { tools } = await client.listTools();
            expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_GEO_MOBILITY_TOOLS]);

            const { payload } = await readStatusResource(client);
            expect(payload.activePacks).toEqual(["geo", "mobility"]);
            expect(payload.skippedPacks).toEqual(["weather", "business", "civic", "keyed"]);
            expect(payload.toolCount).toBe(6);
            expect(payload.registeredTools).toEqual([...EXPECTED_GEO_MOBILITY_TOOLS]);
          },
          { url, ...(headers !== undefined ? { headers } : {}) },
        );

        const healthz = await worker.fetch(new Request(WORKER_HEALTHZ_URL));
        expect(healthz.status).toBe(200);
        expect(await healthz.json()).toMatchObject({ status: "ok", defaultTools: 16 });
        expect(await listToolNames(worker)).toEqual([...EXPECTED_DEFAULT_TOOLS]);
      },
    );

    it("gives ?packs= precedence over X-Mcp-Packs when both are provided", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const names = await listToolNames(worker, {
        url: `${WORKER_MCP_URL}?packs=geo,mobility`,
        headers: { "X-Mcp-Packs": "weather" },
      });
      expect(names).toEqual([...EXPECTED_GEO_MOBILITY_TOOLS]);
    });

    it.each([
      ["invalid ?packs= query", `${WORKER_MCP_URL}?packs=geo,bogus`, undefined],
      ["empty ?packs= query", `${WORKER_MCP_URL}?packs=`, undefined],
      [
        "empty ?packs= query overriding valid X-Mcp-Packs",
        `${WORKER_MCP_URL}?packs=`,
        { "X-Mcp-Packs": "geo" },
      ],
      ["invalid X-Mcp-Packs header", WORKER_MCP_URL, { "X-Mcp-Packs": "geo,bogus" }],
      ["empty X-Mcp-Packs header", WORKER_MCP_URL, { "X-Mcp-Packs": "" }],
      ["whitespace-only X-Mcp-Packs header", WORKER_MCP_URL, { "X-Mcp-Packs": "   " }],
    ])(
      "returns 400 JSON-RPC 2.0 validation error with full CORS headers on %s without affecting other callers",
      async (_label, url, extraHeaders) => {
        const worker = createWorkerHandler({ edgeCache: null });
        const response = await worker.fetch(makeToolsListPost(url, extraHeaders));

        expect(response.status).toBe(400);
        expect(response.headers.get("content-type")).toContain("application/json");
        expectCorsHeaders(response.headers);
        const payload = (await response.json()) as {
          jsonrpc: string;
          error: { code: number; message: string };
          id: null;
        };
        expect(payload).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32602 } });
        expect(payload.error.message).toMatch(/pack/i);
        expect(await listToolNames(worker)).toHaveLength(16);
      },
    );

    it("keeps keyed tools excluded when ?packs= omits the keyed pack even if X-*-Api-Key is supplied", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const secret = "tk-filtered-out-secret-123";

      await withWorkerClient(
        worker,
        async (client) => {
          expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
            ...EXPECTED_GEO_MOBILITY_TOOLS,
          ]);
          const { rawText, payload } = await readStatusResource(client);
          expect(payload.toolCount).toBe(6);
          expect(payload.activePacks).toEqual(["geo", "mobility"]);
          expect(payload.availableWithKey).toEqual([]);
          expect(rawText).not.toContain(secret);
        },
        {
          url: `${WORKER_MCP_URL}?packs=geo,mobility`,
          headers: { [KEY_HEADERS.tankerkoenig]: secret },
        },
      );
    });
  });

  describe("per-request X-*-Api-Key unlocking", () => {
    it.each([
      [
        KEY_HEADERS.tankerkoenig,
        "x-tankerkoenig-api-key",
        "de_fuel_prices",
        ["de_bundestag_bills", "de_lobbyregister"],
        "tk-worker-key-1",
      ],
      [
        KEY_HEADERS.bundestagDip,
        "X-BUNDESTAG-DIP-API-KEY",
        "de_bundestag_bills",
        ["de_fuel_prices", "de_lobbyregister"],
        "dip-worker-key-2",
      ],
      [
        KEY_HEADERS.lobbyregister,
        "x-Lobbyregister-Api-Key",
        "de_lobbyregister",
        ["de_fuel_prices", "de_bundestag_bills"],
        "lobby-worker-key-3",
      ],
    ])(
      "unlocks strictly %s (%s) -> %s (17 tools) and updates de://status availableWithKey without leaking the key",
      async (_canonicalHeader, variedCaseHeader, expectedTool, remainingLocked, secret) => {
        const worker = createWorkerHandler({ edgeCache: null });

        await withWorkerClient(
          worker,
          async (client) => {
            const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
            expect(toolNames).toHaveLength(17);
            expect(toolNames).toContain(expectedTool);
            for (const locked of remainingLocked) {
              expect(toolNames).not.toContain(locked);
            }

            const { rawText, payload } = await readStatusResource(client);
            expect(payload.toolCount).toBe(17);
            expect(payload.activePacks).toContain("keyed");
            expect(payload.skippedPacks).toEqual([]);
            expect(payload.availableWithKey.map((item) => item.tool)).toEqual(remainingLocked);
            expect(rawText).not.toContain(secret);
          },
          { headers: { [variedCaseHeader]: secret } },
        );
      },
    );

    it("unlocks all 19 tools with an empty availableWithKey array when all three X-*-Api-Key headers are provided", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const secrets = {
        tk: "tk-all-three-secret-1",
        dip: "dip-all-three-secret-2",
        lobby: "lobby-all-three-secret-3",
      };

      await withWorkerClient(
        worker,
        async (client) => {
          expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
            ...EXPECTED_DEFAULT_TOOLS,
            "de_fuel_prices",
            "de_bundestag_bills",
            "de_lobbyregister",
          ]);
          const { rawText, payload } = await readStatusResource(client);
          expect(payload.toolCount).toBe(19);
          expect(payload.activePacks).toEqual([
            "geo",
            "weather",
            "mobility",
            "business",
            "civic",
            "keyed",
          ]);
          expect(payload.skippedPacks).toEqual([]);
          expect(payload.availableWithKey).toEqual([]);
          expect(rawText).not.toContain(secrets.tk);
          expect(rawText).not.toContain(secrets.dip);
          expect(rawText).not.toContain(secrets.lobby);
        },
        {
          headers: {
            [KEY_HEADERS.tankerkoenig]: secrets.tk,
            [KEY_HEADERS.bundestagDip]: secrets.dip,
            [KEY_HEADERS.lobbyregister]: secrets.lobby,
          },
        },
      );
    });

    it("ignores blank or whitespace-only X-*-Api-Key headers and keeps keyed tools locked", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const names = await listToolNames(worker, {
        headers: {
          [KEY_HEADERS.tankerkoenig]: "   ",
          [KEY_HEADERS.bundestagDip]: "",
          [KEY_HEADERS.lobbyregister]: "\t",
        },
      });
      expect(names).toEqual([...EXPECTED_DEFAULT_TOOLS]);
    });
  });

  describe("secret redaction and cross-user isolation", () => {
    it.each([
      [
        "lowercase secret echoed via ?packs=",
        (secret: string) => `${WORKER_MCP_URL}?packs=${encodeURIComponent(secret)}`,
        (secret: string) => ({ [KEY_HEADERS.tankerkoenig]: secret }),
        "tk-validation-secret-999",
      ],
      [
        "mixed-case secret echoed via ?packs=",
        (secret: string) => `${WORKER_MCP_URL}?packs=${encodeURIComponent(secret)}`,
        (secret: string) => ({ [KEY_HEADERS.bundestagDip]: secret }),
        "Dip-MixedCase-Secret-777",
      ],
      [
        "secret echoed via X-Mcp-Packs header",
        () => WORKER_MCP_URL,
        (secret: string) => ({
          "X-Mcp-Packs": secret,
          [KEY_HEADERS.lobbyregister]: secret,
        }),
        "lobby-header-secret-555",
      ],
    ])(
      "redacts caller API key values from 400 ConfigValidationError responses (%s)",
      async (_label, buildUrl, buildHeaders, secret) => {
        const worker = createWorkerHandler({ edgeCache: null });
        const response = await worker.fetch(makeToolsListPost(buildUrl(secret), buildHeaders(secret)));

        expect(response.status).toBe(400);
        expectCorsHeaders(response.headers);
        const bodyText = await response.text();
        expect(bodyText.toLowerCase()).not.toContain(secret.toLowerCase());
        expect(bodyText).toContain("[REDACTED]");
      },
    );

    it("redacts raw caller X-*-Api-Key header values from unexpected 500 logs on custom loggers", async () => {
      const secrets = [
        "raw-tk-secret-token-alpha",
        "raw-dip-secret-token-beta",
        "raw-lobby-secret-token-gamma",
      ] as const;
      const customLogger = createSpyLogger();
      vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "handleRequest",
      ).mockRejectedValueOnce(new Error(`Unexpected failure involving ${secrets.join(", ")}`));

      const response = await createWorkerHandler({
        edgeCache: null,
        logger: customLogger,
      }).fetch(
        makeToolsListPost(WORKER_MCP_URL, {
          [KEY_HEADERS.tankerkoenig]: secrets[0],
          [KEY_HEADERS.bundestagDip]: secrets[1],
          [KEY_HEADERS.lobbyregister]: secrets[2],
        }),
      );

      expect(response.status).toBe(500);
      expectCorsHeaders(response.headers);
      const body = await response.text();
      const logged = JSON.stringify(vi.mocked(customLogger.error).mock.calls);
      expect(logged).toContain("[REDACTED]");
      for (const secret of secrets) {
        expect(body).not.toContain(secret);
        expect(logged).not.toContain(secret);
      }
    });

    it("redacts raw caller X-*-Api-Key header values from unexpected 500 logs on default stderr logger", async () => {
      const secrets = [
        "raw-tk-stderr-token-alpha",
        "raw-dip-stderr-token-beta",
        "raw-lobby-stderr-token-gamma",
      ] as const;
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "handleRequest",
      ).mockRejectedValueOnce(new Error(`Unexpected failure involving ${secrets.join(", ")}`));

      const response = await createWorkerHandler({ edgeCache: null }).fetch(
        makeToolsListPost(WORKER_MCP_URL, {
          [KEY_HEADERS.tankerkoenig]: secrets[0],
          [KEY_HEADERS.bundestagDip]: secrets[1],
          [KEY_HEADERS.lobbyregister]: secrets[2],
        }),
      );

      expect(response.status).toBe(500);
      const loggedStderr = stderrSpy.mock.calls.flat().join(" ");
      expect(loggedStderr).toContain("[REDACTED]");
      for (const secret of secrets) {
        expect(loggedStderr).not.toContain(secret);
      }
    });

    it("keeps concurrent and subsequent unauthenticated callers at strictly 16 tools while other callers send X-*-Api-Key headers", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const [authedNames, unauthedNames] = await Promise.all([
        listToolNames(worker, {
          headers: {
            [KEY_HEADERS.tankerkoenig]: "tk-concurrent-secret",
            [KEY_HEADERS.bundestagDip]: "dip-concurrent-secret",
            [KEY_HEADERS.lobbyregister]: "lobby-concurrent-secret",
          },
        }),
        listToolNames(worker),
      ]);

      expect(authedNames).toHaveLength(19);
      expect(unauthedNames).toEqual([...EXPECTED_DEFAULT_TOOLS]);
      expect(await listToolNames(worker)).toEqual([...EXPECTED_DEFAULT_TOOLS]);
    });

    it("isolates keyed de_fuel_prices cache entries by API key fingerprint, redacts upstream errors, and never touches edgeCache", async () => {
      const fixedNow = Date.parse("2026-03-15T10:00:00.000Z");
      const mockEdge = createMockEdgeCache();
      const logger = createSpyLogger();
      const keyAlpha = "tk-worker-alpha-secret-111";
      const keyBetaInvalid = "tk-worker-beta-invalid-222";
      const keyGamma = "tk-worker-gamma-valid-333";

      const upstreamFetch = vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes(keyAlpha) || url.includes(keyGamma)) {
          return jsonResponse(tankerkoenigListE10Fixture);
        }
        return new Response(`Unauthorized for ${keyBetaInvalid}`, { status: 401 });
      });
      vi.stubGlobal("fetch", upstreamFetch);

      const worker = createWorkerHandler({ edgeCache: mockEdge.cache, now: () => fixedNow, logger });
      const queryArgs = { lat: 52.52, lon: 13.405, radiusKm: 5, fuelType: "e10" };
      const callFuelPrices = (apiKey: string) =>
        withWorkerClient(
          worker,
          (client) => client.callTool({ name: "de_fuel_prices", arguments: queryArgs }),
          { headers: { [KEY_HEADERS.tankerkoenig]: apiKey } },
        );

      const alphaFirst = await callFuelPrices(keyAlpha);
      expect(alphaFirst.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(alphaFirst).cached).toBe(false);

      // Caller Alpha hits its own SHA-256-fingerprinted isolate L1 cache on a new stateless request
      const alphaSecond = await callFuelPrices(keyAlpha);
      expect(alphaSecond.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(alphaSecond).cached).toBe(true);

      // Caller Beta with an invalid key MUST miss Alpha's cache and get a redacted auth error
      const betaResult = await callFuelPrices(keyBetaInvalid);
      expect(betaResult.isError).toBe(true);
      const betaText = getToolText(betaResult);
      expect(betaText).not.toContain(keyBetaInvalid);
      expect(betaText).not.toContain(keyAlpha);
      expect(parseToolPayload<{ error: { code: string } }>(betaResult).error.code).toBe(
        "UPSTREAM_AUTH_ERROR",
      );

      // Caller Gamma with a different valid key MUST also miss Alpha's cache
      const gammaResult = await callFuelPrices(keyGamma);
      expect(gammaResult.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(gammaResult).cached).toBe(false);

      // Subsequent unauthenticated caller still sees strictly 16 tools
      expect(await listToolNames(worker)).toEqual([...EXPECTED_DEFAULT_TOOLS]);

      expect(upstreamFetch).toHaveBeenCalledTimes(3);
      expect(mockEdge.match).not.toHaveBeenCalled();
      expect(mockEdge.put).not.toHaveBeenCalled();

      const allLogs = JSON.stringify([
        ...vi.mocked(logger.debug).mock.calls,
        ...vi.mocked(logger.info).mock.calls,
        ...vi.mocked(logger.warn).mock.calls,
        ...vi.mocked(logger.error).mock.calls,
      ]);
      expect(allLogs).not.toContain(keyAlpha);
      expect(allLogs).not.toContain(keyBetaInvalid);
      expect(allLogs).not.toContain(keyGamma);
    });
  });
});
