import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ToolInputError } from "../../../src/core/errors.js";
import { formatToolResult } from "../../../src/core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../../src/core/registry.js";
import {
  GERMANY_BBOX,
  cityQuerySchema,
  geocodeTool,
  resolveCityCoords,
} from "../../../src/packs/geo-calendar/photon.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

function createPhotonHarness(options?: { omitHttp?: boolean }) {
  return createToolTestHarness({
    packId: "geo",
    tools: [geocodeTool],
    serverName: "test-photon",
    ...(options?.omitHttp !== undefined ? { omitHttp: options.omitHttp } : {}),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_geocode via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_geocode with read-only MCP annotations", async () => {
    const harness = await createPhotonHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_geocode");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
    } finally {
      await harness.close();
    }
  });

  it("forward-geocodes with Germany bbox by default, converts GeoJSON [lon, lat], deduplicates label, and strips OSM noise", async () => {
    const berlinFixture = loadJsonFixture("geo-calendar/photon-forward-berlin.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "Berlin" },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://photon.komoot.io/api/");
      expect(calledUrl.searchParams.get("q")).toBe("Berlin");
      expect(calledUrl.searchParams.get("lang")).toBe("de");
      expect(calledUrl.searchParams.get("limit")).toBe("5");
      expect(calledUrl.searchParams.get("bbox")).toBe(GERMANY_BBOX);
      expect(GERMANY_BBOX).toBe("5.86,47.27,15.04,55.06");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.source).toBe("photon.komoot.io");
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        count: 1,
        results: [
          {
            label: "Berlin, Deutschland",
            name: "Berlin",
            city: "Berlin",
            state: "Berlin",
            country: "Deutschland",
            lat: 52.520008,
            lon: 13.404954,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("omits bbox when germanyOnly is false, forwards lang/limit, and resolves OSM town fallback for city", async () => {
    const globalFixture = loadJsonFixture("geo-calendar/photon-forward-global.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(globalFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_geocode",
        arguments: {
          mode: "forward",
          query: "Frankfort",
          lang: "en",
          limit: 2,
          germanyOnly: false,
        },
      });

      expect(result.isError).toBeUndefined();
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://photon.komoot.io/api/");
      expect(calledUrl.searchParams.get("q")).toBe("Frankfort");
      expect(calledUrl.searchParams.get("lang")).toBe("en");
      expect(calledUrl.searchParams.get("limit")).toBe("2");
      expect(calledUrl.searchParams.has("bbox")).toBe(false);

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        count: 2,
        results: [
          {
            label: "Frankfort, Kentucky, United States",
            name: "Frankfort",
            city: "Frankfort",
            state: "Kentucky",
            country: "United States",
            lat: 38.200905,
            lon: -84.873283,
          },
          {
            label: "Garmisch-Partenkirchen, 82467, Bavaria, Germany",
            name: "Garmisch-Partenkirchen",
            postcode: "82467",
            city: "Garmisch-Partenkirchen",
            state: "Bavaria",
            country: "Germany",
            lat: 48.137154,
            lon: 11.576124,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("reverse-geocodes asymmetric German coordinates via /reverse and formats street + housenumber", async () => {
    const reverseFixture = loadJsonFixture("geo-calendar/photon-reverse-brandenburg-gate.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(reverseFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_geocode",
        arguments: {
          mode: "reverse",
          lat: 52.516275,
          lon: 13.377704,
          lang: "de",
        },
      });

      expect(result.isError).toBeUndefined();
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://photon.komoot.io/reverse");
      expect(calledUrl.searchParams.get("lat")).toBe("52.516275");
      expect(calledUrl.searchParams.get("lon")).toBe("13.377704");
      expect(calledUrl.searchParams.get("lang")).toBe("de");
      expect(calledUrl.searchParams.get("limit")).toBe("5");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        count: 1,
        results: [
          {
            label: "Brandenburger Tor, Pariser Platz 1, 10117 Berlin, Deutschland",
            name: "Brandenburger Tor",
            street: "Pariser Platz 1",
            postcode: "10117",
            city: "Berlin",
            state: "Berlin",
            country: "Deutschland",
            lat: 52.516275,
            lon: 13.377704,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("avoids duplicate postcodes in labels and handles null properties, missing name, and village fallback", async () => {
    const edgeFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [13.38886, 52.532614] },
          properties: {
            name: "10115",
            postcode: "10115",
            city: "Berlin",
            state: "Berlin",
            country: "Deutschland",
            street: null,
            housenumber: null,
          },
        },
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [11.0969, 47.4917] },
          properties: {
            name: null,
            street: "Hauptstraße",
            housenumber: "7",
            postcode: "82467",
            village: "Farchant",
            state: "Bayern",
            country: "Deutschland",
          },
        },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(edgeFeatureCollection));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "10115", limit: 2 },
      });

      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        count: 2,
        results: [
          {
            label: "10115, Berlin, Deutschland",
            name: "10115",
            postcode: "10115",
            city: "Berlin",
            state: "Berlin",
            country: "Deutschland",
            lat: 52.532614,
            lon: 13.38886,
          },
          {
            label: "Hauptstraße 7, 82467 Farchant, Bayern, Deutschland",
            name: "Hauptstraße 7",
            street: "Hauptstraße 7",
            postcode: "82467",
            city: "Farchant",
            state: "Bayern",
            country: "Deutschland",
            lat: 47.4917,
            lon: 11.0969,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("rejects mismatched mode arguments and out-of-range coordinates before touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const missingQuery = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward" },
      });
      expect(missingQuery.isError).toBe(true);
      const missingQueryPayload = parseToolPayload(
        missingQuery as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string } };
      expect(missingQueryPayload.source).toBe("photon.komoot.io");
      expect(missingQueryPayload.error.code).toBe("INVALID_INPUT");

      const blankQuery = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "   " },
      });
      expect(blankQuery.isError).toBe(true);
      expect(
        (blankQuery as { content: Array<{ type: string; text?: string }> }).content[0]?.text,
      ).toContain("query");

      const shortQuery = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "A" },
      });
      expect(shortQuery.isError).toBe(true);
      expect(
        (shortQuery as { content: Array<{ type: string; text?: string }> }).content[0]?.text,
      ).toContain("query");

      const missingCoords = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "reverse", lat: 52.52 },
      });
      expect(missingCoords.isError).toBe(true);
      const missingCoordsPayload = parseToolPayload(
        missingCoords as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(missingCoordsPayload.error.code).toBe("INVALID_INPUT");

      const outOfRangeLat = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "reverse", lat: 95, lon: 13.4 },
      });
      expect(outOfRangeLat.isError).toBe(true);

      const outOfRangeLon = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "reverse", lat: 52.5, lon: -190 },
      });
      expect(outOfRangeLon.isError).toBe(true);

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("caches Photon responses for 1 hour (3600s) and re-fetches after TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T14:00:00.000Z"));

    const berlinFixture = loadJsonFixture("geo-calendar/photon-forward-berlin.json");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(berlinFixture))
      .mockResolvedValueOnce(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const first = parseToolPayload(
        (await harness.client.callTool({
          name: "de_geocode",
          arguments: { mode: "forward", query: "Berlin" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-12-13T14:00:00.000Z");

      vi.advanceTimersByTime(3_599_000);
      const second = parseToolPayload(
        (await harness.client.callTool({
          name: "de_geocode",
          arguments: { mode: "forward", query: "Berlin" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(second.cached).toBe(true);
      expect(second.retrievedAt).toBe("2026-12-13T14:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        (await harness.client.callTool({
          name: "de_geocode",
          arguments: { mode: "forward", query: "Berlin" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("returns a normal empty result for empty FeatureCollection and converts upstream 4xx, 5xx, and schema errors cleanly", async () => {
    const emptyFixture = loadJsonFixture("geo-calendar/photon-empty.json");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(emptyFixture))
      .mockResolvedValueOnce(jsonResponse({ error: "bad request" }, 400))
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503))
      .mockResolvedValueOnce(jsonResponse({ type: "NotGeoJson" }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      const emptyCall = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "NonexistentPlaceXYZ" },
      });
      expect(emptyCall.isError).toBeUndefined();
      expect(
        parseToolPayload(emptyCall as { content: Array<{ type: string; text?: string }> }).data,
      ).toEqual({ count: 0, results: [] });

      const err400 = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "BadQuery" },
      });
      expect(err400.isError).toBe(true);
      const err400Payload = parseToolPayload(
        err400 as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(err400Payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(err400Payload.error.status).toBe(400);

      const err503 = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "Hamburg" },
      });
      expect(err503.isError).toBe(true);
      const err503Payload = parseToolPayload(
        err503 as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(err503Payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(err503Payload.error.status).toBe(503);

      const errSchema = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "Köln" },
      });
      expect(errSchema.isError).toBe(true);
      const errSchemaPayload = parseToolPayload(
        errSchema as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errSchemaPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
    } finally {
      await harness.close();
    }
  });

  it("reuses the registry default HttpClient cache across calls when options.http is omitted", async () => {
    const berlinFixture = loadJsonFixture("geo-calendar/photon-forward-berlin.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness({ omitHttp: true });
    try {
      const first = parseToolPayload(
        (await harness.client.callTool({
          name: "de_geocode",
          arguments: { mode: "forward", query: "Berlin" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      const second = parseToolPayload(
        (await harness.client.callTool({
          name: "de_geocode",
          arguments: { mode: "forward", query: "Berlin" },
        })) as { content: Array<{ type: string; text?: string }> },
      );

      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });
});

describe("resolveCityCoords shared helper", () => {
  it("resolves a German city via Germany-bounded Photon and shares the 1-hour cache with de_geocode", async () => {
    const berlinFixture = loadJsonFixture("geo-calendar/photon-forward-berlin.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
      expect(cityQuerySchema.parse("  Berlin  ")).toBe("Berlin");

      const resolved = await resolveCityCoords("  Berlin  ", harness.ctx);
      expect(resolved).toEqual({
        lat: 52.520008,
        lon: 13.404954,
        label: "Berlin, Deutschland",
        name: "Berlin",
        city: "Berlin",
        state: "Berlin",
        country: "Deutschland",
        cached: false,
        retrievedAt: expect.any(String),
      });

      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://photon.komoot.io/api/");
      expect(calledUrl.searchParams.get("q")).toBe("Berlin");
      expect(calledUrl.searchParams.get("lang")).toBe("de");
      expect(calledUrl.searchParams.get("limit")).toBe("1");
      expect(calledUrl.searchParams.get("bbox")).toBe(GERMANY_BBOX);

      // Identical de_geocode call (limit: 1, lang: "de", germanyOnly: true) reuses the exact same cache entry
      const cachedToolCall = parseToolPayload(
        (await harness.client.callTool({
          name: "de_geocode",
          arguments: { mode: "forward", query: "Berlin", limit: 1, lang: "de", germanyOnly: true },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(cachedToolCall.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });

  it("returns null when Photon returns zero matches, throws ToolInputError on invalid city, and formats as INVALID_INPUT when propagated through registerToolPacks", async () => {
    const emptyFixture = loadJsonFixture("geo-calendar/photon-empty.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(emptyFixture));
    vi.stubGlobal("fetch", fetchMock);

    const callerTool = defineTool({
      name: "de_mock_city_consumer",
      pack: "geo",
      title: "Mock City Consumer",
      description: "Calls resolveCityCoords directly to verify error classification.",
      inputSchema: { city: z.string() },
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      async execute(input, ctx) {
        const coords = await resolveCityCoords(input.city, ctx);
        return formatToolResult({ source: "photon.komoot.io", data: coords });
      },
    });

    const harness = await createToolTestHarness({
      packId: "geo",
      tools: [callerTool],
      serverName: "test-city-consumer",
    });

    try {
      await expect(resolveCityCoords("   ", harness.ctx)).rejects.toBeInstanceOf(ToolInputError);
      await expect(resolveCityCoords("A", harness.ctx)).rejects.toBeInstanceOf(ToolInputError);

      const invalidCityCall = await harness.client.callTool({
        name: "de_mock_city_consumer",
        arguments: { city: "   " },
      });
      expect(invalidCityCall.isError).toBe(true);
      const invalidCityPayload = parseToolPayload(
        invalidCityCall as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; issues: Array<{ path: string; message: string }> } };
      expect(invalidCityPayload.error.code).toBe("INVALID_INPUT");
      expect(invalidCityPayload.error.issues[0]?.path).toBe("city");

      expect(fetchMock).not.toHaveBeenCalled();

      const missing = await resolveCityCoords("Nowhereville", harness.ctx);
      expect(missing).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });
});
