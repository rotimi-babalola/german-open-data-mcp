import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { weatherTool } from "../../../src/packs/weather-safety/brightsky.js";
import { officialWarningsTool } from "../../../src/packs/weather-safety/nina.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

function createWeatherHarness() {
  return createToolTestHarness({
    packId: "weather",
    tools: [weatherTool],
    serverName: "test-weather",
  });
}

function createNinaHarness() {
  return createToolTestHarness({
    packId: "weather",
    tools: [officialWarningsTool],
    serverName: "test-nina",
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_weather via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_weather with read-only MCP annotations and expected input schema", async () => {
    const harness = await createWeatherHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_weather");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      expect(Object.keys(tools[0]?.inputSchema.properties ?? {}).sort()).toEqual([
        "city",
        "date",
        "includeAlerts",
        "lat",
        "lon",
      ]);
    } finally {
      await harness.close();
    }
  });

  it("fetches current weather and active DWD alerts for explicit lat/lon, normalizes windowed metrics, and sorts alerts by severity with German-first fallback", async () => {
    const currentFixture = loadJsonFixture("weather-safety/brightsky-current-berlin.json");
    const alertsFixture = loadJsonFixture("weather-safety/brightsky-alerts-berlin.json");

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://api.brightsky.dev" && url.pathname === "/current_weather") {
        return Promise.resolve(jsonResponse(currentFixture));
      }
      if (url.origin === "https://api.brightsky.dev" && url.pathname === "/alerts") {
        return Promise.resolve(jsonResponse(alertsFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.52, lon: 13.405 },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const calledUrls = fetchMock.mock.calls.map(([arg]) => new URL(String(arg)));
      const currentUrl = calledUrls.find((u) => u.pathname === "/current_weather");
      const alertsUrl = calledUrls.find((u) => u.pathname === "/alerts");
      expect(currentUrl?.searchParams.get("lat")).toBe("52.52");
      expect(currentUrl?.searchParams.get("lon")).toBe("13.405");
      expect(currentUrl?.searchParams.get("tz")).toBe("Europe/Berlin");
      expect(alertsUrl?.searchParams.get("lat")).toBe("52.52");
      expect(alertsUrl?.searchParams.get("lon")).toBe("13.405");

      const payload = parseToolPayload(result);
      expect(payload.source).toBe("api.brightsky.dev");
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        mode: "current",
        location: { lat: 52.52, lon: 13.405 },
        station: {
          name: "Berlin-Tempelhof",
          distanceMeters: 5840,
          observationType: "synop",
        },
        current: {
          timestamp: "2026-07-15T14:20:00+02:00",
          temperatureC: 23.4,
          relativeHumidityPct: 52,
          precipitationMm: 0.2,
          windSpeedKmh: 16.2,
          windDirectionDeg: 270,
          windGustSpeedKmh: 28.8,
          cloudCoverPct: 38,
          visibilityM: 25000,
          pressureMslHpa: 1016.8,
          condition: "dry",
          icon: "partly-cloudy-day",
        },
        alerts: [
          {
            id: "2.49.0.0.276.0.DWD.PVW.1721041200000.severe",
            event: "SCHWERES GEWITTER",
            severity: "severe",
            urgency: "immediate",
            headline: "Amtliche UNWETTERWARNUNG vor SCHWEREM GEWITTER",
            description: "Starkregen und Hagel treten auf.",
            instruction: "Suchen Sie Schutz in geschlossenen Räumen.",
            onsetIso: "2026-07-15T14:00:00+02:00",
            expiresIso: "2026-07-15T19:00:00+02:00",
          },
          {
            id: "2.49.0.0.276.0.DWD.PVW.1721041200000.moderate-en",
            event: "HEAVY RAIN",
            severity: "moderate",
            urgency: "expected",
            headline: "Official WARNING of HEAVY RAIN",
            description: "Rainfall between 20 and 35 l/m2.",
            instruction: "Avoid flooded underpasses.",
            onsetIso: "2026-07-15T13:00:00+02:00",
            expiresIso: "2026-07-15T18:00:00+02:00",
          },
          {
            id: "2.49.0.0.276.0.DWD.PVW.1721041200000.minor",
            event: "WINDBÖEN",
            severity: "minor",
            urgency: "immediate",
            headline: "Amtliche WARNUNG vor WINDBÖEN",
            description: "Es treten Windböen mit Geschwindigkeiten bis 60 km/h auf.",
            onsetIso: "2026-07-15T15:00:00+02:00",
            expiresIso: "2026-07-15T20:00:00+02:00",
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("resolves city via Photon when lat/lon are omitted, surfaces resolvedPlace, reuses Photon cache on repeat city calls, and skips Photon when lat/lon are also supplied", async () => {
    const photonFixture = loadJsonFixture("geo-calendar/photon-forward-berlin.json");
    const currentFixture = loadJsonFixture("weather-safety/brightsky-current-berlin.json");
    const datedFixture = loadJsonFixture("weather-safety/brightsky-weather-dated.json");

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://photon.komoot.io" && url.pathname === "/api/") {
        return Promise.resolve(jsonResponse(photonFixture));
      }
      if (url.origin === "https://api.brightsky.dev" && url.pathname === "/current_weather") {
        return Promise.resolve(jsonResponse(currentFixture));
      }
      if (url.origin === "https://api.brightsky.dev" && url.pathname === "/weather") {
        return Promise.resolve(jsonResponse(datedFixture));
      }
      if (url.origin === "https://api.brightsky.dev" && url.pathname === "/alerts") {
        return Promise.resolve(jsonResponse({ alerts: [] }));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const cityResult = await harness.client.callTool({
        name: "de_weather",
        arguments: { city: "Berlin" },
      });
      expect(cityResult.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const cityPayload = parseToolPayload(cityResult);
      expect(cityPayload.data).toMatchObject({
        mode: "current",
        location: {
          lat: 52.520008,
          lon: 13.404954,
          resolvedPlace: {
            label: "Berlin, Deutschland",
            name: "Berlin",
            city: "Berlin",
            state: "Berlin",
          },
        },
        alerts: [],
      });

      // Repeat city query for a dated forecast reuses Photon's 1-hour cache (0 new Photon calls)
      const repeatCityResult = await harness.client.callTool({
        name: "de_weather",
        arguments: { city: "Berlin", date: "2026-07-15", includeAlerts: false },
      });
      expect(repeatCityResult.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(4);

      // Explicit lat/lon + city skips Photon completely
      const coordsAndCityResult = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 48.1351, lon: 11.582, city: "München" },
      });
      expect(coordsAndCityResult.isError).toBeUndefined();
      const photonCalls = fetchMock.mock.calls.filter(
        ([arg]) => new URL(String(arg)).origin === "https://photon.komoot.io",
      );
      expect(photonCalls).toHaveLength(1);
      expect(parseToolPayload(coordsAndCityResult).data).toMatchObject({
        location: { lat: 48.1351, lon: 11.582 },
      });
    } finally {
      await harness.close();
    }
  });

  it("returns structured INVALID_INPUT without calling Bright Sky when city cannot be resolved via Photon", async () => {
    const emptyPhoton = loadJsonFixture("geo-calendar/photon-empty.json");
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://photon.komoot.io") {
        return Promise.resolve(jsonResponse(emptyPhoton));
      }
      return Promise.reject(new Error(`Bright Sky should not be called: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_weather",
        arguments: { city: "AtlantisUnbekannt" },
      });

      expect(result.isError).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const payload = parseToolPayload<{
        source: string;
        error: { code: string; message: string; issues?: Array<{ path: string; message: string }> };
      }>(result);
      expect(payload.source).toBe("api.brightsky.dev");
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.message).toContain("AtlantisUnbekannt");
    } finally {
      await harness.close();
    }
  });

  it("queries /weather with date and tz=Europe/Berlin, builds a daily summary + hourly entries, handles empty arrays, and skips /alerts when includeAlerts is false", async () => {
    const datedFixture = loadJsonFixture("weather-safety/brightsky-weather-dated.json");

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://api.brightsky.dev" && url.pathname === "/weather") {
        if (url.searchParams.get("date") === "2026-07-16") {
          return Promise.resolve(jsonResponse({ weather: [], sources: [] }));
        }
        return Promise.resolve(jsonResponse(datedFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.52, lon: 13.405, date: "2026-07-15", includeAlerts: false },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://api.brightsky.dev/weather");
      expect(calledUrl.searchParams.get("date")).toBe("2026-07-15");
      expect(calledUrl.searchParams.get("tz")).toBe("Europe/Berlin");

      const payload = parseToolPayload(result);
      expect(payload.source).toBe("api.brightsky.dev");
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        mode: "dated",
        date: "2026-07-15",
        location: { lat: 52.52, lon: 13.405 },
        station: {
          name: "Berlin-Tempelhof",
          distanceMeters: 5840,
          observationType: "forecast",
        },
        summary: {
          hourCount: 3,
          minTempC: 16.5,
          maxTempC: 24.8,
          totalPrecipitationMm: 2,
          maxWindSpeedKmh: 19.8,
          maxWindGustSpeedKmh: 34.2,
          dominantCondition: "rain",
          dominantIcon: "rain",
        },
        hourly: [
          {
            timestamp: "2026-07-15T06:00:00+02:00",
            temperatureC: 16.5,
            precipitationMm: 0,
            windSpeedKmh: 10.4,
            visibilityM: 30000,
            condition: "dry",
            icon: "partly-cloudy-day",
          },
          {
            timestamp: "2026-07-15T12:00:00+02:00",
            temperatureC: 24.8,
            precipitationMm: 1.4,
            windSpeedKmh: 19.8,
            visibilityM: 14000,
            condition: "rain",
            icon: "rain",
          },
          {
            timestamp: "2026-07-15T18:00:00+02:00",
            temperatureC: 21.2,
            precipitationMm: 0.6,
            windSpeedKmh: 15,
            condition: "rain",
            icon: "rain",
          },
        ],
      });

      const emptyDated = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.52, lon: 13.405, date: "2026-07-16", includeAlerts: false },
      });
      expect(emptyDated.isError).toBeUndefined();
      expect(parseToolPayload(emptyDated).data).toEqual({
        mode: "dated",
        date: "2026-07-16",
        location: { lat: 52.52, lon: 13.405 },
        summary: null,
        hourly: [],
      });
    } finally {
      await harness.close();
    }
  });

  it("rejects missing location, partial lat/lon, out-of-range coordinates, invalid dates, and short city before touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const invalidCases = [
        {},
        { lat: 52.52 },
        { lon: 13.405 },
        { lat: 52.52, city: "Berlin" },
        { lat: 95, lon: 13.405 },
        { lat: 52.52, lon: 190 },
        { city: "A" },
        { lat: 52.52, lon: 13.405, date: "2026-02-30" },
        { lat: 52.52, lon: 13.405, date: "15-07-2026" },
      ];

      for (const args of invalidCases) {
        const res = await harness.client.callTool({
          name: "de_weather",
          arguments: args,
        });
        expect(res.isError).toBe(true);
      }

      const directMissing = await weatherTool.execute({}, harness.ctx);
      expect(directMissing.isError).toBe(true);
      const missingPayload = parseToolPayload<{ source: string; error: { code: string } }>(
        directMissing,
      );
      expect(missingPayload.source).toBe("api.brightsky.dev");
      expect(missingPayload.error.code).toBe("INVALID_INPUT");

      const directPartial = await weatherTool.execute({ lat: 52.52 }, harness.ctx);
      expect(directPartial.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(directPartial).error.code).toBe(
        "INVALID_INPUT",
      );

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("caches Bright Sky weather for 10 min (600s) and alerts for 3 min (180s) independently", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));

    const currentFixture = loadJsonFixture("weather-safety/brightsky-current-berlin.json");
    const alertsFixture = loadJsonFixture("weather-safety/brightsky-alerts-berlin.json");

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/current_weather") {
        return Promise.resolve(jsonResponse(currentFixture));
      }
      if (url.pathname === "/alerts") {
        return Promise.resolve(jsonResponse(alertsFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const first = parseToolPayload(
        await harness.client.callTool({
          name: "de_weather",
          arguments: { lat: 52.52, lon: 13.405 },
        }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Within 3 min: both weather and alerts hit cache
      vi.advanceTimersByTime(179_000);
      const second = parseToolPayload(
        await harness.client.callTool({
          name: "de_weather",
          arguments: { lat: 52.52, lon: 13.405 },
        }),
      );
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Past 3 min (181s total), before 10 min: alerts re-fetches, weather still cached
      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        await harness.client.callTool({
          name: "de_weather",
          arguments: { lat: 52.52, lon: 13.405 },
        }),
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(new URL(String(fetchMock.mock.calls[2]?.[0])).pathname).toBe("/alerts");

      // Past 10 min (601s total): both weather and alerts re-fetch
      vi.advanceTimersByTime(420_000);
      const fourth = parseToolPayload(
        await harness.client.callTool({
          name: "de_weather",
          arguments: { lat: 52.52, lon: 13.405 },
        }),
      );
      expect(fourth.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(5);
    } finally {
      await harness.close();
    }
  });

  it("converts upstream 4xx, 5xx, timeout, and schema errors cleanly and truncates oversized payloads within maxResponseChars", async () => {
    const timeoutError = new Error("Request timed out");
    timeoutError.name = "TimeoutError";

    const hugeAlerts = {
      alerts: Array.from({ length: 80 }, (_, index) => ({
        id: index + 1,
        alert_id: `dwd.alert.${index + 1}`,
        severity: "moderate",
        event_de: `Wetterereignis ${index + 1}`,
        headline_de: `Amtliche Warnung Nr. ${index + 1}`,
        description_de: "Detaillierte Wetterbeschreibung ".repeat(15),
        onset: "2026-07-15T12:00:00+02:00",
        expires: "2026-07-15T18:00:00+02:00",
      })),
    };
    const currentFixture = loadJsonFixture("weather-safety/brightsky-current-berlin.json");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ detail: "Not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ detail: "Server error" }, 503))
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(jsonResponse({ unexpected: true }, 200))
      .mockImplementation((input: string | URL) => {
        const url = new URL(String(input));
        if (url.pathname === "/current_weather") {
          return Promise.resolve(jsonResponse(currentFixture));
        }
        if (url.pathname === "/alerts") {
          return Promise.resolve(jsonResponse(hugeAlerts));
        }
        return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
      });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      const err404 = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.1, lon: 13.1, includeAlerts: false },
      });
      expect(err404.isError).toBe(true);
      expect(
        parseToolPayload<{ error: { code: string; status: number } }>(err404).error,
      ).toMatchObject({ code: "UPSTREAM_CLIENT_ERROR", status: 404 });

      const err503 = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.2, lon: 13.2, includeAlerts: false },
      });
      expect(err503.isError).toBe(true);
      expect(
        parseToolPayload<{ error: { code: string; status: number } }>(err503).error,
      ).toMatchObject({ code: "UPSTREAM_SERVER_ERROR", status: 503 });

      const errTimeout = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.3, lon: 13.3, includeAlerts: false },
      });
      expect(errTimeout.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(errTimeout).error.code).toBe(
        "UPSTREAM_TIMEOUT",
      );

      const errSchema = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.4, lon: 13.4, includeAlerts: false },
      });
      expect(errSchema.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(errSchema).error.code).toBe(
        "UPSTREAM_SCHEMA_ERROR",
      );

      const hugeRes = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.5, lon: 13.5, includeAlerts: true },
      });
      expect(hugeRes.isError).toBeUndefined();
      const rawText = (hugeRes.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      expect(parseToolPayload<{ truncated?: boolean }>(hugeRes).truncated).toBe(true);
    } finally {
      await harness.close();
    }
  });
});

describe("de_official_warnings via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_official_warnings with read-only MCP annotations and expected input schema", async () => {
    const harness = await createNinaHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_official_warnings");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      const props = tools[0]?.inputSchema.properties as
        Record<string, { enum?: string[] }> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual([
        "ars",
        "limit",
        "query",
        "severity",
        "source",
      ]);
      expect(props?.source?.enum).toEqual(["all", "mowas", "dwd", "lhp", "police", "katwarn"]);
      expect(props?.severity?.enum).toEqual(["Extreme", "Severe", "Moderate", "Minor"]);
    } finally {
      await harness.close();
    }
  });

  it("routes 12-digit ars to /dashboard/{districtArs}.json, normalizes municipal ARS suffix, excludes cancellations, sorts by severity then sentIso, and supports source filtering", async () => {
    const munichFixture = loadJsonFixture("weather-safety/nina-dashboard-munich.json");
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.href === "https://warnung.bund.de/api31/dashboard/091620000000.json") {
        return Promise.resolve(jsonResponse(munichFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createNinaHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { ars: "091620000123" },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const payload = parseToolPayload(result);
      expect(payload.source).toBe("warnung.bund.de");
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        mode: "ars",
        ars: "091620000123",
        districtArs: "091620000000",
        count: 3,
        totalMatched: 3,
        warnings: [
          {
            id: "mow.DE-BY-M-W120-20260715-001",
            source: "mowas",
            severity: "Severe",
            headline: "Trinkwasserverunreinigung im Stadtgebiet München",
            sentIso: "2026-07-15T11:30:00+02:00",
            expiresIso: "2026-07-15T20:00:00+02:00",
          },
          {
            id: "dwd.2.49.0.0.276.0.DWD.PVW.20260715.002",
            source: "dwd",
            severity: "Moderate",
            headline: "Amtliche WARNUNG vor STARKEM GEWITTER",
            sentIso: "2026-07-15T13:00:00+02:00",
            expiresIso: null,
          },
          {
            id: "pol.DE-BY-M-20260715-003",
            source: "police",
            severity: "Minor",
            headline: "Großeinsatz der Polizei am Hauptbahnhof",
            sentIso: "2026-07-15T12:15:00+02:00",
            expiresIso: null,
          },
        ],
      });

      // Combining ars with source filter narrows cached dashboard warnings without re-fetching
      const filteredBySource = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { ars: "091620000000", source: "police" },
      });
      expect(filteredBySource.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const filteredPayload = parseToolPayload(filteredBySource);
      expect(filteredPayload.cached).toBe(true);
      expect(filteredPayload.data).toEqual({
        mode: "ars",
        ars: "091620000000",
        districtArs: "091620000000",
        count: 1,
        totalMatched: 1,
        warnings: [
          {
            id: "pol.DE-BY-M-20260715-003",
            source: "police",
            severity: "Minor",
            headline: "Großeinsatz der Polizei am Hauptbahnhof",
            sentIso: "2026-07-15T12:15:00+02:00",
            expiresIso: null,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("fans out across all 5 mapData.json feeds by default, deduplicates by highest version, excludes cancellations, supports query/severity/limit, and routes single-source requests cleanly", async () => {
    const fixturesByPath: Record<string, unknown> = {
      "/api31/mowas/mapData.json": loadJsonFixture("weather-safety/nina-mapdata-mowas.json"),
      "/api31/dwd/mapData.json": loadJsonFixture("weather-safety/nina-mapdata-dwd.json"),
      "/api31/lhp/mapData.json": loadJsonFixture("weather-safety/nina-mapdata-lhp.json"),
      "/api31/police/mapData.json": loadJsonFixture("weather-safety/nina-mapdata-police.json"),
      "/api31/katwarn/mapData.json": loadJsonFixture("weather-safety/nina-mapdata-katwarn.json"),
    };

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://warnung.bund.de" && url.pathname in fixturesByPath) {
        return Promise.resolve(jsonResponse(fixturesByPath[url.pathname]));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createNinaHarness();
    try {
      const allResult = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: {},
      });
      expect(allResult.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(5);

      const allPayload = parseToolPayload(allResult);
      expect(allPayload.source).toBe("warnung.bund.de");
      expect(allPayload.cached).toBe(false);
      expect(allPayload.data).toEqual({
        mode: "feeds",
        sources: ["mowas", "dwd", "lhp", "police", "katwarn"],
        count: 6,
        totalMatched: 6,
        warnings: [
          {
            id: "mow.DE-NW-K-20260715-101",
            source: "mowas",
            severity: "Extreme",
            headline: "Großbrand mit starker Rauchentwicklung in Köln",
            sentIso: "2026-07-15T10:00:00+02:00",
            expiresIso: "2026-07-15T22:00:00+02:00",
          },
          {
            id: "shared.DE-20260715-DUP",
            source: "mowas",
            severity: "Severe",
            headline: "Aktualisierte Sturmwarnung Norddeutschland (v3)",
            sentIso: "2026-07-15T12:45:00+02:00",
            expiresIso: "2026-07-15T18:00:00+02:00",
          },
          {
            id: "lhp.DE-SN-ELBE-20260715-301",
            source: "lhp",
            severity: "Severe",
            headline: "Hochwasserwarnung Elbe Dresden",
            sentIso: "2026-07-15T09:15:00+02:00",
            expiresIso: "2026-07-16T09:15:00+02:00",
          },
          {
            id: "dwd.DE-HH-20260715-202",
            source: "dwd",
            severity: "Moderate",
            headline: "Amtliche WARNUNG vor STURMBÖEN in Hamburg",
            sentIso: "2026-07-15T13:30:00+02:00",
            expiresIso: "2026-07-15T21:00:00+02:00",
          },
          {
            id: "kat.DE-HE-F-20260715-501",
            source: "katwarn",
            severity: "Moderate",
            headline: "Water supply interruption in Frankfurt",
            sentIso: "2026-07-15T12:00:00+02:00",
            expiresIso: null,
          },
          {
            id: "pol.DE-BE-20260715-401",
            source: "police",
            severity: "Minor",
            headline: "Polizeimeldung: Kampfmittelfund in Berlin-Mitte",
            sentIso: "2026-07-15T14:00:00+02:00",
            expiresIso: null,
          },
        ],
      });

      // Query + limit filtering against cached feeds
      const queryLimited = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { query: "sturm", limit: 1 },
      });
      expect(queryLimited.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(parseToolPayload(queryLimited)).toMatchObject({
        cached: true,
        data: {
          count: 1,
          totalMatched: 2,
          warnings: [{ id: "shared.DE-20260715-DUP" }],
        },
      });

      // Severity filtering
      const severeOnly = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { severity: "Severe" },
      });
      expect(parseToolPayload(severeOnly).data).toMatchObject({
        count: 2,
        totalMatched: 2,
        warnings: [{ id: "shared.DE-20260715-DUP" }, { id: "lhp.DE-SN-ELBE-20260715-301" }],
      });

      // Zero-match keyword filter returns normal non-error empty list
      const zeroMatches = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { query: "unmatched-keyword-xyz" },
      });
      expect(zeroMatches.isError).toBeUndefined();
      expect(parseToolPayload(zeroMatches).data).toEqual({
        mode: "feeds",
        sources: ["mowas", "dwd", "lhp", "police", "katwarn"],
        count: 0,
        totalMatched: 0,
        warnings: [],
      });
    } finally {
      await harness.close();
    }

    // Fresh harness verifies single-source request hits only /police/mapData.json
    fetchMock.mockClear();
    const singleHarness = await createNinaHarness();
    try {
      const policeOnly = await singleHarness.client.callTool({
        name: "de_official_warnings",
        arguments: { source: "police" },
      });
      expect(policeOnly.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        "https://warnung.bund.de/api31/police/mapData.json",
      );
      expect(parseToolPayload(policeOnly).data).toMatchObject({
        mode: "feeds",
        sources: ["police"],
        count: 1,
        totalMatched: 1,
      });
    } finally {
      await singleHarness.close();
    }
  });

  it("degrades gracefully in 'all' mode when a subset of feeds fail, and returns structured isError when all feeds or a single feed fail", async () => {
    const mowasFixture = loadJsonFixture("weather-safety/nina-mapdata-mowas.json");
    const dwdFixture = loadJsonFixture("weather-safety/nina-mapdata-dwd.json");
    const policeFixture = loadJsonFixture("weather-safety/nina-mapdata-police.json");
    const katwarnFixture = loadJsonFixture("weather-safety/nina-mapdata-katwarn.json");

    const partialMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/api31/mowas/mapData.json") {
        return Promise.resolve(jsonResponse(mowasFixture));
      }
      if (url.pathname === "/api31/dwd/mapData.json") {
        return Promise.resolve(jsonResponse(dwdFixture));
      }
      if (url.pathname === "/api31/lhp/mapData.json") {
        return Promise.resolve(jsonResponse({ error: "unavailable" }, 503));
      }
      if (url.pathname === "/api31/police/mapData.json") {
        return Promise.resolve(jsonResponse(policeFixture));
      }
      if (url.pathname === "/api31/katwarn/mapData.json") {
        return Promise.resolve(jsonResponse(katwarnFixture));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", partialMock);

    const partialHarness = await createNinaHarness();
    try {
      const result = await partialHarness.client.callTool({
        name: "de_official_warnings",
        arguments: {},
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<{
        data: {
          count: number;
          totalMatched: number;
          failedSources?: Array<{ source: string; code: string; message: string }>;
          warnings: Array<{ id: string }>;
        };
      }>(result);
      expect(payload.data.count).toBe(5);
      expect(payload.data.totalMatched).toBe(5);
      expect(payload.data.failedSources).toHaveLength(1);
      expect(payload.data.failedSources?.[0]).toMatchObject({
        source: "lhp",
        code: "UPSTREAM_SERVER_ERROR",
      });
    } finally {
      await partialHarness.close();
    }

    // All 5 feeds failing returns structured isError
    const allFailMock = vi.fn().mockResolvedValue(jsonResponse({ error: "down" }, 502));
    vi.stubGlobal("fetch", allFailMock);

    const failHarness = await createNinaHarness();
    try {
      const allFail = await failHarness.client.callTool({
        name: "de_official_warnings",
        arguments: {},
      });
      expect(allFail.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string; status: number } }>(allFail),
      ).toMatchObject({
        source: "warnung.bund.de",
        error: { code: "UPSTREAM_SERVER_ERROR", status: 502 },
      });

      const singleFail = await failHarness.client.callTool({
        name: "de_official_warnings",
        arguments: { source: "mowas" },
      });
      expect(singleFail.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(singleFail).error.code).toBe(
        "UPSTREAM_SERVER_ERROR",
      );

      const arsFail = await failHarness.client.callTool({
        name: "de_official_warnings",
        arguments: { ars: "091620000000" },
      });
      expect(arsFail.isError).toBe(true);
      expect(
        parseToolPayload<{ source: string; error: { code: string; status: number } }>(arsFail),
      ).toMatchObject({
        source: "warnung.bund.de",
        error: { code: "UPSTREAM_SERVER_ERROR", status: 502 },
      });
    } finally {
      await failHarness.close();
    }
  });

  it("handles empty results gracefully, caches NINA feeds for 3 min (180s), rejects invalid inputs pre-network, and truncates huge warning lists within maxResponseChars", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T14:00:00.000Z"));

    const hugeFeed = Array.from({ length: 100 }, (_, index) => ({
      id: `mow.DE-HUGE-${String(index + 1).padStart(3, "0")}`,
      version: 1,
      startDate: "2026-07-15T12:00:00+02:00",
      expiresDate: "2026-07-15T20:00:00+02:00",
      severity: "Moderate",
      type: "Alert",
      i18nTitle: {
        de: `Ausführliche amtliche Bevölkerungsschutzwarnung Nummer ${index + 1} mit sehr langem Informationstext ${"Detail ".repeat(25)}`,
      },
    }));

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/api31/dashboard/110000000000.json") {
        return Promise.resolve(jsonResponse([]));
      }
      if (url.pathname === "/api31/mowas/mapData.json") {
        return Promise.resolve(jsonResponse(hugeFeed));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createNinaHarness();
    try {
      // Pre-network validation checks (0 fetches)
      const invalidCases = [
        { ars: "12345" },
        { ars: "09162000000A" },
        { source: "invalid-feed" },
        { severity: "Critical" },
        { query: "   " },
        { limit: 0 },
        { limit: 101 },
      ];
      for (const args of invalidCases) {
        const res = await harness.client.callTool({
          name: "de_official_warnings",
          arguments: args,
        });
        expect(res.isError).toBe(true);
      }
      expect(fetchMock).not.toHaveBeenCalled();

      // Empty dashboard returns normal non-error payload + 3 min TTL cache
      const emptyFirst = parseToolPayload(
        await harness.client.callTool({
          name: "de_official_warnings",
          arguments: { ars: "110000000000" },
        }),
      );
      expect(emptyFirst.cached).toBe(false);
      expect(emptyFirst.data).toEqual({
        mode: "ars",
        ars: "110000000000",
        districtArs: "110000000000",
        count: 0,
        totalMatched: 0,
        warnings: [],
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(179_000);
      const emptySecond = parseToolPayload(
        await harness.client.callTool({
          name: "de_official_warnings",
          arguments: { ars: "110000000000" },
        }),
      );
      expect(emptySecond.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const emptyThird = parseToolPayload(
        await harness.client.callTool({
          name: "de_official_warnings",
          arguments: { ars: "110000000000" },
        }),
      );
      expect(emptyThird.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Oversized warning feed truncates safely within maxResponseChars
      const hugeRes = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { source: "mowas", limit: 100 },
      });
      expect(hugeRes.isError).toBeUndefined();
      const rawText = (hugeRes.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      expect(parseToolPayload<{ truncated?: boolean }>(hugeRes).truncated).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("canonicalizes unknown severities to 'Unknown' and prefers sent over startDate on mapData feeds", async () => {
    const edgeFeed = [
      {
        id: "kat.DE-EDGE-001",
        version: 1,
        sent: "2026-07-15T15:00:00+02:00",
        startDate: "2026-07-15T14:00:00+02:00",
        severity: "UNRECOGNIZED",
        type: "Alert",
        i18nTitle: { de: "Sonderhinweis ohne bekannte Schwere" },
      },
    ];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(edgeFeed));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createNinaHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_official_warnings",
        arguments: { source: "katwarn" },
      });
      expect(result.isError).toBeUndefined();
      expect(parseToolPayload(result).data).toMatchObject({
        count: 1,
        warnings: [
          {
            id: "kat.DE-EDGE-001",
            source: "katwarn",
            severity: "Unknown",
            headline: "Sonderhinweis ohne bekannte Schwere",
            sentIso: "2026-07-15T15:00:00+02:00",
            expiresIso: null,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });
});
