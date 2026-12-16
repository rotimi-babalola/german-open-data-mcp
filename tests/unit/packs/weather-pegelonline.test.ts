import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { riverLevelsTool } from "../../../src/packs/weather-safety/pegelonline.js";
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

function createStationsFetchMock(
  body: unknown = loadJsonFixture("weather-safety/pegelonline-stations.json"),
) {
  return vi.fn().mockImplementation((input: string | URL) => {
    if (String(input) === PEGELONLINE_STATIONS_URL) {
      return Promise.resolve(jsonResponse(body));
    }
    return Promise.reject(new Error(`Unexpected URL: ${String(input)}`));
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
  it("registers de_river_levels with read-only annotations, expected schema, and ranks water-level stations high > low > normal > unknown while skipping non-W/offline gauges", async () => {
    const fetchMock = createStationsFetchMock();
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

  it("filters case-insensitively by river, station, and combined river+station while reusing the cached snapshot and enforcing limit", async () => {
    const fetchMock = createStationsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRiverHarness();
    try {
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

  it("skips WISKI -777 missing-value sentinels, preserves valid negative tidal levels, falls back to UNKNOWN river, and sorts defined km before missing km", async () => {
    const edgeStations = [
      {
        uuid: "00000000-0000-4000-8000-000000000001",
        shortname: "SENSOR-FAULT",
        longname: "SENSOR-FAULT",
        water: { shortname: "ELBE", longname: "ELBE" },
        timeseries: [
          {
            shortname: "W",
            unit: "cm",
            currentMeasurement: {
              timestamp: "2026-12-16T15:00:00+01:00",
              value: -777,
              trend: 0,
              stateMnwMhw: "normal",
            },
          },
        ],
      },
      {
        uuid: "00000000-0000-4000-8000-000000000002",
        shortname: "TIDAL-NO-KM",
        longname: "CUXHAVEN-NO-KM",
        km: null,
        water: { shortname: "ELBE", longname: "ELBE" },
        timeseries: [
          {
            shortname: "W",
            unit: "cm",
            currentMeasurement: {
              timestamp: "2026-12-16T15:00:00+01:00",
              value: -42.5,
              trend: -1,
              stateMnwMhw: "normal",
            },
          },
        ],
      },
      {
        uuid: "00000000-0000-4000-8000-000000000003",
        shortname: "TIDAL-WITH-KM",
        longname: "HAMBURG-ST-PAULI",
        km: 623.1,
        water: { shortname: "ELBE", longname: "ELBE" },
        timeseries: [
          {
            shortname: "W",
            unit: "cm",
            currentMeasurement: {
              timestamp: "2026-12-16T15:00:00+01:00",
              value: 120,
              trend: 0,
              stateMnwMhw: "normal",
            },
          },
        ],
      },
      {
        uuid: "00000000-0000-4000-8000-000000000004",
        shortname: "NO-WATER",
        longname: "NO-WATER",
        water: null,
        timeseries: [
          {
            shortname: "W",
            unit: "cm",
            currentMeasurement: {
              timestamp: "2026-12-16T15:00:00+01:00",
              value: 200,
              stateMnwMhw: "normal",
            },
          },
        ],
      },
    ];

    vi.stubGlobal("fetch", createStationsFetchMock(edgeStations));
    const harness = await createRiverHarness();
    try {
      const payload = parseToolPayload<{
        data: {
          count: number;
          stations: Array<{ station: string; river: string; level: number; km?: number }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_river_levels",
          arguments: {},
        }),
      );
      expect(payload.data.count).toBe(3);
      expect(payload.data.stations.map((s) => s.station)).toEqual([
        "HAMBURG-ST-PAULI",
        "CUXHAVEN-NO-KM",
        "NO-WATER",
      ]);
      expect(payload.data.stations[1]?.level).toBe(-42.5);
      expect(payload.data.stations[2]?.river).toBe("UNKNOWN");
    } finally {
      await harness.close();
    }
  });

  it("rejects invalid inputs pre-network with zero fetch calls", async () => {
    const fetchMock = createStationsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRiverHarness();
    try {
      for (const args of [{ river: "   " }, { station: "" }, { limit: 0 }, { limit: 101 }]) {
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
    } finally {
      await harness.close();
    }
  });

  it("caches PEGELONLINE snapshots for 10 minutes (600s) and re-fetches after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T15:30:00.000Z"));

    const fetchMock = createStationsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRiverHarness();
    try {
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
  });

  it("converts upstream HTTP 503 errors into structured UPSTREAM_SERVER_ERROR", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "down" }, 503)));
    const harness = await createRiverHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_river_levels",
        arguments: { river: "RHEIN" },
      });
      expect(res.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string; status: number } }>(res),
      ).toMatchObject({
        source: "pegelonline.wsv.de",
        error: { code: "UPSTREAM_SERVER_ERROR", status: 503 },
      });
    } finally {
      await harness.close();
    }
  });

  it("converts malformed upstream payloads into UPSTREAM_SCHEMA_ERROR", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ unexpected: true })));
    const harness = await createRiverHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_river_levels",
        arguments: {},
      });
      expect(res.isError).toBe(true);
      expect(parseToolPayload<{ source: string; error: { code: string } }>(res)).toMatchObject({
        source: "pegelonline.wsv.de",
        error: { code: "UPSTREAM_SCHEMA_ERROR" },
      });
    } finally {
      await harness.close();
    }
  });

  it("converts upstream timeouts into UPSTREAM_TIMEOUT", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(createTimeoutError()));
    const harness = await createRiverHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_river_levels",
        arguments: { river: "RHEIN" },
      });
      expect(res.isError).toBe(true);
      expect(parseToolPayload<{ source: string; error: { code: string } }>(res)).toMatchObject({
        source: "pegelonline.wsv.de",
        error: { code: "UPSTREAM_TIMEOUT" },
      });
    } finally {
      await harness.close();
    }
  });

  it("truncates oversized station lists within maxResponseChars and keeps data.count synced with returned stations", async () => {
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
    vi.stubGlobal("fetch", createStationsFetchMock(hugeStations));
    const harness = await createRiverHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_river_levels",
        arguments: { limit: 100 },
      });
      expect(res.isError).toBeUndefined();
      const rawText = (res.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const payload = parseToolPayload<{
        truncated?: boolean;
        data: { count: number; totalMatched: number; stations: unknown[] };
      }>(res);
      expect(payload.truncated).toBe(true);
      expect(payload.data.totalMatched).toBe(100);
      expect(payload.data.stations.length).toBeLessThan(100);
      expect(payload.data.count).toBe(payload.data.stations.length);
    } finally {
      await harness.close();
    }
  });
});
