import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { BUNDESLAND_CODES } from "../../../src/packs/geo-calendar/bundesland.js";
import { airQualityTool } from "../../../src/packs/weather-safety/uba-air.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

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
  networksErrorStatus?: number;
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
      if (overrides?.networksErrorStatus !== undefined) {
        return Promise.resolve(
          jsonResponse({ error: "unavailable" }, overrides.networksErrorStatus),
        );
      }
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

describe("de_air_quality via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_air_quality with read-only annotations, expected schema, Europe/Berlin lookback query, normalized LQI ratings & PM2->PM2.5, excludes inactive stations, and ranks worst air quality first", async () => {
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
        timezone: "Europe/Berlin",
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

  it("filters by city, state, pollutant, and limit while reusing cached UBA responses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:15:00.000Z"));

    const fetchMock = createUbaFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAirHarness();
    try {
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

      const stateMiss = await harness.client.callTool({
        name: "de_air_quality",
        arguments: { state: "MV" },
      });
      expect(stateMiss.isError).toBeUndefined();
      expect(parseToolPayload(stateMiss).data).toEqual({
        filters: { state: "MV", pollutant: "all" },
        attribution: "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes",
        timezone: "Europe/Berlin",
        count: 0,
        totalMatched: 0,
        stations: [],
      });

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

  it("falls back to an earlier hour in the 6h lookback window when the newest hour is incomplete or lacks the requested pollutant", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:15:00.000Z"));

    const laggedAirquality = {
      data: {
        // Newest hour (15:00) only reports NO2; PM2.5 is still in the 14:00 hour
        "101": {
          "2026-12-16 13:00:00": [
            "2026-12-16 14:00:00",
            2,
            0,
            [9, 17, 2, "2.0"],
            [5, 22, 1, "1.2"],
          ],
          "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 1, 1, [5, 20, 1, "1.1"]],
        },
        // Newest hour only contains unmapped CO (id 2); earlier hour has O3
        "104": {
          "2026-12-16 13:00:00": ["2026-12-16 14:00:00", 0, 0, [3, 25, 0, "0.9"]],
          "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 0, 1, [2, 0.4, 0, "0.2"]],
        },
      },
    };

    vi.stubGlobal("fetch", createUbaFetchMock({ airquality: laggedAirquality }));
    const harness = await createAirHarness();
    try {
      const pm25Res = parseToolPayload<{
        data: {
          count: number;
          stations: Array<{
            stationId: string;
            measuredAt: string;
            pollutants: Array<{ pollutant: string; value: number }>;
          }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE", pollutant: "PM2.5" },
        }),
      );
      expect(pm25Res.data.count).toBe(1);
      expect(pm25Res.data.stations[0]).toMatchObject({
        stationId: "101",
        measuredAt: "2026-12-16 14:00:00",
        pollutants: [{ pollutant: "PM2.5", value: 17 }],
      });

      const allRes = parseToolPayload<{
        data: {
          count: number;
          stations: Array<{ stationId: string; measuredAt: string }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE", pollutant: "all" },
        }),
      );
      expect(allRes.data.count).toBe(2);
      const wedding = allRes.data.stations.find((s) => s.stationId === "104");
      expect(wedding?.measuredAt).toBe("2026-12-16 14:00:00");
    } finally {
      await harness.close();
    }
  });

  it("uses explicit indices strictly without positional drift and ignores non-ISO / 0000-00-00 activeTo sentinels", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:15:00.000Z"));

    // Columns intentionally reordered & omitting "station active to" and "station type name"
    const shiftedStations = {
      indices: [
        "station city",
        "station name",
        "station code",
        "station id",
        "station latitude",
        "station longitude",
        "network code",
      ],
      data: {
        "201": ["Berlin", "Berlin-Mitte", "DEBE901", "201", "52.52", "13.40", "BE"],
      },
    };
    const zeroDateStations = {
      indices: [
        "station id",
        "station code",
        "station name",
        "station city",
        "station active to",
        "network code",
      ],
      data: {
        "202": ["202", "DEBE902", "Berlin-ZeroDate", "Berlin", "0000-00-00", "BE"],
        "203": ["203", "DEBE903", "Berlin-Dash", "Berlin", "-", "BE"],
        "204": ["204", "DEBE904", "Berlin-Retired", "Berlin", "2024-01-01 00:00:00", "BE"],
      },
    };

    vi.stubGlobal(
      "fetch",
      createUbaFetchMock({
        stations: shiftedStations,
        airquality: {
          data: {
            "201": { "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 1, 0, [5, 19, 1, "1.1"]] },
          },
        },
      }),
    );
    const shiftedHarness = await createAirHarness();
    try {
      const res = parseToolPayload<{
        data: { count: number; stations: Array<Record<string, unknown>> };
      }>(
        await shiftedHarness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(res.data.count).toBe(1);
      expect(res.data.stations[0]).toMatchObject({
        stationId: "201",
        stationCode: "DEBE901",
        stationName: "Berlin-Mitte",
        city: "Berlin",
        state: "BE",
        coordinates: { lat: 52.52, lon: 13.4 },
      });
      expect(res.data.stations[0]?.stationType).toBeUndefined();
    } finally {
      await shiftedHarness.close();
    }

    vi.stubGlobal(
      "fetch",
      createUbaFetchMock({
        stations: zeroDateStations,
        airquality: {
          data: {
            "202": { "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 1, 0, [5, 19, 1, "1.1"]] },
            "203": { "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 1, 0, [5, 18, 1, "1.1"]] },
            "204": { "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 1, 0, [5, 17, 1, "1.1"]] },
          },
        },
      }),
    );
    const sentinelHarness = await createAirHarness();
    try {
      const res = parseToolPayload<{
        data: { count: number; stations: Array<{ stationId: string }> };
      }>(
        await sentinelHarness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(res.data.count).toBe(2);
      expect(res.data.stations.map((s) => s.stationId).sort()).toEqual(["202", "203"]);
    } finally {
      await sentinelHarness.close();
    }
  });

  it("supports components payloads wrapped in data, rejects malformed numeric component rows, and ranks null/out-of-range LQI stations last", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:15:00.000Z"));

    const wrappedComponents = {
      indices: ["component id", "component code", "component symbol", "component unit"],
      data: {
        "5": ["5", "NO2", "NO₂", "µg/m³"],
      },
    };
    const unknownLqiAir = {
      data: {
        "101": { "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 99, 0, [5, 14, null, "0"]] },
        "104": { "2026-12-16 14:00:00": ["2026-12-16 15:00:00", 0, 0, [5, 8, 0, "0.8"]] },
      },
    };

    vi.stubGlobal(
      "fetch",
      createUbaFetchMock({ components: wrappedComponents, airquality: unknownLqiAir }),
    );
    const wrappedHarness = await createAirHarness();
    try {
      const res = parseToolPayload<{
        data: {
          stations: Array<{
            stationId: string;
            airQualityIndex: number | null;
            rating: string;
          }>;
        };
      }>(
        await wrappedHarness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(res.data.stations.map((s) => s.stationId)).toEqual(["104", "101"]);
      expect(res.data.stations[1]).toMatchObject({
        airQualityIndex: null,
        rating: "unknown",
      });
    } finally {
      await wrappedHarness.close();
    }

    vi.stubGlobal(
      "fetch",
      createUbaFetchMock({
        components: {
          "1": ["1", "PM10", "PM₁₀", "µg/m³"],
          "5": { invalid: "not-a-row" },
        },
      }),
    );
    const invalidCompHarness = await createAirHarness();
    try {
      const res = await invalidCompHarness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(res.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(res).error.code).toBe(
        "UPSTREAM_SCHEMA_ERROR",
      );
    } finally {
      await invalidCompHarness.close();
    }
  });

  it("rolls Europe/Berlin lookback across midnight, caches readings for 15 min while keeping stations/components/networks cached for 60 min, and degrades gracefully if /networks/json fails", async () => {
    vi.useFakeTimers();
    // 2026-12-16 00:15 UTC == 2026-12-16 01:15 CET -> 6h lookback crosses into 2026-12-15 19:15 CET (time_from=20, time_to=2)
    vi.setSystemTime(new Date("2026-12-16T00:15:00.000Z"));

    const fetchMock = createUbaFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAirHarness();
    try {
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

      // Past 15 min (+2s = 901s): only airquality/json re-fetches (stations + components + networks remain cached for 60 min)
      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        await harness.client.callTool({
          name: "de_air_quality",
          arguments: { state: "BE" },
        }),
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(5);
    } finally {
      await harness.close();
    }

    // Best-effort /networks/json failure still succeeds via inline network codes and DE<STATE> prefixes
    vi.stubGlobal("fetch", createUbaFetchMock({ networksErrorStatus: 503 }));
    const degradedHarness = await createAirHarness();
    try {
      const res = await degradedHarness.client.callTool({
        name: "de_air_quality",
        arguments: { state: "HH" },
      });
      expect(res.isError).toBeUndefined();
      expect(parseToolPayload(res)).toMatchObject({
        cached: false,
        data: {
          count: 1,
          stations: [{ stationCode: "DEHH008", state: "HH" }],
        },
      });
    } finally {
      await degradedHarness.close();
    }
  });

  it("rejects invalid inputs pre-network with zero fetch calls", async () => {
    const fetchMock = createUbaFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAirHarness();
    try {
      for (const args of [
        { city: "   " },
        { state: "XX" },
        { pollutant: "CO2" },
        { limit: 0 },
        { limit: 51 },
      ]) {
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
    } finally {
      await harness.close();
    }
  });

  it("returns an empty non-error list for empty UBA data payloads", async () => {
    vi.stubGlobal("fetch", createUbaFetchMock({ airquality: { data: [], count: 0 } }));
    const harness = await createAirHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_air_quality",
        arguments: { city: "Berlin" },
      });
      expect(res.isError).toBeUndefined();
      expect(parseToolPayload(res).data).toEqual({
        filters: { city: "Berlin", pollutant: "all" },
        attribution: "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes",
        timezone: "Europe/Berlin",
        count: 0,
        totalMatched: 0,
        stations: [],
      });
    } finally {
      await harness.close();
    }
  });

  it("converts upstream HTTP 502 errors into UPSTREAM_SERVER_ERROR", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() => Promise.resolve(jsonResponse({ error: "bad gateway" }, 502))),
    );
    const harness = await createAirHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(res.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string; status: number } }>(res),
      ).toMatchObject({
        source: "luftdaten.umweltbundesamt.de",
        error: { code: "UPSTREAM_SERVER_ERROR", status: 502 },
      });
    } finally {
      await harness.close();
    }
  });

  it("converts malformed airquality payloads into UPSTREAM_SCHEMA_ERROR", async () => {
    vi.stubGlobal("fetch", createUbaFetchMock({ airquality: { unexpected: true } }));
    const harness = await createAirHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(res.isError).toBe(true);
      expect(parseToolPayload<{ source: string; error: { code: string } }>(res)).toMatchObject({
        source: "luftdaten.umweltbundesamt.de",
        error: { code: "UPSTREAM_SCHEMA_ERROR" },
      });
    } finally {
      await harness.close();
    }
  });

  it("converts upstream timeouts into UPSTREAM_TIMEOUT", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(createTimeoutError()));
    const harness = await createAirHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_air_quality",
        arguments: {},
      });
      expect(res.isError).toBe(true);
      expect(parseToolPayload<{ source: string; error: { code: string } }>(res)).toMatchObject({
        source: "luftdaten.umweltbundesamt.de",
        error: { code: "UPSTREAM_TIMEOUT" },
      });
    } finally {
      await harness.close();
    }
  });

  it("truncates oversized responses within maxResponseChars and keeps data.count synced with returned stations", async () => {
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

    const harness = await createAirHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_air_quality",
        arguments: { limit: 50 },
      });
      expect(res.isError).toBeUndefined();
      const rawText = (res.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const payload = parseToolPayload<{
        truncated?: boolean;
        data: { count: number; totalMatched: number; stations: unknown[] };
      }>(res);
      expect(payload.truncated).toBe(true);
      expect(payload.data.totalMatched).toBe(50);
      expect(payload.data.stations.length).toBeLessThan(50);
      expect(payload.data.count).toBe(payload.data.stations.length);
    } finally {
      await harness.close();
    }
  });
});
