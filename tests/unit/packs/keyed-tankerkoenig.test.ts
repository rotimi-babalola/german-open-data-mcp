import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "../../../src/core/cache.js";
import { KEY_ENV_VARS, KEY_HEADERS, PACKS_HEADER } from "../../../src/core/config.js";
import type { Logger } from "../../../src/core/logger.js";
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

type FuelHarnessOptions = Omit<CreateToolHarnessOptions, "packId" | "tools" | "packs">;
type FuelHarness = Awaited<ReturnType<typeof createFuelHarness>>;

function createFuelHarness(options: FuelHarnessOptions = {}) {
  return createToolTestHarness({
    packId: "keyed",
    tools: [fuelPricesTool],
    serverName: "test-tankerkoenig",
    ...options,
  });
}

async function withFuelHarness(
  options: FuelHarnessOptions,
  fn: (harness: FuelHarness) => Promise<void>,
): Promise<void> {
  const harness = await createFuelHarness(options);
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

function withKeyedFuelHarness(
  fn: (harness: FuelHarness) => Promise<void>,
  apiKey: string = TEST_API_KEY,
  extra: FuelHarnessOptions = {},
): Promise<void> {
  return withFuelHarness({ headers: { [KEY_HEADERS.tankerkoenig]: apiKey }, ...extra }, fn);
}

function callFuel(harness: FuelHarness, args: Record<string, unknown>) {
  return harness.client.callTool({ name: "de_fuel_prices", arguments: args });
}

function createMockEdgeCache() {
  const store = new Map<string, Response>();
  const match = vi.fn(async (request: Request) => store.get(request.url)?.clone());
  const put = vi.fn(async (request: Request, response: Response) => {
    store.set(request.url, response.clone());
  });
  return { cache: { match, put } satisfies EdgeCache, match, put };
}

function createPhotonAndTankerkoenigFetch(tankerkoenigBody: unknown = E10_FIXTURE) {
  return vi.fn().mockImplementation((input: string | URL) => {
    const url = new URL(String(input));
    if (url.origin === "https://photon.komoot.io" && url.pathname === "/api/") {
      return Promise.resolve(jsonResponse(PHOTON_BERLIN_FIXTURE));
    }
    if (url.origin === "https://creativecommons.tankerkoenig.de") {
      return Promise.resolve(jsonResponse(tankerkoenigBody));
    }
    return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("de_fuel_prices via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("stays hidden without a key and lists setup metadata under availableWithKey", async () => {
    await withFuelHarness({}, async (harness) => {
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
    });
  });

  it.each([
    ["X-Tankerkoenig-Api-Key header", { headers: { [KEY_HEADERS.tankerkoenig]: TEST_API_KEY } }],
    ["TANKERKOENIG_API_KEY env", { baseEnv: { [KEY_ENV_VARS.tankerkoenig]: TEST_API_KEY } }],
  ])(
    "registers de_fuel_prices via %s with read-only annotations and flat input schema",
    async (_label, authOptions) => {
      await withFuelHarness(authOptions, async (harness) => {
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
      });
    },
  );

  it("forwards harness logger option and applies enabledPacks over X-Mcp-Packs header", async () => {
    const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "Down" }, 503)));

    await withFuelHarness(
      {
        enabledPacks: "keyed",
        headers: { [PACKS_HEADER]: "geo", [KEY_HEADERS.tankerkoenig]: TEST_API_KEY },
        logger,
      },
      async (harness) => {
        expect(harness.summary.registeredTools).toEqual(["de_fuel_prices"]);
        const res = await callFuel(harness, { lat: 52.52, lon: 13.4 });
        expect(res.isError).toBe(true);
        expect(logger.error).toHaveBeenCalled();
      },
    );
  });

  it("sends 2-decimal rounded coordinates and default e10/sort=price params", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(E10_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      const result = await callFuel(harness, { lat: 52.5234, lon: 13.4049 });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe(
        "https://creativecommons.tankerkoenig.de/json/list.php",
      );
      expect(Object.fromEntries(calledUrl.searchParams.entries())).toEqual({
        lat: "52.52",
        lng: "13.40",
        rad: "5",
        type: "e10",
        sort: "price",
        apikey: TEST_API_KEY,
      });
    });
  });

  it("filters closed stations, normalizes false/0 prices, sorts by price then distance, and surfaces attribution", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(E10_FIXTURE)));

    await withKeyedFuelHarness(async (harness) => {
      const payload = parseToolPayload(await callFuel(harness, { lat: 52.5234, lon: 13.4049 }));
      expect(payload.source).toBe(TANKERKOENIG_SOURCE);
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        query: { lat: 52.52, lon: 13.4, radiusKm: 5, fuelType: "e10", openOnly: true, limit: 10 },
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
    });
  });

  it.each(["e5", "diesel"] as const)(
    "sends sort=price and radiusKm for fuelType '%s'",
    async (fuelType) => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(E10_FIXTURE));
      vi.stubGlobal("fetch", fetchMock);

      await withKeyedFuelHarness(async (harness) => {
        const result = await callFuel(harness, {
          lat: 52.52,
          lon: 13.4,
          fuelType,
          radiusKm: 12.5,
        });
        expect(result.isError).toBeUndefined();
        const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
        expect(calledUrl.searchParams.get("type")).toBe(fuelType);
        expect(calledUrl.searchParams.get("sort")).toBe("price");
        expect(calledUrl.searchParams.get("rad")).toBe("12.5");
      });
    },
  );

  it("sends sort=dist for fuelType 'all', omits false/null prices, pads 5-digit postcodes, and sorts by distance", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(ALL_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      const result = await callFuel(harness, {
        lat: 51.0504,
        lon: 13.7373,
        fuelType: "all",
        openOnly: false,
      });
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
    });
  });

  it("includes closed stations when openOnly is false, slices to limit, and reuses the 5-minute cache", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(E10_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      const openRes = parseToolPayload<{
        cached: boolean;
        data: { totalMatched: number; returnedCount: number; stations: Array<{ isOpen: boolean }> };
      }>(await callFuel(harness, { lat: 52.52, lon: 13.4, openOnly: true, limit: 2 }));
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
      }>(await callFuel(harness, { lat: 52.52, lon: 13.4, openOnly: false, limit: 3 }));
      expect(allStatusRes.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(allStatusRes.data.totalMatched).toBe(6);
      expect(allStatusRes.data.returnedCount).toBe(3);
      expect(allStatusRes.data.stations[0]).toMatchObject({
        id: "77e5a110-3322-4ee0-c300-30009459e02d",
        isOpen: false,
        priceEur: 1.689,
      });
    });
  });

  it("resolves city via Photon and surfaces resolvedPlace in query", async () => {
    const fetchMock = createPhotonAndTankerkoenigFetch();
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      const result = await callFuel(harness, { city: "Berlin" });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const payload = parseToolPayload<{
        cached: boolean;
        data: { query: { lat: number; lon: number; resolvedPlace?: Record<string, unknown> } };
      }>(result);
      expect(payload.cached).toBe(false);
      expect(payload.data.query).toMatchObject({
        lat: 52.52,
        lon: 13.4,
        resolvedPlace: {
          label: "Berlin, Deutschland",
          name: "Berlin",
          city: "Berlin",
          state: "Berlin",
        },
      });
    });
  });

  it("keeps Tankerkönig credentials out of Photon requests and uses edgeCache only for Photon", async () => {
    const fetchMock = createPhotonAndTankerkoenigFetch();
    vi.stubGlobal("fetch", fetchMock);
    const edge = createMockEdgeCache();

    await withKeyedFuelHarness(
      async (harness) => {
        const result = await callFuel(harness, { city: "Berlin" });
        expect(result.isError).toBeUndefined();

        const [photonUrlRaw, photonInit] = fetchMock.mock.calls[0] as [string, RequestInit];
        const photonUrl = new URL(photonUrlRaw);
        expect(photonUrl.origin).toBe("https://photon.komoot.io");
        expect(photonUrl.toString()).not.toContain(TEST_API_KEY);
        expect(photonUrl.searchParams.has("apikey")).toBe(false);
        expect(new Headers(photonInit?.headers).has(KEY_HEADERS.tankerkoenig)).toBe(false);

        expect(edge.put).toHaveBeenCalledTimes(1);
        expect(edge.put.mock.calls[0]?.[0].url).toContain("photon.komoot.io");
        expect(edge.match.mock.calls.some(([req]) => req.url.includes("tankerkoenig.de"))).toBe(
          false,
        );
        expect(edge.put.mock.calls.some(([req]) => req.url.includes("tankerkoenig.de"))).toBe(
          false,
        );
      },
      TEST_API_KEY,
      { edgeCache: edge.cache },
    );
  });

  it("gives explicit lat/lon precedence over city and skips Photon completely", async () => {
    const fetchMock = createPhotonAndTankerkoenigFetch();
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      const result = await callFuel(harness, { lat: 48.1351, lon: 11.582, city: "München" });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(new URL(String(fetchMock.mock.calls[0]?.[0])).origin).toBe(
        "https://creativecommons.tankerkoenig.de",
      );
      const payload = parseToolPayload<{
        data: { query: { lat: number; lon: number; resolvedPlace?: unknown } };
      }>(result);
      expect(payload.data.query).toMatchObject({ lat: 48.14, lon: 11.58 });
      expect(payload.data.query.resolvedPlace).toBeUndefined();
    });
  });

  it("returns actionable INVALID_INPUT without calling Tankerkönig when Photon finds no city", async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://photon.komoot.io") {
        return Promise.resolve(jsonResponse(PHOTON_EMPTY_FIXTURE));
      }
      return Promise.reject(new Error(`Tankerkönig must not be called: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      const result = await callFuel(harness, { city: "AtlantisUnbekannt" });
      expect(result.isError).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const payload = parseToolPayload<{
        source: string;
        error: { code: string; message: string; issues?: Array<{ path: string; message: string }> };
      }>(result);
      expect(payload.source).toBe(TANKERKOENIG_SOURCE);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.message).toContain("AtlantisUnbekannt");
      expect(payload.error.message).toMatch(/lat and lon/i);
      expect(payload.error.issues?.[0]?.path).toBe("city");
    });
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

      await withKeyedFuelHarness(async (harness) => {
        expect((await callFuel(harness, args)).isError).toBe(true);
        const directResult = await fuelPricesTool.execute(args, harness.ctx);
        expect(directResult.isError).toBe(true);
        const payload = parseToolPayload<{ source: string; error: { code: string } }>(directResult);
        expect(payload.source).toBe(TANKERKOENIG_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(fetchMock).not.toHaveBeenCalled();
      });
    },
  );

  it("caches Tankerkönig responses for 300s across 2-decimal jitter and bypasses edgeCache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(E10_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);
    const edge = createMockEdgeCache();

    await withKeyedFuelHarness(
      async (harness) => {
        const first = parseToolPayload<{ cached: boolean }>(
          await callFuel(harness, { lat: 52.521, lon: 13.401 }),
        );
        vi.advanceTimersByTime(299_000);
        const second = parseToolPayload<{ cached: boolean }>(
          await callFuel(harness, { lat: 52.524, lon: 13.404 }),
        );
        vi.advanceTimersByTime(2_000);
        const third = parseToolPayload<{ cached: boolean }>(
          await callFuel(harness, { lat: 52.522, lon: 13.402 }),
        );

        expect([first.cached, second.cached, third.cached]).toEqual([false, true, false]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(edge.match).not.toHaveBeenCalled();
        expect(edge.put).not.toHaveBeenCalled();
      },
      TEST_API_KEY,
      { edgeCache: edge.cache },
    );
  });

  it("isolates cached Tankerkönig responses per caller SHA-256 API key fingerprint", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(E10_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);
    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();

    const harnessA = await createFuelHarness({
      headers: { [KEY_HEADERS.tankerkoenig]: TEST_API_KEY },
      cache: sharedCache,
    });
    const harnessB = await createFuelHarness({
      headers: { [KEY_HEADERS.tankerkoenig]: SECOND_API_KEY },
      cache: sharedCache,
    });
    try {
      const a1 = parseToolPayload<{ cached: boolean }>(
        await callFuel(harnessA, { lat: 52.52, lon: 13.4 }),
      );
      const b1 = parseToolPayload<{ cached: boolean }>(
        await callFuel(harnessB, { lat: 52.52, lon: 13.4 }),
      );
      const a2 = parseToolPayload<{ cached: boolean }>(
        await callFuel(harnessA, { lat: 52.52, lon: 13.4 }),
      );
      expect([a1.cached, b1.cached, a2.cached]).toEqual([false, false, true]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await Promise.all([harnessA.close(), harnessB.close()]);
    }
  });

  it.each([
    ["invalid API-Key fixture", INVALID_KEY_FIXTURE, "UPSTREAM_AUTH_ERROR", 401],
    ["invalid param fixture", INVALID_PARAM_FIXTURE, "UPSTREAM_CLIENT_ERROR", 400],
    [
      "unclassified failure",
      { ok: false, message: "Internal failure" },
      "UPSTREAM_SERVER_ERROR",
      502,
    ],
  ])("maps HTTP 200 ok:false (%s) to %s (%d)", async (_label, body, expectedCode, status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(body)));
    await withKeyedFuelHarness(async (harness) => {
      const res = await callFuel(harness, { lat: 52.52, lon: 13.4 });
      expect(res.isError).toBe(true);
      expect(
        parseToolPayload<{ error: { code: string; status: number } }>(res).error,
      ).toMatchObject({ code: expectedCode, status });
    });
  });

  it("never caches HTTP 200 ok:false responses", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(INVALID_KEY_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedFuelHarness(async (harness) => {
      expect((await callFuel(harness, { lat: 52.52, lon: 13.4 })).isError).toBe(true);
      expect((await callFuel(harness, { lat: 52.52, lon: 13.4 })).isError).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("hits the defensive key guard when execute is invoked directly without a configured key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withFuelHarness({}, async (harness) => {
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
      expect(payload.error).toMatchObject({ code: "UPSTREAM_AUTH_ERROR", status: 401 });
    });
  });

  it.each([
    {
      label: "HTTP 401",
      mockFetch: () => Promise.resolve(jsonResponse({ error: "Unauthorized" }, 401)),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 401,
    },
    {
      label: "HTTP 403",
      mockFetch: () => Promise.resolve(jsonResponse({ error: "Forbidden" }, 403)),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 403,
    },
    {
      label: "HTTP 429 with Retry-After",
      mockFetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: "Too Many Requests" }), {
            status: 429,
            headers: { "Content-Type": "application/json", "Retry-After": "12" },
          }),
        ),
      expectedCode: "UPSTREAM_RATE_LIMITED",
      expectedStatus: 429,
      expectedRetryAfter: 12,
    },
    {
      label: "HTTP 503",
      mockFetch: () => Promise.resolve(jsonResponse({ error: "Bad Gateway" }, 503)),
      expectedCode: "UPSTREAM_SERVER_ERROR",
      expectedStatus: 503,
    },
    {
      label: "ok:false echoing raw and URL-encoded key",
      mockFetch: () =>
        Promise.resolve(
          jsonResponse({
            ok: false,
            message: `API-Key ${SPECIAL_CHAR_API_KEY} (${encodeURIComponent(SPECIAL_CHAR_API_KEY)}) existiert nicht`,
          }),
        ),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 401,
    },
    {
      label: "TimeoutError echoing raw and URL-encoded key",
      mockFetch: () =>
        Promise.reject(
          new DOMException(
            `Timed out fetching ?apikey=${SPECIAL_CHAR_API_KEY}&encoded=${encodeURIComponent(SPECIAL_CHAR_API_KEY)}`,
            "TimeoutError",
          ),
        ),
      expectedCode: "UPSTREAM_TIMEOUT",
    },
    {
      label: "malformed stations echoing key",
      mockFetch: () =>
        Promise.resolve(jsonResponse({ ok: true, stations: `broken:${SPECIAL_CHAR_API_KEY}` })),
      expectedCode: "UPSTREAM_SCHEMA_ERROR",
    },
    {
      label: "ok:true missing stations",
      mockFetch: () => Promise.resolve(jsonResponse({ ok: true })),
      expectedCode: "UPSTREAM_SCHEMA_ERROR",
    },
    {
      label: "ok:true with stations: null",
      mockFetch: () => Promise.resolve(jsonResponse({ ok: true, stations: null })),
      expectedCode: "UPSTREAM_SCHEMA_ERROR",
    },
  ])(
    "redacts raw and URL-encoded API keys in responses and stderr logs on $label",
    async ({ mockFetch, expectedCode, expectedStatus, expectedRetryAfter }) => {
      const encodedKey = encodeURIComponent(SPECIAL_CHAR_API_KEY);
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubGlobal("fetch", vi.fn().mockImplementation(mockFetch));

      await withKeyedFuelHarness(async (harness) => {
        const res = await callFuel(harness, { lat: 52.52, lon: 13.4 });
        expect(res.isError).toBe(true);

        const text = getToolText(res);
        expect(text).not.toContain(SPECIAL_CHAR_API_KEY);
        expect(text).not.toContain(encodedKey);

        const payload = parseToolPayload<{
          error: { code: string; status?: number; retryAfterSeconds?: number };
        }>(res);
        expect(payload.error.code).toBe(expectedCode);
        if (expectedStatus !== undefined) {
          expect(payload.error.status).toBe(expectedStatus);
        }
        if (expectedRetryAfter !== undefined) {
          expect(payload.error.retryAfterSeconds).toBe(expectedRetryAfter);
        }

        const caseStderr = stderrSpy.mock.calls.map((args) => args.join(" ")).join("\n");
        expect(caseStderr.length).toBeGreaterThan(0);
        expect(caseStderr).not.toContain(SPECIAL_CHAR_API_KEY);
        expect(caseStderr).not.toContain(encodedKey);
      }, SPECIAL_CHAR_API_KEY);
    },
  );

  it("truncates oversized responses within maxResponseChars and syncs returnedCount", async () => {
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
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ ok: true, stations: hugeStations })),
    );

    await withKeyedFuelHarness(async (harness) => {
      const result = await callFuel(harness, { lat: 52.52, lon: 13.4, limit: 25 });
      expect(result.isError).toBeUndefined();
      expect(getToolText(result).length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const payload = parseToolPayload<{
        truncated?: boolean;
        data: { returnedCount: number; stations: unknown[] };
      }>(result);
      expect(payload.truncated).toBe(true);
      expect(payload.data.returnedCount).toBe(payload.data.stations.length);
      expect(payload.data.stations.length).toBeLessThan(25);
    });
  });
});
