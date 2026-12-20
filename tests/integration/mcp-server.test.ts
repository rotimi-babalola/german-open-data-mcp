import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CACHE_MAX_ENTRIES,
  TtlLruCache,
  type CachedJsonEnvelope,
} from "../../src/core/cache.js";
import { parseCliConfig, resolveRequestConfig, type ServerConfig } from "../../src/core/config.js";
import { DEFAULT_VERSION, type HttpClient } from "../../src/core/http.js";
import type { Logger } from "../../src/core/logger.js";
import { HostRateLimiter } from "../../src/core/rate-limiter.js";
import { geoCalendarPack } from "../../src/packs/geo-calendar/index.js";
import {
  BUNDESTAG_DIP_DOCS_URL,
  LOBBYREGISTER_DOCS_URL,
  TANKERKOENIG_DOCS_URL,
} from "../../src/packs/keyed-optional/index.js";
import {
  ALL_TOOL_PACKS,
  SERVER_NAME,
  STATUS_RESOURCE_URI,
  assembleMcpServer,
  createMcpServer,
  type CreateMcpServerOptions,
  type ServerStatusPayload,
} from "../../src/server.js";
import {
  createMockEdgeCache,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../helpers/mcp-tool-harness.js";

const EXPECTED_DEFAULT_TOOLS = [
  // geo (4)
  "de_lookup_postcode",
  "de_geocode",
  "de_public_holidays",
  "de_school_holidays",
  // weather (6)
  "de_weather",
  "de_official_warnings",
  "de_river_levels",
  "de_air_quality",
  "de_food_recalls",
  "de_travel_advisory",
  // mobility (2)
  "de_autobahn_status",
  "de_electricity_grid",
  // business (2)
  "eu_exchange_rates",
  "eu_check_vat",
  // civic (2)
  "de_news",
  "de_politicians_votes",
] as const;

function defaultConfig(env: Readonly<Record<string, string | undefined>> = {}): ServerConfig {
  const parsed = parseCliConfig([], env);
  if (parsed.action !== "run") {
    throw new Error(`Expected run config, got ${parsed.action}`);
  }
  return parsed.config;
}

async function connectClient(config: ServerConfig, options?: CreateMcpServerOptions) {
  const server = createMcpServer(config, { edgeCache: null, ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mcp-server-integration-test", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    server,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

async function readStatusResource(client: Client): Promise<{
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

describe("MCP server assembly and protocol integration (InMemoryTransport)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("registers exactly 16 zero-key tools in canonical pack order with read-only annotations by default", async () => {
    expect(Object.isFrozen(ALL_TOOL_PACKS)).toBe(true);
    expect(ALL_TOOL_PACKS.map((pack) => pack.id)).toEqual([
      "geo",
      "weather",
      "mobility",
      "business",
      "civic",
      "keyed",
    ]);

    const assembled = assembleMcpServer(defaultConfig(), { edgeCache: null });
    expect(assembled.version).toBe(DEFAULT_VERSION);
    expect(assembled.summary.activePacks).toEqual([
      "geo",
      "weather",
      "mobility",
      "business",
      "civic",
    ]);
    expect(assembled.summary.skippedPacks).toEqual(["keyed"]);
    expect(assembled.summary.registeredTools).toEqual([...EXPECTED_DEFAULT_TOOLS]);

    const { client, close } = await connectClient(defaultConfig());
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(16);
      expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_DEFAULT_TOOLS]);

      for (const tool of tools) {
        expect(tool.annotations).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        });
      }

      expect(client.getServerVersion()).toEqual({
        name: SERVER_NAME,
        version: DEFAULT_VERSION,
      });
    } finally {
      await close();
    }
  });

  it("exposes de://status via resources/list and returns live JSON status with availableWithKey metadata", async () => {
    const { client, close } = await connectClient(defaultConfig());
    try {
      const { resources } = await client.listResources();
      expect(resources).toHaveLength(1);
      expect(resources[0]).toMatchObject({
        uri: STATUS_RESOURCE_URI,
        mimeType: "application/json",
      });

      const status = await readStatusResource(client);
      expect(status.uri).toBe(STATUS_RESOURCE_URI);
      expect(status.mimeType).toBe("application/json");
      expect(status.payload).toEqual({
        name: SERVER_NAME,
        version: DEFAULT_VERSION,
        activePacks: ["geo", "weather", "mobility", "business", "civic"],
        skippedPacks: ["keyed"],
        toolCount: 16,
        registeredTools: [...EXPECTED_DEFAULT_TOOLS],
        cache: {
          size: 0,
          maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
          hits: 0,
          misses: 0,
        },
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
    } finally {
      await close();
    }
  });

  it("reports cache: null in de://status when a custom minimal HttpClient without getCacheStats is injected", async () => {
    const minimalHttp: HttpClient = {
      fetchJson: vi.fn(),
    };
    const { client, close } = await connectClient(defaultConfig(), { http: minimalHttp });
    try {
      const { payload } = await readStatusResource(client);
      expect(payload.cache).toBeNull();
      expect(payload.toolCount).toBe(16);
    } finally {
      await close();
    }
  });

  it("filters packs to geo,mobility (6 tools) and keeps keyed tools unregistered even when API keys are configured", async () => {
    const parsed = parseCliConfig(["--packs", "geo,mobility"], {
      TANKERKOENIG_API_KEY: "tk-filtered-secret",
      BUNDESTAG_DIP_API_KEY: "dip-filtered-secret",
      LOBBYREGISTER_API_KEY: "lobby-filtered-secret",
    });
    expect(parsed.action).toBe("run");
    if (parsed.action !== "run") {
      throw new Error("Expected run action");
    }

    const { client, close } = await connectClient(parsed.config);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(6);
      expect(tools.map((tool) => tool.name)).toEqual([
        "de_lookup_postcode",
        "de_geocode",
        "de_public_holidays",
        "de_school_holidays",
        "de_autobahn_status",
        "de_electricity_grid",
      ]);

      const { rawText, payload } = await readStatusResource(client);
      expect(payload.activePacks).toEqual(["geo", "mobility"]);
      expect(payload.skippedPacks).toEqual(["weather", "business", "civic", "keyed"]);
      expect(payload.toolCount).toBe(6);
      expect(payload.registeredTools).toHaveLength(6);
      expect(payload.availableWithKey).toEqual([]);
      expect(rawText).not.toContain("tk-filtered-secret");
      expect(rawText).not.toContain("dip-filtered-secret");
      expect(rawText).not.toContain("lobby-filtered-secret");
    } finally {
      await close();
    }
  });

  it("unlocks strictly de_fuel_prices (17 tools) when TANKERKOENIG_API_KEY is set via env config without leaking the key", async () => {
    const secret = "tk-env-secret-value";
    const { client, close } = await connectClient(defaultConfig({ TANKERKOENIG_API_KEY: secret }));
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(17);
      expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_DEFAULT_TOOLS, "de_fuel_prices"]);

      const { rawText, payload } = await readStatusResource(client);
      expect(payload.activePacks).toEqual([
        "geo",
        "weather",
        "mobility",
        "business",
        "civic",
        "keyed",
      ]);
      expect(payload.skippedPacks).toEqual([]);
      expect(payload.toolCount).toBe(17);
      expect(payload.availableWithKey.map((item) => item.tool)).toEqual([
        "de_bundestag_bills",
        "de_lobbyregister",
      ]);
      expect(rawText).not.toContain(secret);
    } finally {
      await close();
    }
  });

  it("unlocks strictly the matching keyed tool for each individual X-*-Api-Key header via resolveRequestConfig", async () => {
    const cases = [
      {
        header: "X-Tankerkoenig-Api-Key",
        secret: "header-tk-secret-1",
        expectedTool: "de_fuel_prices",
        remainingTools: ["de_bundestag_bills", "de_lobbyregister"],
      },
      {
        header: "X-Bundestag-Dip-Api-Key",
        secret: "header-dip-secret-2",
        expectedTool: "de_bundestag_bills",
        remainingTools: ["de_fuel_prices", "de_lobbyregister"],
      },
      {
        header: "X-Lobbyregister-Api-Key",
        secret: "header-lobby-secret-3",
        expectedTool: "de_lobbyregister",
        remainingTools: ["de_fuel_prices", "de_bundestag_bills"],
      },
    ] as const;

    for (const testCase of cases) {
      const config = resolveRequestConfig({
        headers: new Headers({ [testCase.header]: testCase.secret }),
      });
      const { client, close } = await connectClient(config);
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(17);
        expect(tools.map((tool) => tool.name)).toContain(testCase.expectedTool);
        for (const unconfigured of testCase.remainingTools) {
          expect(tools.map((tool) => tool.name)).not.toContain(unconfigured);
        }

        const { rawText, payload } = await readStatusResource(client);
        expect(payload.toolCount).toBe(17);
        expect(payload.availableWithKey.map((item) => item.tool)).toEqual([
          ...testCase.remainingTools,
        ]);
        expect(rawText).not.toContain(testCase.secret);
      } finally {
        await close();
      }
    }
  });

  it("registers all 19 tools and empties availableWithKey when all three API keys are configured", async () => {
    const config = resolveRequestConfig({
      headers: new Headers({
        "X-Tankerkoenig-Api-Key": "all-tk-secret",
        "X-Bundestag-Dip-Api-Key": "all-dip-secret",
        "X-Lobbyregister-Api-Key": "all-lobby-secret",
      }),
    });

    const { client, close } = await connectClient(config);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(19);
      expect(tools.map((tool) => tool.name)).toEqual([
        ...EXPECTED_DEFAULT_TOOLS,
        "de_fuel_prices",
        "de_bundestag_bills",
        "de_lobbyregister",
      ]);

      const { rawText, payload } = await readStatusResource(client);
      expect(payload.toolCount).toBe(19);
      expect(payload.availableWithKey).toEqual([]);
      expect(rawText).not.toContain("all-tk-secret");
      expect(rawText).not.toContain("all-dip-secret");
      expect(rawText).not.toContain("all-lobby-secret");
    } finally {
      await close();
    }
  });

  it("redacts API keys from error responses and stderr logs when an unlocked keyed tool fails upstream", async () => {
    const secret = "tk-redaction-secret-999";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(`Forbidden for apikey=${secret}`, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const config = resolveRequestConfig({
      headers: new Headers({ "X-Tankerkoenig-Api-Key": secret }),
    });
    const { client, close } = await connectClient(config);
    try {
      const result = await client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.405 },
      });
      expect(result.isError).toBe(true);
      const text = getToolText(result);
      expect(text).not.toContain(secret);
      expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
    } finally {
      await close();
    }
  });

  it("executes de_public_holidays end-to-end against its recorded fixture and updates live de://status cache metrics", async () => {
    const fixture = loadJsonFixture("geo-calendar/feiertage-by-2026.json");
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(fixture));
    vi.stubGlobal("fetch", fetchMock);

    const fixedNow = Date.parse("2026-03-15T10:00:00.000Z");
    const { client, close } = await connectClient(defaultConfig(), {
      now: () => fixedNow,
    });

    try {
      const before = await readStatusResource(client);
      expect(before.payload.cache).toEqual({
        size: 0,
        maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
        hits: 0,
        misses: 0,
      });

      const firstResult = await client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });
      expect(firstResult.isError).toBeUndefined();
      const firstPayload = parseToolPayload<{
        source: string;
        retrievedAt: string;
        cached: boolean;
        data: {
          year: number;
          state: string;
          count: number;
          holidays: Array<{ name: string; date: string; state: string }>;
        };
      }>(firstResult);

      expect(firstPayload.source).toBe("feiertage-api.de");
      expect(firstPayload.retrievedAt).toBe("2026-03-15T10:00:00.000Z");
      expect(firstPayload.cached).toBe(false);
      expect(firstPayload.data.year).toBe(2026);
      expect(firstPayload.data.state).toBe("BY");
      expect(firstPayload.data.count).toBe(6);
      expect(firstPayload.data.holidays[0]).toEqual({
        name: "Neujahrstag",
        date: "2026-01-01",
        state: "BY",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const afterFirst = await readStatusResource(client);
      expect(afterFirst.payload.cache).toEqual({
        size: 1,
        maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
        hits: 0,
        misses: 1,
      });

      const secondResult = await client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });
      expect(secondResult.isError).toBeUndefined();
      const secondPayload = parseToolPayload<{
        source: string;
        retrievedAt: string;
        cached: boolean;
      }>(secondResult);

      expect(secondPayload.source).toBe("feiertage-api.de");
      expect(secondPayload.retrievedAt).toBe("2026-03-15T10:00:00.000Z");
      expect(secondPayload.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const afterSecond = await readStatusResource(client);
      expect(afterSecond.payload.cache).toEqual({
        size: 1,
        maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
        hits: 1,
        misses: 1,
      });
    } finally {
      await close();
    }
  });

  it("supports injectable shared cache, rateLimiter, edgeCache, logger, packs, version, and now across stateless servers", async () => {
    const fixture = loadJsonFixture("geo-calendar/feiertage-by-2026.json");
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(fixture));
    vi.stubGlobal("fetch", fetchMock);

    const fixedNow = Date.parse("2026-06-01T08:30:00.000Z");
    const sharedCache = new TtlLruCache<CachedJsonEnvelope>({
      maxEntries: 42,
      now: () => fixedNow,
    });
    const sharedRateLimiter = new HostRateLimiter({
      hostLimits: { "feiertage-api.de": { maxRequests: 1, windowMs: 60_000 } },
      now: () => fixedNow,
    });
    const mockEdge = createMockEdgeCache();
    const logger: Logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const sharedOptions: CreateMcpServerOptions = {
      version: "1.2.3-test",
      packs: [geoCalendarPack],
      cache: sharedCache,
      rateLimiter: sharedRateLimiter,
      edgeCache: mockEdge.cache,
      logger,
      now: () => fixedNow,
    };

    const firstConn = await connectClient(defaultConfig(), sharedOptions);
    try {
      const { tools } = await firstConn.client.listTools();
      expect(tools).toHaveLength(4);
      expect(firstConn.client.getServerVersion()).toEqual({
        name: SERVER_NAME,
        version: "1.2.3-test",
      });

      const firstCall = await firstConn.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });
      const firstPayload = parseToolPayload<{ cached: boolean; retrievedAt: string }>(firstCall);
      expect(firstPayload.cached).toBe(false);
      expect(firstPayload.retrievedAt).toBe("2026-06-01T08:30:00.000Z");
      expect(mockEdge.put).toHaveBeenCalledTimes(1);
    } finally {
      await firstConn.close();
    }

    const secondConn = await connectClient(defaultConfig(), sharedOptions);
    try {
      const secondCall = await secondConn.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });
      const secondPayload = parseToolPayload<{ cached: boolean }>(secondCall);
      expect(secondPayload.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const rateLimitedCall = await secondConn.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2025, state: "BY" },
      });
      expect(rateLimitedCall.isError).toBe(true);
      const rateLimitedPayload = parseToolPayload<{ error: { code: string; host: string } }>(
        rateLimitedCall,
      );
      expect(rateLimitedPayload.error.code).toBe("RATE_LIMITED");
      expect(rateLimitedPayload.error.host).toBe("feiertage-api.de");
      expect(logger.warn).toHaveBeenCalled();

      const status = await readStatusResource(secondConn.client);
      expect(status.payload.version).toBe("1.2.3-test");
      expect(status.payload.activePacks).toEqual(["geo"]);
      expect(status.payload.skippedPacks).toEqual([]);
      expect(status.payload.toolCount).toBe(4);
      expect(status.payload.cache).toEqual({
        size: 1,
        maxEntries: 42,
        hits: 1,
        misses: 2,
      });
    } finally {
      await secondConn.close();
    }
  });
});
