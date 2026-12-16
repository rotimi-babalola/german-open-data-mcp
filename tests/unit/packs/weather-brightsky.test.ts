import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { weatherTool } from "../../../src/packs/weather-safety/brightsky.js";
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

  it("fetches current weather and active DWD alerts with tz=Europe/Berlin, normalizes windowed metrics, and sorts alerts by severity with German-first fallback", async () => {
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
      expect(alertsUrl?.searchParams.get("tz")).toBe("Europe/Berlin");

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

  it("sorts equal-severity alerts chronologically across mixed timezone offsets and handles null current weather", async () => {
    const mixedOffsetAlerts = {
      alerts: [
        {
          id: 1,
          alert_id: "later-utc",
          severity: "moderate",
          event_de: "Später (12:30Z = 14:30 CEST)",
          onset: "2026-07-15T12:30:00Z",
        },
        {
          id: 2,
          alert_id: "earlier-cest",
          severity: "moderate",
          event_de: "Früher (13:00+02:00 = 11:00Z)",
          onset: "2026-07-15T13:00:00+02:00",
        },
      ],
    };

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/current_weather") {
        return Promise.resolve(jsonResponse({ weather: null, sources: [] }));
      }
      if (url.pathname === "/alerts") {
        return Promise.resolve(jsonResponse(mixedOffsetAlerts));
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
      const payload = parseToolPayload<{
        data: { current: unknown; alerts: Array<{ id: string }> };
      }>(result);
      expect(payload.data.current).toBeNull();
      expect(payload.data.alerts.map((a) => a.id)).toEqual(["earlier-cest", "later-utc"]);
    } finally {
      await harness.close();
    }
  });

  it("resolves city via Photon, reports cached: false when Photon is cold even if Bright Sky is warm, reuses Photon cache, and skips Photon when lat/lon are supplied", async () => {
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
      // Pre-warm Bright Sky cache for Berlin's exact Photon coordinates
      const warmRes = parseToolPayload(
        await harness.client.callTool({
          name: "de_weather",
          arguments: { lat: 52.520008, lon: 13.404954 },
        }),
      );
      expect(warmRes.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Cold Photon lookup + warm Bright Sky caches must report cached: false
      const cityResult = await harness.client.callTool({
        name: "de_weather",
        arguments: { city: "Berlin" },
      });
      expect(cityResult.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const cityPayload = parseToolPayload(cityResult);
      expect(cityPayload.cached).toBe(false);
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

      // Second city lookup hits both Photon and Bright Sky caches -> cached: true
      const warmCityPayload = parseToolPayload(
        await harness.client.callTool({
          name: "de_weather",
          arguments: { city: "Berlin" },
        }),
      );
      expect(warmCityPayload.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);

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

  it("degrades gracefully with alertsError and cached: false when /alerts fails while weather succeeds", async () => {
    const currentFixture = loadJsonFixture("weather-safety/brightsky-current-berlin.json");
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/current_weather") {
        return Promise.resolve(jsonResponse(currentFixture));
      }
      if (url.pathname === "/alerts") {
        return Promise.resolve(jsonResponse({ detail: "Alerts unavailable" }, 503));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherHarness();
    try {
      // Pre-warm /current_weather so the second call has cached weather + failing live alerts
      await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.52, lon: 13.405, includeAlerts: false },
      });

      const result = await harness.client.callTool({
        name: "de_weather",
        arguments: { lat: 52.52, lon: 13.405, includeAlerts: true },
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<{
        cached: boolean;
        data: {
          mode: string;
          current: { temperatureC: number };
          alerts?: unknown;
          alertsError?: { code: string; message: string };
        };
      }>(result);
      expect(payload.cached).toBe(false);
      expect(payload.data.mode).toBe("current");
      expect(payload.data.current.temperatureC).toBe(23.4);
      expect(payload.data.alerts).toBeUndefined();
      expect(payload.data.alertsError).toMatchObject({ code: "UPSTREAM_SERVER_ERROR" });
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
