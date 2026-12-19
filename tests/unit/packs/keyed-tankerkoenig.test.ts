import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "../../../src/core/cache.js";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../../src/core/config.js";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  TANKERKOENIG_DOCS_URL,
  TANKERKOENIG_SOURCE,
  fuelPricesTool,
} from "../../../src/packs/keyed-optional/tankerkoenig.js";
import {
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
  type CreateToolHarnessOptions,
} from "../../helpers/mcp-tool-harness.js";

const E10_FIXTURE = loadJsonFixture("keyed-optional/tankerkoenig-list-e10.json");
const ALL_FIXTURE = loadJsonFixture("keyed-optional/tankerkoenig-list-all.json");
const INVALID_KEY_FIXTURE = loadJsonFixture("keyed-optional/tankerkoenig-error-invalid-key.json");
const INVALID_PARAM_FIXTURE = loadJsonFixture(
  "keyed-optional/tankerkoenig-error-invalid-param.json",
);
const PHOTON_BERLIN_FIXTURE = loadJsonFixture("geo-calendar/photon-forward-berlin.json");
const PHOTON_EMPTY_FIXTURE = loadJsonFixture("geo-calendar/photon-empty.json");

const TEST_API_KEY = "tk-test-key-alpha-123";
const SECOND_API_KEY = "tk-test-key-beta-456";
const SPECIAL_CHAR_API_KEY = "tk+secret/key=42";

function createFuelHarness(
  options: Omit<CreateToolHarnessOptions, "packId" | "tools" | "packs"> = {},
) {
  return createToolTestHarness({
    packId: "keyed",
    tools: [fuelPricesTool],
    serverName: "test-tankerkoenig",
    ...options,
  });
}

function createKeyedFuelHarness(
  apiKey: string = TEST_API_KEY,
  extra: Omit<CreateToolHarnessOptions, "packId" | "tools" | "packs"> = {},
) {
  return createFuelHarness({
    headers: { [KEY_HEADERS.tankerkoenig]: apiKey },
    ...extra,
  });
}

function createMockEdgeCache() {
  const store = new Map<string, Response>();
  const match = vi.fn(async (request: Request) => store.get(request.url)?.clone());
  const put = vi.fn(async (request: Request, response: Response) => {
    store.set(request.url, response.clone());
  });
  return { cache: { match, put } satisfies EdgeCache, match, put };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("de_fuel_prices via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("stays hidden when no Tankerkönig key is configured and appears under availableWithKey", async () => {
    const harness = await createFuelHarness();
    try {
      expect(harness.summary.registeredTools).toEqual([]);
      expect(harness.summary.activePacks).toEqual([]);
      expect(harness.summary.skippedPacks).toEqual(["keyed"]);
      expect(harness.summary.availableWithKey).toEqual([
        {
          tool: "de_fuel_prices",
          envVar: KEY_ENV_VARS.tankerkoenig,
          headerName: KEY_HEADERS.tankerkoenig,
          docsUrl: TANKERKOENIG_DOCS_URL,
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("registers de_fuel_prices via X-Tankerkoenig-Api-Key header or TANKERKOENIG_API_KEY env with read-only annotations and flat input schema", async () => {
    for (const authOptions of [
      { headers: { [KEY_HEADERS.tankerkoenig]: TEST_API_KEY } },
      { baseEnv: { [KEY_ENV_VARS.tankerkoenig]: TEST_API_KEY } },
    ]) {
      const harness = await createFuelHarness(authOptions);
      try {
        const { tools } = await harness.client.listTools();
        expect(tools).toHaveLength(1);
        expect(tools[0]?.name).toBe("de_fuel_prices");
        expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
        expect(Object.keys(tools[0]?.inputSchema.properties ?? {}).sort()).toEqual([
          "city",
          "fuelType",
          "lat",
          "limit",
          "lon",
          "openOnly",
          "radiusKm",
        ]);
      } finally {
        await harness.close();
      }
    }
  });

  it("queries Tankerkönig with 2-decimal rounded coords and sort=price for default e10, filters closed stations, normalizes sentinels, sorts by price then distance, and surfaces MTS-K attribution", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(E10_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.5234, lon: 13.4049 },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe(
        "https://creativecommons.tankerkoenig.de/json/list.php",
      );
      expect(calledUrl.searchParams.get("lat")).toBe("52.52");
      expect(calledUrl.searchParams.get("lng")).toBe("13.40");
      expect(calledUrl.searchParams.get("rad")).toBe("5");
      expect(calledUrl.searchParams.get("type")).toBe("e10");
      expect(calledUrl.searchParams.get("sort")).toBe("price");
      expect(calledUrl.searchParams.get("apikey")).toBe(TEST_API_KEY);

      const payload = parseToolPayload(result);
      expect(payload.source).toBe(TANKERKOENIG_SOURCE);
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        query: {
          lat: 52.52,
          lon: 13.4,
          radiusKm: 5,
          fuelType: "e10",
          openOnly: true,
          limit: 10,
        },
        currency: "EUR",
        attribution: {
          license: "CC BY 4.0 - https://creativecommons.tankerkoenig.de",
          data: "MTS-K",
        },
        totalMatched: 5,
        returnedCount: 5,
        stations: [
          {
            id: "22a1b440-1020-4cc0-b100-10009459e09b",
            name: "Aral Tankstelle",
            brand: "ARAL",
            address: "Alexanderstr. 45, 10179 Berlin",
            distanceKm: 0.9,
            isOpen: true,
            lat: 52.5219,
            lon: 13.4132,
            priceEur: 1.709,
          },
          {
            id: "51d4b660-a095-1aa0-e100-80009459e03a",
            name: "JET BERLIN TORSTR. 180",
            brand: "JET",
            address: "TORSTR. 180, 10115 BERLIN",
            distanceKm: 1.8,
            isOpen: true,
            lat: 52.5284,
            lon: 13.3941,
            priceEur: 1.709,
          },
          {
            id: "99f8c330-2211-4dd0-a200-20009459e01c",
            name: "Shell Berlin Mitte",
            brand: "Shell",
            address: "Chausseestr. 72, 10115 Berlin",
            distanceKm: 0.4,
            isOpen: true,
            lat: 52.5321,
            lon: 13.3812,
            priceEur: 1.749,
          },
          {
            id: "66b3e880-5544-4aa0-e500-50009459e04f",
            name: "BFT Station Ost",
            brand: "bft",
            address: "Frankfurter Allee, 10247 Berlin",
            distanceKm: 2.1,
            isOpen: true,
            lat: 52.5152,
            lon: 13.4589,
            priceEur: null,
          },
          {
            id: "44c2d990-4433-4ff0-d400-40009459e03e",
            name: "Freie Tankstelle Nord",
            address: "Müllerstr., 13349 Berlin",
            distanceKm: 2.4,
            isOpen: true,
            lat: 52.5482,
            lon: 13.3591,
            priceEur: null,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("avoids -0 when rounding near-zero negative coordinates to 2 decimal places", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        stations: [],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: -0.001, lon: -0.004 },
      });
      expect(result.isError).toBeUndefined();
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.searchParams.get("lat")).toBe("0.00");
      expect(calledUrl.searchParams.get("lng")).toBe("0.00");
      const payload = parseToolPayload<{
        data: {
          query: { lat: number; lon: number };
          attribution: { license: string; data: string };
        };
      }>(result);
      expect(Object.is(payload.data.query.lat, 0)).toBe(true);
      expect(Object.is(payload.data.query.lon, 0)).toBe(true);
      expect(payload.data.attribution).toEqual({
        license: "CC BY 4.0 - https://creativecommons.tankerkoenig.de",
        data: "MTS-K",
      });
    } finally {
      await harness.close();
    }
  });

  it("sends sort=price for e5 and diesel fuel types", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(E10_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      for (const fuelType of ["e5", "diesel"] as const) {
        const result = await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.52, lon: 13.4, fuelType, radiusKm: 12.5 },
        });
        expect(result.isError).toBeUndefined();
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      const secondUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(firstUrl.searchParams.get("type")).toBe("e5");
      expect(firstUrl.searchParams.get("sort")).toBe("price");
      expect(firstUrl.searchParams.get("rad")).toBe("12.5");
      expect(secondUrl.searchParams.get("type")).toBe("diesel");
      expect(secondUrl.searchParams.get("sort")).toBe("price");
    } finally {
      await harness.close();
    }
  });

  it("sends sort=dist for fuelType 'all', omits false/null price sentinels, pads 5-digit German postcodes, and sorts by ascending distance", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(ALL_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 51.0504, lon: 13.7373, fuelType: "all", openOnly: false },
      });
      expect(result.isError).toBeUndefined();

      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.searchParams.get("type")).toBe("all");
      expect(calledUrl.searchParams.get("sort")).toBe("dist");

      const payload = parseToolPayload<{
        data: {
          totalMatched: number;
          returnedCount: number;
          stations: Array<Record<string, unknown>>;
        };
      }>(result);
      expect(payload.data.totalMatched).toBe(3);
      expect(payload.data.returnedCount).toBe(3);
      expect(payload.data.stations).toEqual([
        {
          id: "cc330000-0000-4000-8000-000000000003",
          name: "Esso Geschlossen",
          brand: "ESSO",
          address: "Prager Str. 22, 01069 Dresden",
          distanceKm: 0.5,
          isOpen: false,
          lat: 51.0442,
          lon: 13.7365,
          pricesEur: { e10: 1.699, e5: 1.759, diesel: 1.599 },
        },
        {
          id: "bb220000-0000-4000-8000-000000000002",
          name: "Diesel Express Hof",
          brand: "STAR",
          address: "Friedrichstr. 5, 01067 Dresden",
          distanceKm: 0.8,
          isOpen: true,
          lat: 51.0561,
          lon: 13.7224,
          pricesEur: { diesel: 1.619 },
        },
        {
          id: "aa110000-0000-4000-8000-000000000001",
          name: "TOTAL Energies Zentrum",
          brand: "TotalEnergies",
          address: "Wilsdruffer Str. 14, 01067 Dresden",
          distanceKm: 2.3,
          isOpen: true,
          lat: 51.0504,
          lon: 13.7373,
          pricesEur: { e10: 1.719, e5: 1.779, diesel: 1.629 },
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("includes closed stations when openOnly is false, slices to limit, and reuses the 5-minute cache across openOnly/limit changes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(E10_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const openRes = parseToolPayload<{
        cached: boolean;
        data: { totalMatched: number; returnedCount: number; stations: Array<{ isOpen: boolean }> };
      }>(
        await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.52, lon: 13.4, openOnly: true, limit: 2 },
        }),
      );
      expect(openRes.cached).toBe(false);
      expect(openRes.data.totalMatched).toBe(5);
      expect(openRes.data.returnedCount).toBe(2);
      expect(openRes.data.stations.every((station) => station.isOpen)).toBe(true);

      const allStatusRes = parseToolPayload<{
        cached: boolean;
        data: {
          totalMatched: number;
          returnedCount: number;
          stations: Array<{ id: string; isOpen: boolean; priceEur: number | null }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.52, lon: 13.4, openOnly: false, limit: 3 },
        }),
      );
      expect(allStatusRes.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(allStatusRes.data.totalMatched).toBe(6);
      expect(allStatusRes.data.returnedCount).toBe(3);
      expect(allStatusRes.data.stations[0]).toMatchObject({
        id: "77e5a110-3322-4ee0-c300-30009459e02d",
        isOpen: false,
        priceEur: 1.689,
      });
    } finally {
      await harness.close();
    }
  });

  it("resolves city via unkeyed Photon without leaking Tankerkönig credentials, and gives explicit lat/lon precedence over city", async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://photon.komoot.io" && url.pathname === "/api/") {
        return Promise.resolve(jsonResponse(PHOTON_BERLIN_FIXTURE));
      }
      if (url.origin === "https://creativecommons.tankerkoenig.de") {
        return Promise.resolve(jsonResponse(E10_FIXTURE));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const edge = createMockEdgeCache();
    const harness = await createKeyedFuelHarness(TEST_API_KEY, { edgeCache: edge.cache });
    try {
      const cityResult = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "Berlin" },
      });
      expect(cityResult.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const [photonUrlRaw, photonInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      const photonUrl = new URL(photonUrlRaw);
      expect(photonUrl.origin).toBe("https://photon.komoot.io");
      expect(photonUrl.toString()).not.toContain(TEST_API_KEY);
      expect(photonUrl.searchParams.has("apikey")).toBe(false);
      const photonHeaders = new Headers(photonInit?.headers);
      expect(photonHeaders.has(KEY_HEADERS.tankerkoenig)).toBe(false);

      // Photon (unkeyed) used edgeCache; Tankerkönig (keyed) bypassed edgeCache completely
      expect(edge.put).toHaveBeenCalledTimes(1);
      expect(edge.put.mock.calls[0]?.[0].url).toContain("photon.komoot.io");
      expect(edge.match.mock.calls.some(([req]) => req.url.includes("tankerkoenig.de"))).toBe(
        false,
      );
      expect(edge.put.mock.calls.some(([req]) => req.url.includes("tankerkoenig.de"))).toBe(false);

      const cityPayload = parseToolPayload<{
        cached: boolean;
        data: { query: { lat: number; lon: number; resolvedPlace?: Record<string, unknown> } };
      }>(cityResult);
      expect(cityPayload.cached).toBe(false);
      expect(cityPayload.data.query.lat).toBe(52.52);
      expect(cityPayload.data.query.lon).toBe(13.4);
      expect(cityPayload.data.query.resolvedPlace).toEqual({
        label: "Berlin, Deutschland",
        name: "Berlin",
        city: "Berlin",
        state: "Berlin",
      });

      // Explicit lat + lon take precedence over city and skip Photon completely
      const coordsAndCity = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 48.1351, lon: 11.582, city: "München" },
      });
      expect(coordsAndCity.isError).toBeUndefined();
      const photonCalls = fetchMock.mock.calls.filter(
        ([arg]) => new URL(String(arg)).origin === "https://photon.komoot.io",
      );
      expect(photonCalls).toHaveLength(1);
      expect(
        parseToolPayload<{
          data: { query: { lat: number; lon: number; resolvedPlace?: unknown } };
        }>(coordsAndCity).data.query,
      ).toMatchObject({ lat: 48.14, lon: 11.58 });
    } finally {
      await harness.close();
    }
  });

  it("returns actionable INVALID_INPUT without calling Tankerkönig when Photon finds no matching German city", async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://photon.komoot.io") {
        return Promise.resolve(jsonResponse(PHOTON_EMPTY_FIXTURE));
      }
      return Promise.reject(new Error(`Tankerkönig must not be called: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { city: "AtlantisUnbekannt" },
      });
      expect(result.isError).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const payload = parseToolPayload<{
        source: string;
        error: { code: string; message: string; hint: string };
      }>(result);
      expect(payload.source).toBe(TANKERKOENIG_SOURCE);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.message).toContain("AtlantisUnbekannt");
      expect(payload.error.hint).toMatch(/lat and lon/i);
    } finally {
      await harness.close();
    }
  });

  it.each([
    ["missing location", {}],
    ["lat without lon", { lat: 52.52 }],
    ["lon without lat", { lon: 13.405 }],
    ["partial coords with city", { lat: 52.52, city: "Berlin" }],
    ["blank city", { city: "   " }],
    ["too-short city", { city: "A" }],
    ["lat above 90", { lat: 91, lon: 13.4 }],
    ["lat below -90", { lat: -91, lon: 13.4 }],
    ["lon above 180", { lat: 52.5, lon: 181 }],
    ["lon below -180", { lat: 52.5, lon: -181 }],
    ["radiusKm below 1", { lat: 52.5, lon: 13.4, radiusKm: 0.5 }],
    ["radiusKm above 25", { lat: 52.5, lon: 13.4, radiusKm: 25.1 }],
    ["unknown fuelType", { lat: 52.5, lon: 13.4, fuelType: "super" }],
    ["limit below 1", { lat: 52.5, lon: 13.4, limit: 0 }],
    ["limit above 25", { lat: 52.5, lon: 13.4, limit: 26 }],
    ["non-integer limit", { lat: 52.5, lon: 13.4, limit: 2.5 }],
  ])(
    "rejects invalid input (%s) pre-network with INVALID_INPUT and zero fetch calls",
    async (_label, args) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createKeyedFuelHarness();
      try {
        const mcpResult = await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: args,
        });
        expect(mcpResult.isError).toBe(true);

        const directResult = await fuelPricesTool.execute(args, harness.ctx);
        expect(directResult.isError).toBe(true);
        const payload = parseToolPayload<{ source: string; error: { code: string } }>(directResult);
        expect(payload.source).toBe(TANKERKOENIG_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        await harness.close();
      }
    },
  );

  it("caches Tankerkönig responses for 300s under fake timers, reuses across 2-decimal coordinate jitter, and bypasses edgeCache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));

    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(E10_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);

    const edge = createMockEdgeCache();
    const harness = await createKeyedFuelHarness(TEST_API_KEY, { edgeCache: edge.cache });
    try {
      const first = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.521, lon: 13.401 },
        }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Minor jitter in same 2-decimal bucket within 300s hits cache
      vi.advanceTimersByTime(299_000);
      const second = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.524, lon: 13.404 },
        }),
      );
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Past 300s TTL -> re-fetches
      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.522, lon: 13.402 },
        }),
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Keyed Tankerkönig requests never touch edgeCache
      expect(edge.match).not.toHaveBeenCalled();
      expect(edge.put).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("isolates cached Tankerkönig responses per caller SHA-256 API key fingerprint", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(E10_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);

    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();
    const harnessA = await createKeyedFuelHarness(TEST_API_KEY, { cache: sharedCache });
    const harnessB = await createKeyedFuelHarness(SECOND_API_KEY, { cache: sharedCache });
    try {
      const callA1 = parseToolPayload<{ cached: boolean }>(
        await harnessA.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.52, lon: 13.4 },
        }),
      );
      expect(callA1.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Caller B with a different key must NOT receive Caller A's cached response
      const callB1 = parseToolPayload<{ cached: boolean }>(
        await harnessB.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.52, lon: 13.4 },
        }),
      );
      expect(callB1.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Subsequent call by Caller A still hits Caller A's own cache entry
      const callA2 = parseToolPayload<{ cached: boolean }>(
        await harnessA.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 52.52, lon: 13.4 },
        }),
      );
      expect(callA2.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await Promise.all([harnessA.close(), harnessB.close()]);
    }
  });

  it("maps HTTP 200 ok:false responses to 401/400/502 structured errors and never caches failed responses", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(INVALID_KEY_FIXTURE))
      .mockResolvedValueOnce(jsonResponse(INVALID_KEY_FIXTURE))
      .mockResolvedValueOnce(jsonResponse(INVALID_PARAM_FIXTURE))
      .mockResolvedValueOnce(jsonResponse({ ok: false, message: "Internal database failure" }));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const authErr1 = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.4 },
      });
      expect(authErr1.isError).toBe(true);
      expect(
        parseToolPayload<{ error: { code: string; status: number } }>(authErr1).error,
      ).toMatchObject({ code: "UPSTREAM_AUTH_ERROR", status: 401 });

      // Calling again with identical params must re-fetch because ok:false was NOT cached
      const authErr2 = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.4 },
      });
      expect(authErr2.isError).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const paramErr = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.4 },
      });
      expect(paramErr.isError).toBe(true);
      expect(
        parseToolPayload<{ error: { code: string; status: number } }>(paramErr).error,
      ).toMatchObject({ code: "UPSTREAM_CLIENT_ERROR", status: 400 });

      const serverErr = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.4 },
      });
      expect(serverErr.isError).toBe(true);
      expect(
        parseToolPayload<{ error: { code: string; status: number } }>(serverErr).error,
      ).toMatchObject({ code: "UPSTREAM_SERVER_ERROR", status: 502 });
    } finally {
      await harness.close();
    }
  });

  it("hits the defensive key guard when execute is invoked directly without a configured Tankerkönig key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFuelHarness();
    try {
      const result = await fuelPricesTool.execute({ lat: 52.52, lon: 13.4 }, harness.ctx);
      expect(result.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();

      const text = getToolText(result);
      expect(text).toContain(KEY_HEADERS.tankerkoenig);
      expect(text).toContain(KEY_ENV_VARS.tankerkoenig);
      const payload = parseToolPayload<{ source: string; error: { code: string; status: number } }>(
        result,
      );
      expect(payload.source).toBe(TANKERKOENIG_SOURCE);
      expect(payload.error.code).toBe("UPSTREAM_AUTH_ERROR");
      expect(payload.error.status).toBe(401);
    } finally {
      await harness.close();
    }
  });

  it("never leaks raw or URL-encoded API keys in tool responses or stderr logs across 401/403/429/5xx, ok:false, timeouts, and schema errors", async () => {
    const encodedKey = encodeURIComponent(SPECIAL_CHAR_API_KEY);
    const timeoutErr = new DOMException(
      `Timed out fetching ?apikey=${SPECIAL_CHAR_API_KEY}&encoded=${encodedKey}`,
      "TimeoutError",
    );

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ error: "Forbidden" }, 403))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Too Many Requests" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "12" },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "Bad Gateway" }, 503))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: false,
          message: `API-Key ${SPECIAL_CHAR_API_KEY} (${encodedKey}) existiert nicht`,
        }),
      )
      .mockRejectedValueOnce(timeoutErr)
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          stations: `broken:${SPECIAL_CHAR_API_KEY}`,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness(SPECIAL_CHAR_API_KEY);
    try {
      const calls: Array<{ expectedCode: string; expectedStatus?: number }> = [
        { expectedCode: "UPSTREAM_AUTH_ERROR", expectedStatus: 401 },
        { expectedCode: "UPSTREAM_AUTH_ERROR", expectedStatus: 403 },
        { expectedCode: "UPSTREAM_RATE_LIMITED", expectedStatus: 429 },
        { expectedCode: "UPSTREAM_SERVER_ERROR", expectedStatus: 503 },
        { expectedCode: "UPSTREAM_AUTH_ERROR", expectedStatus: 401 },
        { expectedCode: "UPSTREAM_TIMEOUT" },
        { expectedCode: "UPSTREAM_SCHEMA_ERROR" },
        { expectedCode: "UPSTREAM_SCHEMA_ERROR" },
      ];

      for (const [index, expected] of calls.entries()) {
        const res = await harness.client.callTool({
          name: "de_fuel_prices",
          arguments: { lat: 50 + index * 0.1, lon: 10 + index * 0.1 },
        });
        expect(res.isError).toBe(true);
        const text = getToolText(res);
        expect(text).not.toContain(SPECIAL_CHAR_API_KEY);
        expect(text).not.toContain(encodedKey);

        const payload = parseToolPayload<{
          error: { code: string; status?: number; retryAfterSeconds?: number };
        }>(res);
        expect(payload.error.code).toBe(expected.expectedCode);
        if (expected.expectedStatus !== undefined) {
          expect(payload.error.status).toBe(expected.expectedStatus);
        }
        if (expected.expectedStatus === 429) {
          expect(payload.error.retryAfterSeconds).toBe(12);
        }
      }

      const allStderr = stderrSpy.mock.calls.map((args) => args.join(" ")).join("\n");
      expect(allStderr.length).toBeGreaterThan(0);
      expect(allStderr).not.toContain(SPECIAL_CHAR_API_KEY);
      expect(allStderr).not.toContain(encodedKey);
    } finally {
      await harness.close();
    }
  });

  it("truncates oversized Tankerkönig responses cleanly within maxResponseChars and syncs returnedCount", async () => {
    const hugeStations = Array.from({ length: 25 }, (_, index) => ({
      id: `station-${String(index + 1).padStart(3, "0")}`,
      name: `Sehr Lange Tankstellenbezeichnung Nummer ${index + 1} `.repeat(10),
      brand: "SUPERBRAND",
      street: "Sehr Lange Musterstraße ".repeat(8),
      houseNumber: `${index + 1}`,
      postCode: 10115,
      place: "Berlin",
      lat: 52.52,
      lng: 13.4,
      dist: 0.5 + index * 0.1,
      price: 1.7 + index * 0.001,
      isOpen: true,
    }));

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        license: "CC BY 4.0 - https://creativecommons.tankerkoenig.de",
        data: "MTS-K",
        stations: hugeStations,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.4, limit: 25 },
      });
      expect(result.isError).toBeUndefined();
      const rawText = getToolText(result);
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const payload = parseToolPayload<{
        truncated?: boolean;
        data: { returnedCount: number; stations: unknown[] };
      }>(result);
      expect(payload.truncated).toBe(true);
      expect(payload.data.returnedCount).toBe(payload.data.stations.length);
      expect(payload.data.stations.length).toBeLessThan(25);
    } finally {
      await harness.close();
    }
  });

  it("handles missing prices sorted last symmetrically, deterministic ID tie-breaking, numeric houseNumber, and blank metadata fallbacks", async () => {
    const edgeFixture = {
      ok: true,
      stations: [
        {
          id: "station-missing-first",
          name: "   ",
          brand: null,
          street: "",
          houseNumber: null,
          postCode: 0,
          place: "",
          lat: 52.52,
          lng: 13.4,
          dist: 0.2,
          price: null,
          isOpen: true,
        },
        {
          id: "station-tie-b",
          name: "Tie Station B",
          brand: "BrandB",
          street: "Hauptstr.",
          houseNumber: 7,
          postCode: 10115,
          place: "Berlin",
          lat: 52.52,
          lng: 13.4,
          dist: 1.0,
          price: 1.719,
          isOpen: true,
        },
        {
          id: "station-tie-a",
          name: "Tie Station A",
          brand: "BrandA",
          street: "Hauptstr.",
          houseNumber: 9,
          postCode: "10115",
          place: "Berlin",
          lat: 52.52,
          lng: 13.4,
          dist: 1.0,
          price: 1.719,
          isOpen: true,
        },
      ],
    };

    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(edgeFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createKeyedFuelHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_fuel_prices",
        arguments: { lat: 52.52, lon: 13.4 },
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<{
        data: {
          stations: Array<{
            id: string;
            name: string;
            address?: string;
            priceEur: number | null;
          }>;
        };
      }>(result);
      expect(payload.data.stations.map((s) => s.id)).toEqual([
        "station-tie-a",
        "station-tie-b",
        "station-missing-first",
      ]);
      expect(payload.data.stations[0]?.address).toBe("Hauptstr. 9, 10115 Berlin");
      expect(payload.data.stations[1]?.address).toBe("Hauptstr. 7, 10115 Berlin");
      expect(payload.data.stations[2]).toMatchObject({
        id: "station-missing-first",
        name: "station-missing-first",
        priceEur: null,
      });
      expect(payload.data.stations[2]?.address).toBeUndefined();
    } finally {
      await harness.close();
    }
  });
});
