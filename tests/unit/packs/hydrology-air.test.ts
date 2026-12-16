import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { BUNDESLAND_CODES } from "../../../src/packs/geo-calendar/bundesland.js";
import { riverLevelsTool } from "../../../src/packs/weather-safety/pegelonline.js";
import { airQualityTool } from "../../../src/packs/weather-safety/uba-air.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

const PEGELONLINE_STATIONS_URL =
  "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?includeTimeseries=true&includeCurrentMeasurement=true";

function createRiverHarness() {
  return createToolTestHarness({
    packId: "weather",
    tools: [riverLevelsTool],
    serverName: "test-pegelonline",
  });
}

function createAirHarness() {
  return createToolTestHarness({
    packId: "weather",
    tools: [airQualityTool],
    serverName: "test-uba-air",
  });
}

function createUbaFetchMock(overrides?: {
  stations?: unknown;
  components?: unknown;
  networks?: unknown;
  airquality?: unknown;
}) {
  const stationsFixture =
    overrides?.stations ?? loadJsonFixture("weather-safety/uba-stations.json");
  const componentsFixture =
    overrides?.components ?? loadJsonFixture("weather-safety/uba-components.json");
  const networksFixture =
    overrides?.networks ?? loadJsonFixture("weather-safety/uba-networks.json");
  const airqualityFixture =
    overrides?.airquality ?? loadJsonFixture("weather-safety/uba-airquality.json");

  return vi.fn().mockImplementation((input: string | URL) => {
    const url = new URL(String(input));
    if (url.origin !== "https://luftdaten.umweltbundesamt.de") {
      return Promise.reject(new Error(`Unexpected origin: ${url.toString()}`));
    }
    if (url.pathname === "/api/air-data/v4/stations/json") {
      return Promise.resolve(jsonResponse(stationsFixture));
    }
    if (url.pathname === "/api/air-data/v4/components/json") {
      return Promise.resolve(jsonResponse(componentsFixture));
    }
    if (url.pathname === "/api/air-data/v4/networks/json") {
      return Promise.resolve(jsonResponse(networksFixture));
    }
    if (url.pathname === "/api/air-data/v4/airquality/json") {
      return Promise.resolve(jsonResponse(airqualityFixture));
    }
    return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
  });
}

function createTimeoutError(message = "The operation was aborted due to timeout"): Error {
  const err = new Error(message);
  err.name = "TimeoutError";
  return err;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_river_levels via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_river_levels with read-only annotations, expected schema, and returns normalized water-level stations ranked high > low > normal > unknown while skipping non-W/offline gauges", async () => {
    const stationsFixture = loadJsonFixture("weather-safety/pegelonline-stations.json");
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      if (String(input) === PEGELONLINE_STATIONS_URL) {
        return Promise.resolve(jsonResponse(stationsFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${String(input)}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRiverHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_river_levels");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["limit", "river", "station"]);

      const result = await harness.client.callTool({
        name: "de_river_levels",
        arguments: {},
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const payload = parseToolPayload(result);
      expect(payload.source).toBe("pegelonline.wsv.de");
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        filters: {},
        count: 5,
        totalMatched: 5,
        stations: [
          {
            uuid: "41455365-6b4d-4d6f-9c2d-9f4c12345678",
            number: "10089000",
            station: "PASSAU-DONAU",
            river: "DONAU",
            km: 2225.8,
            agency: "WSV DONAU",
            level: 710,
            unit: "cm",
            state: "high",
            trend: "rising",
            measuredAt: "2026-12-16T14:45:00+01:00",
          },
          {
            uuid: "a6ee8177-107b-47dd-bcfd-30960ccc6e9c",
            number: "2730010",
            station: "KÖLN",
            river: "RHEIN",
            km: 688,
            agency: "WSV RHEIN",
            coordinates: { lat: 50.9369, lon: 6.9633 },
            level: 642,
            unit: "cm",
            state: "high",
            shippingState: "high",
            trend: "rising",
            measuredAt: "2026-12-16T15:00:00+01:00",
          },
          {
            uuid: "70272185-b2b3-4178-96b8-43bea330dcae",
            number: "501060",
            station: "DRESDEN ELBEPEGEL",
            river: "ELBE",
            km: 55.63,
            agency: "WSV ELBE",
            coordinates: { lat: 51.0545, lon: 13.7386 },
            level: 98,
            unit: "cm",
            state: "low",
            shippingState: "low",
            trend: "falling",
            measuredAt: "2026-12-16T15:15:00+01:00",
          },
          {
            uuid: "593647aa-9fea-43ec-a7d6-6476a76ae868",
            number: "2710080",
            station: "BONN",
            river: "RHEIN",
            km: 654.8,
            agency: "WSV RHEIN",
            coordinates: { lat: 50.7358, lon: 7.1077 },
            level: 345,
            unit: "cm",
            state: "normal",
            shippingState: "normal",
            trend: "steady",
            measuredAt: "2026-12-16T15:00:00+01:00",
          },
          {
            uuid: "e020e651-e422-46d3-ae28-34887c5a4a8e",
            number: "3329",
            station: "KONSTANZ-RHEIN",
            river: "RHEIN",
            km: 0.5,
            agency: "REGIERUNGSPRÄSIDIUM FREIBURG",
            coordinates: { lat: 47.667889, lon: 9.172858 },
            level: 273,
            unit: "cm",
            state: "unknown",
            trend: "unknown",
            measuredAt: "2026-12-16T15:15:00+01:00",
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("filters case-insensitively by river (longname/shortname), station (longname/shortname/number), and combined river+station while reusing the cached snapshot and enforcing limit", async () => {
    const stationsFixture = loadJsonFixture("weather-safety/pegelonline-stations.json");
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      if (String(input) === PEGELONLINE_STATIONS_URL) {
        return Promise.resolve(jsonResponse(stationsFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${String(input)}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRiverHarness();
    try {
      // River filter (case-insensitive substring against longname) + limit
      const rheinLimited = await harness.client.callTool({
        name: "de_river_levels",
        arguments: { river: "rhein", limit: 2 },
      });
      expect(rheinLimited.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(parseToolPayload(rheinLimited)).toMatchObject({
        cached: false,
        data: {
          filters: { river: "rhein" },
          count: 2,
          totalMatched: 3,
          stations: [
            { station: "KÖLN", river: "RHEIN", state: "high" },
            { station: "BONN", river: "RHEIN", state: "normal" },
          ],
        },
      });

      // River filter matching water.shortname ("DON" -> DONAU) reuses cache
      const donauShort = await harness.client.callTool({
        name: "de_river_levels",
        arguments: { river: "don" },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(parseToolPayload(donauShort)).toMatchObject({
        cached: true,
        data: {
          filters: { river: "don" },
          count: 1,
          totalMatched: 1,
          stations: [{ station: "PASSAU-DONAU", river: "DONAU" }],
        },
      });

      // Station filter matching shortname ("passau donau") and station number ("501060")
      const byShortname = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { station: "passau donau" },
        }),
      );
      expect(byShortname.data).toMatchObject({
        count: 1,
        totalMatched: 1,
        stations: [{ station: "PASSAU-DONAU" }],
      });

      const byNumber = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { station: "501060" },
        }),
      );
      expect(byNumber.data).toMatchObject({
        count: 1,
        totalMatched: 1,
        stations: [{ station: "DRESDEN ELBEPEGEL", river: "ELBE" }],
      });

      // Combined river + station uses AND semantics
      const combinedMatch = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { river: "RHEIN", station: "köln" },
        }),
      );
      expect(combinedMatch.data).toMatchObject({
        filters: { river: "RHEIN", station: "köln" },
        count: 1,
        totalMatched: 1,
        stations: [{ station: "KÖLN", river: "RHEIN" }],
      });

      const combinedMiss = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { river: "ELBE", station: "köln" },
        }),
      );
      expect(combinedMiss.data).toEqual({
        filters: { river: "ELBE", station: "köln" },
        count: 0,
        totalMatched: 0,
        stations: [],
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });

  it("caches PEGELONLINE snapshots for 10 min (600s), rejects invalid inputs pre-network, converts upstream errors cleanly, and truncates huge station lists within maxResponseChars", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:30:00.000Z"));

    const stationsFixture = loadJsonFixture("weather-safety/pegelonline-stations.json");
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(stationsFixture)));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRiverHarness();
    try {
      // Pre-network validation rejects invalid inputs with zero network calls
      const invalidCases = [{ river: "   " }, { station: "" }, { limit: 0 }, { limit: 101 }];
      for (const args of invalidCases) {
        const res = await harness.client.callTool({
          name: "de_river_levels",
          arguments: args,
        });
        expect(res.isError).toBe(true);
      }
      const directInvalid = await riverLevelsTool.execute({ river: "   " }, harness.ctx);
      expect(directInvalid.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(directInvalid).error.code).toBe(
        "INVALID_INPUT",
      );
      expect(fetchMock).not.toHaveBeenCalled();

      // 10-minute (600s) TTL cache hit & expiry
      const first = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { river: "ELBE" },
        }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(599_000);
      const second = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { river: "ELBE" },
        }),
      );
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: { river: "ELBE" },
        }),
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }

    // Upstream 503 and invalid schema convert to structured isError: true
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "down" }, 503)));
    const errHarness = await createRiverHarness();
    try {
      const httpErr = await errHarness.client.callTool({
        name: "de_river_levels",
        arguments: { river: "RHEIN" },
      });
      expect(httpErr.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string; status: number } }>(httpErr),
      ).toMatchObject({
        source: "pegelonline.wsv.de",
        error: { code: "UPSTREAM_SERVER_ERROR", status: 503 },
      });
    } finally {
      await errHarness.close();
    }

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ unexpected: true })));
    const schemaHarness = await createRiverHarness();
    try {
      const schemaErr = await schemaHarness.client.callTool({
        name: "de_river_levels",
        arguments: {},
      });
      expect(schemaErr.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string } }>(schemaErr),
      ).toMatchObject({
        source: "pegelonline.wsv.de",
        error: { code: "UPSTREAM_SCHEMA_ERROR" },
      });
    } finally {
      await schemaHarness.close();
    }

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(createTimeoutError()));
    const timeoutHarness = await createRiverHarness();
    try {
      const timeoutErr = await timeoutHarness.client.callTool({
        name: "de_river_levels",
        arguments: { river: "RHEIN" },
      });
      expect(timeoutErr.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string } }>(timeoutErr),
      ).toMatchObject({
        source: "pegelonline.wsv.de",
        error: { code: "UPSTREAM_TIMEOUT" },
      });
    } finally {
      await timeoutHarness.close();
    }

    // Oversized station payload truncates safely within maxResponseChars
    const hugeStations = Array.from({ length: 100 }, (_, index) => ({
      uuid: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      number: String(100000 + index),
      shortname: `PEGEL-${index + 1}`,
      longname: `SEHR LANGER PEGELNAME NUMMER ${index + 1} ${"WASSERSTAND ".repeat(6)}`,
      km: index % 2 === 0 ? index * 10 : null,
      agency: "WASSERSTRASSEN- UND SCHIFFFAHRTSAMT RHEIN",
      water: { shortname: "RHEIN", longname: "RHEIN" },
      timeseries: [
        {
          shortname: "W",
          unit: "cm",
          currentMeasurement: {
            timestamp: "2026-12-16T15:00:00+01:00",
            value: 300 + index,
            trend: 0,
            stateMnwMhw: "normal",
            stateNswHsw: "normal",
          },
        },
      ],
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(hugeStations)));
    const hugeHarness = await createRiverHarness();
    try {
      const hugeRes = await hugeHarness.client.callTool({
        name: "de_river_levels",
        arguments: { limit: 100 },
      });
      expect(hugeRes.isError).toBeUndefined();
      const rawText = (hugeRes.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(hugeHarness.ctx.config.maxResponseChars);
      expect(parseToolPayload<{ truncated?: boolean }>(hugeRes).truncated).toBe(true);
    } finally {
      await hugeHarness.close();
    }
  });
});

describe("de_air_quality via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_air_quality with read-only annotations, expected schema, fetches UBA v4 metadata + Europe/Berlin lookback readings, normalizes ratings & PM2->PM2.5, excludes inactive stations, and ranks worst air quality first", async () => {
    vi.useFakeTimers();
    // 2026-12-16 15:15 UTC == 2026-12-16 16:15 CET (Europe/Berlin) -> UBA hours 11..17
    vi.setSystemTime(new Date("2026-12-16T15:15:00.000Z"));

    const fetchMock = createUbaFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAirHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_air_quality");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      const props = tools[0]?.inputSchema.properties as
        Record<string, { enum?: string[] }> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["city", "limit", "pollutant", "state"]);
      expect(props?.state?.enum).toEqual([...BUNDESLAND_CODES]);
      expect(props?.pollutant?.enum).toEqual(["PM2.5", "PM10", "NO2", "O3", "all"]);

      const result = await harness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(4);

      const requestedUrls = fetchMock.mock.calls.map((call) => String(call[0]));
      const airQualityUrl = requestedUrls.find((u) => u.includes("/airquality/json"));
      expect(airQualityUrl).toBe(
        "https://luftdaten.umweltbundesamt.de/api/air-data/v4/airquality/json?date_from=2026-12-16&date_to=2026-12-16&time_from=11&time_to=17&lang=en",
      );

      const payload = parseToolPayload(result);
      expect(payload.source).toBe("luftdaten.umweltbundesamt.de");
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        filters: { pollutant: "all" },
        attribution: "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes",
        count: 7,
        totalMatched: 7,
        stations: [
          {
            stationId: "108",
            stationCode: "DEHE005",
            stationName: "Frankfurt-Höchst",
            city: "Frankfurt am Main",
            state: "HE",
            stationType: "industry",
            coordinates: { lat: 50.1016, lon: 8.5467 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 5,
            rating: "very_poor",
            pollutants: [
              { pollutant: "PM2.5", value: 55, unit: "µg/m³", index: 5, rating: "very_poor" },
              { pollutant: "PM10", value: 98, unit: "µg/m³", index: 5, rating: "very_poor" },
            ],
          },
          {
            stationId: "102",
            stationCode: "DEBY039",
            stationName: "München/Landshuter Allee",
            city: "München",
            state: "BY",
            stationType: "traffic",
            coordinates: { lat: 48.1496, lon: 11.5365 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 4,
            rating: "poor",
            pollutants: [
              { pollutant: "PM2.5", value: 35, unit: "µg/m³", index: 4, rating: "poor" },
              { pollutant: "PM10", value: 58, unit: "µg/m³", index: 4, rating: "poor" },
              { pollutant: "NO2", value: 68, unit: "µg/m³", index: 4, rating: "poor" },
              { pollutant: "O3", value: 32, unit: "µg/m³", index: 2, rating: "good" },
            ],
          },
          {
            stationId: "103",
            stationCode: "DEBW118",
            stationName: "Stuttgart Am Neckartor",
            city: "Stuttgart",
            state: "BW",
            stationType: "traffic",
            coordinates: { lat: 48.7875, lon: 9.1904 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 3,
            rating: "moderate",
            pollutants: [
              { pollutant: "PM2.5", value: 18, unit: "µg/m³", index: 3, rating: "moderate" },
              { pollutant: "PM10", value: 38, unit: "µg/m³", index: 3, rating: "moderate" },
              { pollutant: "NO2", value: 49, unit: "µg/m³", index: 3, rating: "moderate" },
            ],
          },
          {
            stationId: "101",
            stationCode: "DEBE034",
            stationName: "Berlin-Neukölln",
            city: "Berlin",
            state: "BE",
            stationType: "background",
            coordinates: { lat: 52.4895, lon: 13.4308 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 2,
            rating: "good",
            pollutants: [
              { pollutant: "PM2.5", value: 11, unit: "µg/m³", index: 2, rating: "good" },
              { pollutant: "PM10", value: 19, unit: "µg/m³", index: 2, rating: "good" },
              { pollutant: "NO2", value: 24, unit: "µg/m³", index: 2, rating: "good" },
              { pollutant: "O3", value: 48, unit: "µg/m³", index: 2, rating: "good" },
              { pollutant: "SO2", value: 2, unit: "µg/m³", index: 1, rating: "very_good" },
            ],
          },
          {
            stationId: "107",
            stationCode: "DEHH008",
            stationName: "Hamburg Sternschanze",
            city: "Hamburg",
            state: "HH",
            stationType: "background",
            coordinates: { lat: 53.5641, lon: 9.9679 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 2,
            rating: "good",
            pollutants: [
              { pollutant: "PM2.5", value: 9, unit: "µg/m³", index: 2, rating: "good" },
              { pollutant: "NO2", value: 18, unit: "µg/m³", index: 2, rating: "good" },
            ],
          },
          {
            stationId: "104",
            stationCode: "DEBE010",
            stationName: "Berlin-Wedding",
            city: "Berlin",
            state: "BE",
            stationType: "background",
            coordinates: { lat: 52.543, lon: 13.3493 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 1,
            rating: "very_good",
            pollutants: [
              { pollutant: "NO2", value: 8, unit: "µg/m³", index: 1, rating: "very_good" },
              { pollutant: "O3", value: 20, unit: "µg/m³", index: 1, rating: "very_good" },
            ],
          },
          {
            stationId: "105",
            stationCode: "DEUB028",
            stationName: "Zingst",
            city: "Zingst",
            state: null,
            stationType: "background",
            coordinates: { lat: 54.4368, lon: 12.7249 },
            measuredAt: "2026-12-16 15:00:00",
            airQualityIndex: 1,
            rating: "very_good",
            pollutants: [
              { pollutant: "PM2.5", value: 4, unit: "µg/m³", index: 1, rating: "very_good" },
              { pollutant: "O3", value: 22, unit: "µg/m³", index: 1, rating: "very_good" },
            ],
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("filters by city (city & stationName), state (BundeslandCode, excluding federal UBA stations), pollutant (PM2.5/PM10/NO2/O3), combined filters, and limit while reusing cached UBA responses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:15:00.000Z"));

    const fetchMock = createUbaFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAirHarness();
    try {
      // City filter matches stationName ("neckartor" -> Stuttgart Am Neckartor)
      const byStationName = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { city: "neckartor" },
        }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(byStationName.cached).toBe(false);
      expect(byStationName.data).toMatchObject({
        filters: { city: "neckartor", pollutant: "all" },
        count: 1,
        totalMatched: 1,
        stations: [{ stationCode: "DEBW118", city: "Stuttgart" }],
      });

      // State filter (BE) + pollutant filter (PM2.5) excludes Berlin-Wedding (no PM2.5) and keeps only PM2.5 reading
      const berlinPm25 = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE", pollutant: "PM2.5" },
        }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(berlinPm25.cached).toBe(true);
      expect(berlinPm25.data).toMatchObject({
        filters: { state: "BE", pollutant: "PM2.5" },
        count: 1,
        totalMatched: 1,
        stations: [
          {
            stationCode: "DEBE034",
            state: "BE",
            pollutants: [
              { pollutant: "PM2.5", value: 11, unit: "µg/m³", index: 2, rating: "good" },
            ],
          },
        ],
      });

      // State filter for MV excludes federal DEUB028 (Zingst, state: null) -> empty non-error list
      const stateMiss = await harness.client.callTool({
        name: "de_air_quality",
        arguments: { state: "MV" },
      });
      expect(stateMiss.isError).toBeUndefined();
      expect(parseToolPayload(stateMiss).data).toEqual({
        filters: { state: "MV", pollutant: "all" },
        attribution: "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes",
        count: 0,
        totalMatched: 0,
        stations: [],
      });

      // State filter for HE exercises DE<STATE> station-code prefix fallback (network id 99 not in networks)
      const hesseOnly = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "HE" },
        }),
      );
      expect(hesseOnly.data).toMatchObject({
        count: 1,
        totalMatched: 1,
        stations: [{ stationCode: "DEHE005", state: "HE", rating: "very_poor" }],
      });

      // State filter for HH matches Hamburg station whose inline network code was empty
      const hamburgOnly = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "HH" },
        }),
      );
      expect(hamburgOnly.data).toMatchObject({
        count: 1,
        totalMatched: 1,
        stations: [{ stationCode: "DEHH008", state: "HH" }],
      });

      // Pollutant NO2 + limit=2 returns top 2 stations with only NO2 readings
      const no2Limited = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { pollutant: "NO2", limit: 2 },
        }),
      );
      expect(no2Limited.data).toMatchObject({
        filters: { pollutant: "NO2" },
        count: 2,
        totalMatched: 5,
        stations: [
          {
            stationCode: "DEBY039",
            pollutants: [{ pollutant: "NO2", value: 68, unit: "µg/m³" }],
          },
          {
            stationCode: "DEBW118",
            pollutants: [{ pollutant: "NO2", value: 49, unit: "µg/m³" }],
          },
        ],
      });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      await harness.close();
    }
  });

  it("rolls Europe/Berlin lookback cleanly across midnight, caches readings for 15 min (900s), handles empty UBA data payloads, rejects invalid inputs pre-network, surfaces upstream errors, and truncates oversized responses", async () => {
    vi.useFakeTimers();
    // 2026-12-16 00:15 UTC == 2026-12-16 01:15 CET -> 6h lookback crosses into 2026-12-15 19:15 CET (time_from=20, time_to=2)
    vi.setSystemTime(new Date("2026-12-16T00:15:00.000Z"));

    const fetchMock = createUbaFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAirHarness();
    try {
      // Pre-network validation (0 fetches)
      const invalidCases = [
        { city: "   " },
        { state: "XX" },
        { pollutant: "CO2" },
        { limit: 0 },
        { limit: 51 },
      ];
      for (const args of invalidCases) {
        const res = await harness.client.callTool({
          name: "de_air_quality",
          arguments: args,
        });
        expect(res.isError).toBe(true);
      }
      const directInvalid = await airQualityTool.execute({ state: "XX" }, harness.ctx);
      expect(directInvalid.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(directInvalid).error.code).toBe(
        "INVALID_INPUT",
      );
      expect(fetchMock).not.toHaveBeenCalled();

      // First call checks midnight rollover query params
      const first = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      const airUrl = fetchMock.mock.calls
        .map((c) => String(c[0]))
        .find((u) => u.includes("/airquality/json"));
      expect(airUrl).toBe(
        "https://luftdaten.umweltbundesamt.de/api/air-data/v4/airquality/json?date_from=2026-12-15&date_to=2026-12-16&time_from=20&time_to=2&lang=en",
      );

      // Within 15 min (899s): all 4 upstream calls hit cache
      vi.advanceTimersByTime(899_000);
      const second = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(4);

      // Past 15 min (+2s = 901s): readings + stations re-fetch (components + networks still cached), so cached: false
      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(6);
    } finally {
      await harness.close();
    }

    // Empty UBA data array returns normal non-error empty list
    vi.stubGlobal("fetch", createUbaFetchMock({ airquality: { data: [], count: 0 } }));
    const emptyHarness = await createAirHarness();
    try {
      const emptyRes = await emptyHarness.client.callTool({
        name: "de_air_quality",
        arguments: { city: "Berlin" },
      });
      expect(emptyRes.isError).toBeUndefined();
      expect(parseToolPayload(emptyRes).data).toEqual({
        filters: { city: "Berlin", pollutant: "all" },
        attribution: "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes",
        count: 0,
        totalMatched: 0,
        stations: [],
      });
    } finally {
      await emptyHarness.close();
    }

    // Upstream HTTP 502 converts to structured isError
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() => Promise.resolve(jsonResponse({ error: "bad gateway" }, 502))),
    );
    const errHarness = await createAirHarness();
    try {
      const errRes = await errHarness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(errRes.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string; status: number } }>(errRes),
      ).toMatchObject({
        source: "luftdaten.umweltbundesamt.de",
        error: { code: "UPSTREAM_SERVER_ERROR", status: 502 },
      });
    } finally {
      await errHarness.close();
    }

    // Malformed HTTP 200 payload fails Zod validation with UPSTREAM_SCHEMA_ERROR (never silently returns count: 0)
    vi.stubGlobal("fetch", createUbaFetchMock({ airquality: { unexpected: true } }));
    const schemaHarness = await createAirHarness();
    try {
      const schemaRes = await schemaHarness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(schemaRes.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string } }>(schemaRes),
      ).toMatchObject({
        source: "luftdaten.umweltbundesamt.de",
        error: { code: "UPSTREAM_SCHEMA_ERROR" },
      });
    } finally {
      await schemaHarness.close();
    }

    // Upstream timeout converts to structured UPSTREAM_TIMEOUT error
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(createTimeoutError()));
    const timeoutHarness = await createAirHarness();
    try {
      const timeoutRes = await timeoutHarness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(timeoutRes.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string } }>(timeoutRes),
      ).toMatchObject({
        source: "luftdaten.umweltbundesamt.de",
        error: { code: "UPSTREAM_TIMEOUT" },
      });
    } finally {
      await timeoutHarness.close();
    }

    // Oversized station payload truncates safely within maxResponseChars
    const hugeStationsData: Record<string, unknown[]> = {};
    const hugeAirData: Record<string, Record<string, unknown[]>> = {};
    for (let i = 1; i <= 50; i += 1) {
      const id = String(1000 + i);
      hugeStationsData[id] = [
        id,
        `DEBE${String(i).padStart(3, "0")}`,
        `Berlin Messstation ${i} ${"Luftmessnetz ".repeat(12)}`,
        "Berlin",
        `B${i}`,
        "2000-01-01",
        null,
        "13.4",
        "52.5",
        "3",
        "1",
        "1",
        "BE",
        "Berlin",
        "urban area",
        "urban",
        "background",
        "Str.",
        "1",
        "10115",
      ];
      hugeAirData[id] = {
        "2026-12-16 00:00:00": [
          "2026-12-16 01:00:00",
          2,
          0,
          [9, 20, 2, "2.0"],
          [1, 35, 2, "2.1"],
          [5, 45, 2, "2.2"],
          [3, 80, 2, "2.1"],
        ],
      };
    }

    vi.stubGlobal(
      "fetch",
      createUbaFetchMock({
        stations: { data: hugeStationsData },
        airquality: { data: hugeAirData },
      }),
    );

    const hugeHarness = await createAirHarness();
    try {
      const hugeRes = await hugeHarness.client.callTool({
        name: "de_air_quality",
        arguments: { limit: 50 },
      });
      expect(hugeRes.isError).toBeUndefined();
      const rawText = (hugeRes.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(hugeHarness.ctx.config.maxResponseChars);
      expect(parseToolPayload<{ truncated?: boolean }>(hugeRes).truncated).toBe(true);
    } finally {
      await hugeHarness.close();
    }
  });
});
