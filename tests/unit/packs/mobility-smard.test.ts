import { afterEach, describe, expect, it, vi } from "vitest";
import { RateLimitError } from "../../../src/core/errors.js";
import {
  SMARD_API_BASE_URL,
  SMARD_SOURCE,
  electricityGridTool,
} from "../../../src/packs/mobility-energy/index.js";
import {
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";
import {
  ALL_FILTER_IDS,
  callSmard,
  createDeFixtureFetchMock,
  createSyntheticSeriesMock,
  loadMultiChunkFixture,
  withSmardHarness,
  type SmardChunkFixture,
  type SmardPayload,
} from "../../helpers/smard-test-helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_electricity_grid core analytics, caching, and degradation via McpServer + InMemoryTransport", () => {
  it("rejects invalid region, unsupported resolution, and invalid lookbackPoints pre-network with zero fetches", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const invalidCases: Array<Record<string, unknown>> = [
        { region: "FR" },
        { region: "de" },
        { resolution: "quarterhour" },
        { resolution: "month" },
        { lookbackPoints: 0 },
        { lookbackPoints: -5 },
        { lookbackPoints: 169 },
        { lookbackPoints: 1.5 },
        { lookbackPoints: "24" },
      ];

      for (const rawArgs of invalidCases) {
        const result = await electricityGridTool.execute(rawArgs, harness.ctx);
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<{
          source: string;
          error: { code: string; hint: string };
        }>(result);
        expect(payload.source).toBe(SMARD_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(payload.error.hint.length).toBeGreaterThan(0);
      }

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("executes SMARD two-step index-to-chunk fetch across all 9 filters and computes default DE hourly analytics", async () => {
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness);
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.source).toBe(SMARD_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data.region).toBe("DE");
      expect(payload.data.resolution).toBe("hour");
      expect(payload.data.unit).toBe("MW");
      expect(payload.data.requestedLookbackPoints).toBe(24);
      expect(payload.data.returnedTrendPoints).toBe(24);
      expect(payload.data.degradedFilters).toEqual([]);
      expect(payload.data.unavailableSources).toEqual([]);
      expect(payload.data.activeSources).toEqual([
        "solar",
        "wind_onshore",
        "wind_offshore",
        "hydro",
        "biomass",
        "gas",
        "lignite",
        "hard_coal",
      ]);

      expect(requestedUrls).toHaveLength(18);
      for (const filterId of ALL_FILTER_IDS) {
        expect(requestedUrls).toContain(`${SMARD_API_BASE_URL}/${filterId}/DE/index_hour.json`);
        expect(requestedUrls).toContain(
          `${SMARD_API_BASE_URL}/${filterId}/DE/${filterId}_DE_hour_1797202800000.json`,
        );
      }

      // Latest complete aligned hour is 1797289200000 (2026-12-14T23:00:00.000Z),
      // skipping lagging 1797292800000 where consumption (410) is null and trailing nulls.
      expect(payload.data.latestSnapshot).toEqual({
        timestamp: "2026-12-14T23:00:00.000Z",
        demandMw: 50208.4,
        totalGenerationMw: 50000,
        renewableGenerationMw: 30000,
        conventionalGenerationMw: 20000,
        renewableSharePct: 60,
        breakdown: [
          { key: "solar", label: "Solar", category: "renewable", mw: 0, sharePct: 0 },
          {
            key: "wind_onshore",
            label: "Wind Onshore",
            category: "renewable",
            mw: 18000,
            sharePct: 36,
          },
          {
            key: "wind_offshore",
            label: "Wind Offshore",
            category: "renewable",
            mw: 4500,
            sharePct: 9,
          },
          { key: "hydro", label: "Hydro", category: "renewable", mw: 2500, sharePct: 5 },
          { key: "biomass", label: "Biomass", category: "renewable", mw: 5000, sharePct: 10 },
          { key: "gas", label: "Natural Gas", category: "conventional", mw: 9000, sharePct: 18 },
          { key: "lignite", label: "Lignite", category: "conventional", mw: 7000, sharePct: 14 },
          {
            key: "hard_coal",
            label: "Hard Coal",
            category: "conventional",
            mw: 4000,
            sharePct: 8,
          },
        ],
      });

      expect(payload.data.periodSummary.pointCount).toBe(24);
      expect(payload.data.periodSummary.startTimestamp).toBe("2026-12-14T00:00:00.000Z");
      expect(payload.data.periodSummary.endTimestamp).toBe("2026-12-14T23:00:00.000Z");
      expect(payload.data.trend).toHaveLength(24);
      expect(payload.data.trend[0]).toEqual({
        timestamp: "2026-12-14T23:00:00.000Z",
        demandMw: 50208.4,
        generationMw: 50000,
        renewableMw: 30000,
        renewableSharePct: 60,
      });
      expect(payload.data.trend[23]?.timestamp).toBe("2026-12-14T00:00:00.000Z");
    });
  });

  it("constructs matching regional index and chunk URLs across hour, day, and week for DE-LU and all four TSOs", async () => {
    const dayFixture = loadMultiChunkFixture("smard-de-day-chunks.json");
    const weekFixture = loadMultiChunkFixture("smard-de-week-chunks.json");

    for (const region of ["DE-LU", "50Hertz", "Amprion", "TenneT", "TransnetBW"] as const) {
      for (const [resolution, fixture, latestTs] of [
        ["hour", undefined, 1797202800000],
        ["day", dayFixture, 1767222000000],
        ["week", weekFixture, 1766962800000],
      ] as const) {
        const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
          region,
          resolution,
          ...(fixture !== undefined
            ? { indexTimestamps: fixture.indexTimestamps, chunksByTimestamp: fixture.chunks }
            : {}),
        });
        vi.stubGlobal("fetch", fetchMock);

        await withSmardHarness(async (harness) => {
          const result = await callSmard(harness, { region, resolution, lookbackPoints: 2 });
          expect(result.isError).not.toBe(true);
          const payload = parseToolPayload<SmardPayload>(result);

          expect(payload.data.region).toBe(region);
          expect(payload.data.resolution).toBe(resolution);
          expect(payload.data.unit).toBe("MW");
          expect(payload.data.returnedTrendPoints).toBe(2);
          expect(requestedUrls).toContain(
            `${SMARD_API_BASE_URL}/410/${region}/index_${resolution}.json`,
          );
          expect(requestedUrls).toContain(
            `${SMARD_API_BASE_URL}/4068/${region}/4068_${region}_${resolution}_${latestTs}.json`,
          );
        });
      }
    }
  });

  it("deduplicates and sorts unsorted index timestamps defensively before fetching the latest chunk", async () => {
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      indexTimestamps: [1797202800000, 1795993200000, 1797202800000, 1796598000000],
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 2 });
      expect(result.isError).not.toBe(true);
      expect(requestedUrls).toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_hour_1797202800000.json`,
      );
      expect(requestedUrls).not.toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_hour_1796598000000.json`,
      );
    });
  });

  it("records regionally empty or all-null filters in unavailableSources without blocking alignment", async () => {
    const emptyOffshoreFixture = loadJsonFixture(
      "mobility-energy/smard-transnetbw-1225-hour-empty.json",
    ) as SmardChunkFixture;
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      region: "TransnetBW",
      indexOverrides: { 1223: { timestamps: [] } },
      chunkOverrides: { 1225: emptyOffshoreFixture },
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { region: "TransnetBW", lookbackPoints: 3 }),
      );

      expect(payload.data.degradedFilters).toEqual([]);
      expect(payload.data.unavailableSources).toEqual(["wind_offshore", "lignite"]);
      expect(payload.data.activeSources).toEqual([
        "solar",
        "wind_onshore",
        "hydro",
        "biomass",
        "gas",
        "hard_coal",
      ]);
      // Empty index (1223) must not issue a chunk fetch
      expect(requestedUrls.filter((u) => u.includes("/1223/"))).toEqual([
        `${SMARD_API_BASE_URL}/1223/TransnetBW/index_hour.json`,
      ]);
      expect(payload.data.latestSnapshot.timestamp).toBe("2026-12-14T23:00:00.000Z");
      expect(payload.data.latestSnapshot.totalGenerationMw).toBe(38500);
      expect(payload.data.latestSnapshot.renewableGenerationMw).toBe(25500);
    });
  });

  it("caches SMARD index and chunk fetches for 900s, reuses cache for smaller lookbackPoints, and re-fetches after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:00:00.000Z"));
    const { fetchMock } = createDeFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const first = parseToolPayload<SmardPayload>(await callSmard(harness));
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-12-18T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(18);

      vi.advanceTimersByTime(899_000);
      const second = parseToolPayload<SmardPayload>(await callSmard(harness));
      expect(second.cached).toBe(true);
      expect(second.retrievedAt).toBe("2026-12-18T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(18);

      const smallerLookback = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 6 }),
      );
      expect(smallerLookback.cached).toBe(true);
      expect(smallerLookback.data.returnedTrendPoints).toBe(6);
      expect(fetchMock).toHaveBeenCalledTimes(18);

      vi.advanceTimersByTime(2_000);
      const refreshed = parseToolPayload<SmardPayload>(await callSmard(harness));
      expect(refreshed.cached).toBe(false);
      expect(refreshed.retrievedAt).toBe("2026-12-18T10:15:01.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(36);
    });
  });

  it("degrades gracefully on HTTP 404, HTTP 503, timeout, and malformed schema while keeping cached false", async () => {
    const { fetchMock: baseMock } = createDeFixtureFetchMock();
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const urlStr = String(input);
      if (urlStr.includes("/1225/")) {
        return Promise.resolve(new Response("", { status: 404, statusText: "Not Found" }));
      }
      if (urlStr.includes("/1223/")) {
        return Promise.resolve(
          new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" }),
        );
      }
      if (urlStr.includes("/4069/")) {
        const timeoutErr = new Error("The operation timed out");
        timeoutErr.name = "TimeoutError";
        return Promise.reject(timeoutErr);
      }
      if (urlStr.includes("/4071/DE/4071_DE_hour_")) {
        return Promise.resolve(jsonResponse({ meta_data: { version: 1 }, series: "not-an-array" }));
      }
      return baseMock(input) as Promise<Response>;
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const first = await callSmard(harness, { lookbackPoints: 3 });
      expect(first.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(first);

      expect(payload.cached).toBe(false);
      expect(payload.data.activeSources).toEqual(["solar", "wind_onshore", "hydro", "biomass"]);
      expect(payload.data.degradedFilters).toEqual([
        expect.objectContaining({
          filterId: 1225,
          key: "wind_offshore",
          code: "UPSTREAM_CLIENT_ERROR",
        }),
        expect.objectContaining({
          filterId: 4071,
          key: "gas",
          code: "UPSTREAM_SCHEMA_ERROR",
        }),
        expect.objectContaining({
          filterId: 1223,
          key: "lignite",
          code: "UPSTREAM_SERVER_ERROR",
        }),
        expect.objectContaining({
          filterId: 4069,
          key: "hard_coal",
          code: "UPSTREAM_TIMEOUT",
        }),
      ]);
      expect(payload.data.latestSnapshot.totalGenerationMw).toBe(25500);
      expect(payload.data.latestSnapshot.renewableSharePct).toBe(100);

      // Repeat call while degraded filters still fail must stay cached: false even though healthy filters hit cache.
      const second = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 3 }),
      );
      expect(second.cached).toBe(false);
      expect(second.data.degradedFilters).toHaveLength(4);
    });
  });

  it("returns surviving generation analytics with null demand fields when consumption (410) fails", async () => {
    const { fetchMock: baseMock } = createDeFixtureFetchMock();
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const urlStr = String(input);
      if (urlStr.includes("/410/")) {
        return Promise.resolve(jsonResponse({ error: "unavailable" }, 503));
      }
      return baseMock(input) as Promise<Response>;
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 3 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.cached).toBe(false);
      expect(payload.data.degradedFilters).toEqual([
        expect.objectContaining({
          filterId: 410,
          key: "consumption",
          code: "UPSTREAM_SERVER_ERROR",
        }),
      ]);
      expect(payload.data.latestSnapshot.demandMw).toBeNull();
      expect(payload.data.periodSummary.avgDemandMw).toBeNull();
      expect(payload.data.periodSummary.minDemandMw).toBeNull();
      expect(payload.data.periodSummary.maxDemandMw).toBeNull();
      expect(payload.data.activeSources).toHaveLength(8);
    });
  });

  it("returns structured isError result with actionable hint when all 9 filters fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ error: "down" }, 503))),
    );

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness);
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{
        source: string;
        error: { code: string; status?: number; hint: string };
      }>(result);
      expect(payload.source).toBe(SMARD_SOURCE);
      expect(payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(payload.error.status).toBe(503);
      expect(payload.error.hint.length).toBeGreaterThan(0);
      expect(payload.error.hint).not.toContain('query region "DE"');
    });
  });

  it("preserves upstream error code and status when an inland TSO has an all-null filter (1225) and all other generation filters fail", async () => {
    const emptyOffshoreFixture = loadJsonFixture(
      "mobility-energy/smard-transnetbw-1225-hour-empty.json",
    ) as SmardChunkFixture;
    const { fetchMock: baseMock } = createDeFixtureFetchMock({
      region: "TransnetBW",
      chunkOverrides: { 1225: emptyOffshoreFixture },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const urlStr = String(input);
        if (urlStr.includes("/410/") || urlStr.includes("/1225/")) {
          return baseMock(input) as Promise<Response>;
        }
        return Promise.resolve(
          new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" }),
        );
      }),
    );

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { region: "TransnetBW" });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{
        source: string;
        error: { code: string; status?: number; hint: string };
      }>(result);
      expect(payload.source).toBe(SMARD_SOURCE);
      expect(payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(payload.error.status).toBe(503);
      expect(payload.error.hint).toContain('query region "DE"');
    });
  });

  it("preserves dynamic retry-wait hints on upstream HTTP 429 and local RateLimitError failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response("Too Many Requests", {
            status: 429,
            statusText: "Too Many Requests",
            headers: { "Retry-After": "45" },
          }),
        ),
      ),
    );

    await withSmardHarness(async (harness) => {
      const http429 = await callSmard(harness, { region: "TransnetBW" });
      expect(http429.isError).toBe(true);
      const http429Payload = parseToolPayload<{
        error: { code: string; status?: number; retryAfterSeconds?: number; hint: string };
      }>(http429);
      expect(http429Payload.error.code).toBe("UPSTREAM_RATE_LIMITED");
      expect(http429Payload.error.status).toBe(429);
      expect(http429Payload.error.retryAfterSeconds).toBe(45);
      expect(http429Payload.error.hint).toContain("Wait 45s before retrying");

      const rateLimitedCtx = {
        ...harness.ctx,
        http: {
          ...harness.ctx.http,
          fetchJson: vi.fn().mockRejectedValue(new RateLimitError("www.smard.de", 12)),
        },
      };
      const localRateLimit = await electricityGridTool.execute({ region: "DE" }, rateLimitedCtx);
      expect(localRateLimit.isError).toBe(true);
      const localPayload = parseToolPayload<{
        error: { code: string; retryAfterSeconds?: number; hint: string };
      }>(localRateLimit);
      expect(localPayload.error.code).toBe("RATE_LIMITED");
      expect(localPayload.error.retryAfterSeconds).toBe(12);
      expect(localPayload.error.hint).toContain("Wait 12s before retrying");
    });
  });

  it("degrades out-of-Date-range timestamps as UPSTREAM_SCHEMA_ERROR instead of throwing RangeError", async () => {
    const { fetchMock } = createDeFixtureFetchMock({
      indexOverrides: { 4066: { timestamps: [-9_000_000_000_000_000] } },
      chunkOverrides: {
        4071: {
          meta_data: { version: 1, created: 1797626021853 },
          series: [[9_000_000_000_000_000, 1000]],
        },
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 3 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.degradedFilters).toEqual([
        expect.objectContaining({
          filterId: 4066,
          key: "biomass",
          code: "UPSTREAM_SCHEMA_ERROR",
        }),
        expect.objectContaining({
          filterId: 4071,
          key: "gas",
          code: "UPSTREAM_SCHEMA_ERROR",
        }),
      ]);
      expect(payload.data.activeSources).toHaveLength(6);
      expect(payload.data.latestSnapshot.timestamp).toBe("2026-12-14T23:00:00.000Z");
    });
  });

  it("returns structured isError result when all 8 generation filters fail even if consumption succeeds", async () => {
    const { fetchMock: baseMock } = createDeFixtureFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const urlStr = String(input);
        if (urlStr.includes("/410/")) {
          return baseMock(input) as Promise<Response>;
        }
        return Promise.resolve(jsonResponse({ error: "bad gateway" }, 502));
      }),
    );

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness);
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{
        source: string;
        error: { code: string; status?: number; hint: string };
      }>(result);
      expect(payload.source).toBe(SMARD_SOURCE);
      expect(payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(payload.error.status).toBe(502);
      expect(payload.error.hint).toMatch(/generation/i);
    });
  });

  it("returns structured isError result with actionable hint when all fetched chunks contain only null or empty data", async () => {
    const { fetchMock } = createSyntheticSeriesMock({});
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness);
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{
        source: string;
        error: { code: string; message: string; hint: string };
      }>(result);
      expect(payload.source).toBe(SMARD_SOURCE);
      expect(payload.error.code).toBe("TOOL_EXECUTION_ERROR");
      expect(payload.error.hint.length).toBeGreaterThan(0);
    });
  });

  it("rejects malformed index payloads as UPSTREAM_SCHEMA_ERROR", async () => {
    const { fetchMock: baseMock } = createDeFixtureFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const urlStr = String(input);
        if (urlStr.includes("/4066/DE/index_hour.json")) {
          return Promise.resolve(jsonResponse({ timestamps: ["invalid"] }));
        }
        return baseMock(input) as Promise<Response>;
      }),
    );

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 2 }),
      );
      expect(payload.data.degradedFilters).toEqual([
        expect.objectContaining({
          filterId: 4066,
          key: "biomass",
          code: "UPSTREAM_SCHEMA_ERROR",
        }),
      ]);
      expect(payload.cached).toBe(false);
    });
  });

  it("bounds oversized lookbackPoints: 168 responses within maxResponseChars while preserving snapshot, summary, and newest trend points", async () => {
    const startTs = 1797202800000;
    const hourMs = 3_600_000;
    const seriesByFilter: Partial<Record<number, Array<[number, number | null]>>> = {};
    for (const filterId of ALL_FILTER_IDS) {
      const series: Array<[number, number | null]> = [];
      for (let i = 0; i < 168; i += 1) {
        const ts = startTs + i * hourMs;
        const val = filterId === 410 ? 52000 + i * 10 : 3000 + ((filterId + i) % 500);
        series.push([ts, val]);
      }
      seriesByFilter[filterId] = series;
    }

    const { fetchMock } = createSyntheticSeriesMock(seriesByFilter, startTs);
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 168 });
      expect(result.isError).not.toBe(true);

      const rawText = getToolText(result);
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);

      const payload = JSON.parse(rawText) as SmardPayload;
      expect(payload.truncated).toBe(true);
      expect(payload.data.requestedLookbackPoints).toBe(168);
      expect(payload.data.trend.length).toBeGreaterThan(0);
      expect(payload.data.trend.length).toBeLessThan(168);
      expect(payload.data.returnedTrendPoints).toBe(payload.data.trend.length);

      // Latest snapshot, full 168-hour period summary, and newest trend points must remain intact
      const expectedLatestIso = new Date(startTs + 167 * hourMs).toISOString();
      expect(payload.data.latestSnapshot.timestamp).toBe(expectedLatestIso);
      expect(payload.data.latestSnapshot.breakdown).toHaveLength(8);
      expect(payload.data.periodSummary.pointCount).toBe(168);
      expect(payload.data.periodSummary.breakdown).toHaveLength(8);
      expect(payload.data.trend[0]?.timestamp).toBe(expectedLatestIso);
    });
  });
});
