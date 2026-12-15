import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { officialWarningsTool } from "../../../src/packs/weather-safety/nina.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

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

  it("suppresses stale alerts when a newer or equal-version Cancel exists across feeds or in dashboard payload.type", async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/api31/mowas/mapData.json") {
        return Promise.resolve(
          jsonResponse([
            {
              id: "shared.CANCELLED-NEWER",
              version: 3,
              startDate: "2026-07-15T13:00:00+02:00",
              severity: "Severe",
              type: "Cancel",
              i18nTitle: { de: "Entwarnung v3" },
            },
            {
              id: "shared.CANCELLED-SAME-VER",
              version: 2,
              startDate: "2026-07-15T13:00:00+02:00",
              severity: "Moderate",
              type: "Cancel",
              i18nTitle: { de: "Entwarnung v2" },
            },
          ]),
        );
      }
      if (url.pathname === "/api31/dwd/mapData.json") {
        return Promise.resolve(
          jsonResponse([
            {
              id: "shared.CANCELLED-NEWER",
              version: 2,
              startDate: "2026-07-15T11:00:00+02:00",
              severity: "Severe",
              type: "Alert",
              i18nTitle: { de: "Veraltete Warnung v2" },
            },
            {
              id: "shared.CANCELLED-SAME-VER",
              version: 2,
              startDate: "2026-07-15T11:00:00+02:00",
              severity: "Moderate",
              type: "Alert",
              i18nTitle: { de: "Warnung v2" },
            },
            {
              id: "dwd.STILL-ACTIVE",
              version: 1,
              startDate: "2026-07-15T12:00:00+02:00",
              severity: "Minor",
              type: "Alert",
              i18nTitle: { de: "Aktive Warnung" },
            },
          ]),
        );
      }
      if (url.pathname === "/api31/dashboard/110000000000.json") {
        return Promise.resolve(
          jsonResponse([
            {
              id: "mow.PAYLOAD-CANCEL",
              version: 2,
              type: "Alert",
              sent: "2026-07-15T12:00:00+02:00",
              i18nTitle: { de: "Entwarnung nur in payload.type" },
              payload: {
                version: 2,
                type: "Cancel",
                data: { provider: "MOWAS", severity: "Minor", msgType: "Alert" },
              },
            },
            {
              id: "mow.DASHBOARD-ACTIVE",
              version: 1,
              type: "Alert",
              sent: "2026-07-15T12:00:00+02:00",
              i18nTitle: { de: "Aktive Dashboard-Warnung" },
              payload: {
                version: 1,
                type: "Alert",
                data: { provider: "MOWAS", severity: "Moderate", msgType: "Alert" },
              },
            },
          ]),
        );
      }
      if (url.pathname.endsWith("/mapData.json")) {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createNinaHarness();
    try {
      const feedRes = parseToolPayload<{
        data: { count: number; warnings: Array<{ id: string }> };
      }>(
        await harness.client.callTool({
          name: "de_official_warnings",
          arguments: {},
        }),
      );
      expect(feedRes.data.count).toBe(1);
      expect(feedRes.data.warnings.map((w) => w.id)).toEqual(["dwd.STILL-ACTIVE"]);

      const dashRes = parseToolPayload<{
        data: { count: number; warnings: Array<{ id: string }> };
      }>(
        await harness.client.callTool({
          name: "de_official_warnings",
          arguments: { ars: "110000000000" },
        }),
      );
      expect(dashRes.data.count).toBe(1);
      expect(dashRes.data.warnings.map((w) => w.id)).toEqual(["mow.DASHBOARD-ACTIVE"]);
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

  it("degrades gracefully in 'all' mode when a subset of feeds fail (always reporting cached: false), and returns structured isError when all feeds or a single feed fail", async () => {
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
        cached: boolean;
        data: {
          count: number;
          totalMatched: number;
          failedSources?: Array<{ source: string; code: string; message: string }>;
          warnings: Array<{ id: string }>;
        };
      }>(result);
      expect(payload.cached).toBe(false);
      expect(payload.data.count).toBe(5);
      expect(payload.data.totalMatched).toBe(5);
      expect(payload.data.failedSources).toHaveLength(1);
      expect(payload.data.failedSources?.[0]).toMatchObject({
        source: "lhp",
        code: "UPSTREAM_SERVER_ERROR",
      });

      // Repeat call: 4 surviving feeds hit cache while lhp still fails live -> cached must stay false
      const repeatPartial = parseToolPayload<{ cached: boolean }>(
        await partialHarness.client.callTool({
          name: "de_official_warnings",
          arguments: {},
        }),
      );
      expect(repeatPartial.cached).toBe(false);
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
