import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveRequestConfig } from "../../../src/core/config.js";
import { createHttpClient } from "../../../src/core/http.js";
import { createStderrLogger } from "../../../src/core/logger.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  registerToolPacks,
  type ToolContext,
  type ToolPack,
} from "../../../src/core/registry.js";
import {
  GERMANY_BBOX,
  geocodeTool,
  resolveCityCoords,
} from "../../../src/packs/geo-calendar/photon.js";

function loadFixture(name: string): unknown {
  const url = new URL(`../../fixtures/geo-calendar/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseToolPayload(result: {
  content: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  const first = result.content[0];
  expect(first?.type).toBe("text");
  expect(typeof first?.text).toBe("string");
  return JSON.parse(first!.text!) as Record<string, unknown>;
}

async function createPhotonHarness(options?: { omitHttp?: boolean }) {
  const config = resolveRequestConfig();
  const logger = createStderrLogger();
  const http = options?.omitHttp
    ? undefined
    : createHttpClient({
        requestTimeoutMs: config.requestTimeoutMs,
        edgeCache: null,
        logger,
      });

  const geoPack: ToolPack = {
    id: "geo",
    description: "Photon geo test pack",
    tools: [geocodeTool],
  };

  const server = new McpServer({ name: "test-photon", version: "0.1.0" });
  registerToolPacks(server, [geoPack], config, http ? { http, logger } : { logger });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const ctx: ToolContext = {
    config,
    logger,
    ...(http ? { http } : {}),
  };

  return {
    client,
    ctx,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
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
    const berlinFixture = loadFixture("photon-forward-berlin.json");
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
    const globalFixture = loadFixture("photon-forward-global.json");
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
    const reverseFixture = loadFixture("photon-reverse-brandenburg-gate.json");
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
        (
          parseToolPayload(blankQuery as { content: Array<{ type: string; text?: string }> }) as {
            error: { code: string };
          }
        ).error.code,
      ).toBe("INVALID_INPUT");

      const shortQuery = await harness.client.callTool({
        name: "de_geocode",
        arguments: { mode: "forward", query: "A" },
      });
      expect(shortQuery.isError).toBe(true);
      expect(
        (
          parseToolPayload(shortQuery as { content: Array<{ type: string; text?: string }> }) as {
            error: { code: string };
          }
        ).error.code,
      ).toBe("INVALID_INPUT");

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

    const berlinFixture = loadFixture("photon-forward-berlin.json");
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
    const emptyFixture = loadFixture("photon-empty.json");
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
});

describe("resolveCityCoords shared helper", () => {
  it("resolves a German city via Germany-bounded Photon and shares the 1-hour cache with de_geocode", async () => {
    const berlinFixture = loadFixture("photon-forward-berlin.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness();
    try {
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

  it("returns null when Photon returns zero matches, rejects blank/short city before network, and works without injected ctx.http", async () => {
    const emptyFixture = loadFixture("photon-empty.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(emptyFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createPhotonHarness({ omitHttp: true });
    try {
      await expect(resolveCityCoords("   ", harness.ctx)).rejects.toThrow();
      await expect(resolveCityCoords("A", harness.ctx)).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();

      const missing = await resolveCityCoords("Nowhereville", harness.ctx);
      expect(missing).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });
});
