import { afterEach, describe, expect, it, vi } from "vitest";
import { SMARD_API_BASE_URL } from "../../../src/packs/mobility-energy/index.js";
import { parseToolPayload } from "../../helpers/mcp-tool-harness.js";
import {
  ALL_FILTER_IDS,
  callSmard,
  createDeFixtureFetchMock,
  loadMultiChunkFixture,
  withSmardHarness,
  type SmardChunkFixture,
  type SmardPayload,
} from "../../helpers/smard-test-helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_electricity_grid multi-chunk backfill and day/week normalization via McpServer + InMemoryTransport", () => {
  it("backfills across Monday weekly chunk boundaries and prefers finite values over null on overlapping timestamps", async () => {
    const rollover = loadMultiChunkFixture("smard-de-hour-rollover.json");
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      indexTimestamps: [1796598000000, 1797202800000],
      chunksByTimestamp: rollover.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 6 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.returnedTrendPoints).toBe(6);
      expect(payload.data.periodSummary.pointCount).toBe(6);
      expect(payload.data.periodSummary.startTimestamp).toBe("2026-12-13T20:00:00.000Z");
      expect(payload.data.periodSummary.endTimestamp).toBe("2026-12-14T01:00:00.000Z");

      // Overlapping boundary hour 1797202800000 (2026-12-13T23:00:00.000Z) is null in newer chunk
      // and finite (44000 MW demand, 26000 MW renewable / 40000 MW gen = 65%) in older chunk.
      const boundaryPoint = payload.data.trend.find(
        (point) => point.timestamp === "2026-12-13T23:00:00.000Z",
      );
      expect(boundaryPoint).toEqual({
        timestamp: "2026-12-13T23:00:00.000Z",
        demandMw: 44000,
        generationMw: 40000,
        renewableMw: 26000,
        renewableSharePct: 65,
      });

      // All 9 filters fetched index + latest chunk + previous chunk = 27 requests.
      expect(requestedUrls).toHaveLength(27);
      expect(requestedUrls).toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_hour_1797202800000.json`,
      );
      expect(requestedUrls).toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_hour_1796598000000.json`,
      );
    });
  });

  it("degrades a filter loudly when a secondary backfill chunk fails with HTTP 503 or 404 after chunk 1 succeeded", async () => {
    const rollover = loadMultiChunkFixture("smard-de-hour-rollover.json");
    const { fetchMock: baseMock } = createDeFixtureFetchMock({
      indexTimestamps: [1796598000000, 1797202800000],
      chunksByTimestamp: rollover.chunks,
    });
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const urlStr = String(input);
      if (urlStr.endsWith("/4071_DE_hour_1796598000000.json")) {
        return Promise.resolve(
          new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" }),
        );
      }
      if (urlStr.endsWith("/1223_DE_hour_1796598000000.json")) {
        return Promise.resolve(new Response("", { status: 404, statusText: "Not Found" }));
      }
      return baseMock(input) as Promise<Response>;
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const first = await callSmard(harness, { lookbackPoints: 6 });
      expect(first.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(first);

      expect(payload.cached).toBe(false);
      expect(payload.data.returnedTrendPoints).toBe(6);
      expect(payload.data.degradedFilters).toEqual([
        expect.objectContaining({
          filterId: 4071,
          key: "gas",
          code: "UPSTREAM_SERVER_ERROR",
        }),
        expect.objectContaining({
          filterId: 1223,
          key: "lignite",
          code: "UPSTREAM_CLIENT_ERROR",
        }),
      ]);
      // Partial chunk-1 data for gas and lignite is discarded so surviving sources compute a clean 6-point window.
      expect(payload.data.activeSources).toEqual([
        "solar",
        "wind_onshore",
        "wind_offshore",
        "hydro",
        "biomass",
        "hard_coal",
      ]);
      expect(payload.data.latestSnapshot.totalGenerationMw).toBe(30000);
      expect(payload.data.latestSnapshot.renewableGenerationMw).toBe(28000);

      // Repeat call while secondary backfill chunks still fail keeps cached: false despite cached chunk 1 & healthy filters.
      const second = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 6 }),
      );
      expect(second.cached).toBe(false);
      expect(second.data.degradedFilters).toHaveLength(2);
    });
  });

  it("recovers cleanly from a newly pre-allocated 100%-null latest chunk by walking back into preceding chunks", async () => {
    const rollover = loadMultiChunkFixture("smard-de-hour-rollover.json");
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      indexTimestamps: rollover.indexTimestamps,
      chunksByTimestamp: rollover.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 5 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.returnedTrendPoints).toBe(5);
      expect(payload.data.latestSnapshot.timestamp).toBe("2026-12-14T01:00:00.000Z");
      expect(payload.data.latestSnapshot.demandMw).toBe(42000);
      expect(payload.data.latestSnapshot.renewableSharePct).toBe(70);
      expect(payload.data.periodSummary.startTimestamp).toBe("2026-12-13T21:00:00.000Z");
      expect(payload.data.periodSummary.endTimestamp).toBe("2026-12-14T01:00:00.000Z");

      // 9 indexes + 9*(3 chunks: 1797807600000 all-null -> 1797202800000 partial -> 1796598000000) = 36
      expect(requestedUrls).toHaveLength(36);
    });
  });

  it("enforces the 4-chunk-per-filter cap when more than 4 index timestamps exist and fewer than lookbackPoints are found", async () => {
    const chunkTimestamps = [
      1794178800000, 1794783600000, 1795388400000, 1795993200000, 1796598000000, 1797202800000,
    ];
    const chunksByTimestamp: Record<string, Partial<Record<number, SmardChunkFixture>>> = {};
    for (const [idx, chunkTs] of chunkTimestamps.entries()) {
      const perFilter: Partial<Record<number, SmardChunkFixture>> = {};
      for (const filterId of ALL_FILTER_IDS) {
        // Each chunk only has 1 finite point, so 6 chunks exist but lookbackPoints=10 must stop after 4 chunks.
        const val = filterId === 410 ? 50000 + idx * 100 : 1000;
        perFilter[filterId] = {
          meta_data: { version: 1, created: 1797626021853 },
          series: [[chunkTs, val]],
        };
      }
      chunksByTimestamp[String(chunkTs)] = perFilter;
    }

    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      indexTimestamps: chunkTimestamps,
      chunksByTimestamp,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { lookbackPoints: 10 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.returnedTrendPoints).toBe(4);
      expect(payload.data.periodSummary.pointCount).toBe(4);
      // 9 indexes + 9*4 chunks = 45 total requests (never exceeds 4 chunks per filter)
      expect(requestedUrls).toHaveLength(45);
      expect(requestedUrls).not.toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_hour_1794783600000.json`,
      );
      expect(requestedUrls).not.toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_hour_1794178800000.json`,
      );
    });
  });

  it("reuses cached multi-chunk backfill entries with zero upstream fetches when a follow-up requests smaller lookbackPoints", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
    const rollover = loadMultiChunkFixture("smard-de-hour-rollover.json");
    const { fetchMock } = createDeFixtureFetchMock({
      indexTimestamps: rollover.indexTimestamps,
      chunksByTimestamp: rollover.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const first = parseToolPayload<SmardPayload>(await callSmard(harness, { lookbackPoints: 6 }));
      expect(first.cached).toBe(false);
      expect(first.data.returnedTrendPoints).toBe(6);
      expect(fetchMock).toHaveBeenCalledTimes(36);

      vi.advanceTimersByTime(300_000);
      const smallerMultiChunk = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 4 }),
      );
      expect(smallerMultiChunk.cached).toBe(true);
      expect(smallerMultiChunk.data.returnedTrendPoints).toBe(4);
      expect(smallerMultiChunk.retrievedAt).toBe("2026-12-18T12:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(36);

      const smallerSingleDataChunk = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 2 }),
      );
      expect(smallerSingleDataChunk.cached).toBe(true);
      expect(smallerSingleDataChunk.data.returnedTrendPoints).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(36);
    });
  });

  it("performs a partial cache hit with cached false and refreshed retrievedAt when a follow-up expands lookbackPoints", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
    const rollover = loadMultiChunkFixture("smard-de-hour-rollover.json");
    const { fetchMock } = createDeFixtureFetchMock({
      indexTimestamps: rollover.indexTimestamps,
      chunksByTimestamp: rollover.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      // lookbackPoints=2 fetches 9 indexes + 9*chunk0 (all-null) + 9*chunk1 (2 finite points) = 27
      const initial = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 2 }),
      );
      expect(initial.cached).toBe(false);
      expect(initial.retrievedAt).toBe("2026-12-18T12:00:00.000Z");
      expect(initial.data.returnedTrendPoints).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(27);

      // Expanding to lookbackPoints=6 hits cache for indexes, chunk0, and chunk1, and only fetches chunk2 live (+9).
      vi.advanceTimersByTime(300_000);
      const expanded = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 6 }),
      );
      expect(expanded.cached).toBe(false);
      expect(expanded.retrievedAt).toBe("2026-12-18T12:05:00.000Z");
      expect(expanded.data.returnedTrendPoints).toBe(6);
      expect(fetchMock).toHaveBeenCalledTimes(36);

      // Subsequent lookbackPoints=6 is now fully served from cache.
      vi.advanceTimersByTime(60_000);
      const fullyCached = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 6 }),
      );
      expect(fullyCached.cached).toBe(true);
      expect(fullyCached.retrievedAt).toBe("2026-12-18T12:05:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(36);
    });
  });

  it("normalizes daily MWh series to average MW using DST-bounded 23h/24h/25h intervals and nominal 24h fallback", async () => {
    const dayFixture = loadMultiChunkFixture("smard-de-day-chunks.json");
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      resolution: "day",
      indexTimestamps: dayFixture.indexTimestamps,
      chunksByTimestamp: dayFixture.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { resolution: "day", lookbackPoints: 4 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.region).toBe("DE");
      expect(payload.data.resolution).toBe("day");
      expect(payload.data.unit).toBe("MW");
      expect(payload.data.returnedTrendPoints).toBe(4);
      expect(requestedUrls).toContain(`${SMARD_API_BASE_URL}/410/DE/index_day.json`);
      expect(requestedUrls).toContain(`${SMARD_API_BASE_URL}/410/DE/410_DE_day_1767222000000.json`);

      // Newest point: 2026-10-25 (DST fall-back 25h day, next trailing null is +25h)
      // 1,250,000 MWh / 25h = 50,000 MW demand; 33,000 MW ren / 50,000 MW gen = 66%
      expect(payload.data.latestSnapshot.timestamp).toBe("2026-10-24T22:00:00.000Z");
      expect(payload.data.latestSnapshot.demandMw).toBe(50000);
      expect(payload.data.latestSnapshot.totalGenerationMw).toBe(50000);
      expect(payload.data.latestSnapshot.renewableGenerationMw).toBe(33000);
      expect(payload.data.latestSnapshot.conventionalGenerationMw).toBe(17000);
      expect(payload.data.latestSnapshot.renewableSharePct).toBe(66);

      // Trend newest-first:
      // [0] 2026-10-25 (25h DST fall-back): 1,250,000 / 25 = 50,000 MW
      // [1] 2026-03-30 (gap > 25h -> nominal 24h fallback): 1,440,000 / 24 = 60,000 MW
      // [2] 2026-03-29 (23h DST spring-forward): 1,150,000 / 23 = 50,000 MW
      // [3] 2026-03-28 (24h normal day): 1,200,000 / 24 = 50,000 MW
      expect(payload.data.trend).toEqual([
        {
          timestamp: "2026-10-24T22:00:00.000Z",
          demandMw: 50000,
          generationMw: 50000,
          renewableMw: 33000,
          renewableSharePct: 66,
        },
        {
          timestamp: "2026-03-29T22:00:00.000Z",
          demandMw: 60000,
          generationMw: 60000,
          renewableMw: 40000,
          renewableSharePct: 66.7,
        },
        {
          timestamp: "2026-03-28T23:00:00.000Z",
          demandMw: 50000,
          generationMw: 50000,
          renewableMw: 31000,
          renewableSharePct: 62,
        },
        {
          timestamp: "2026-03-27T23:00:00.000Z",
          demandMw: 50000,
          generationMw: 50000,
          renewableMw: 30000,
          renewableSharePct: 60,
        },
      ]);
    });
  });

  it("backfills daily chunks across a January yearly rollover and applies nominal 24h fallback across gaps exceeding 25h", async () => {
    const dayFixture = loadMultiChunkFixture("smard-de-day-chunks.json");
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      resolution: "day",
      indexTimestamps: dayFixture.indexTimestamps,
      chunksByTimestamp: dayFixture.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { resolution: "day", lookbackPoints: 6 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.returnedTrendPoints).toBe(6);
      expect(payload.data.periodSummary.pointCount).toBe(6);
      // 2025 chunk fetched in addition to 2026 chunk: Dec 30 & Dec 31 2025 converted using 24h
      expect(requestedUrls).toContain(`${SMARD_API_BASE_URL}/410/DE/410_DE_day_1735686000000.json`);
      expect(payload.data.trend[4]).toEqual({
        timestamp: "2025-12-30T23:00:00.000Z",
        demandMw: 52000,
        generationMw: 52000,
        renewableMw: 32000,
        renewableSharePct: 61.5,
      });
      expect(payload.data.trend[5]).toEqual({
        timestamp: "2025-12-29T23:00:00.000Z",
        demandMw: 54000,
        generationMw: 54000,
        renewableMw: 33000,
        renewableSharePct: 61.1,
      });
    });
  });

  it("normalizes weekly MWh series to average MW using DST-bounded 167h/168h/169h intervals and nominal 168h fallback", async () => {
    const weekFixture = loadMultiChunkFixture("smard-de-week-chunks.json");
    const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
      resolution: "week",
      indexTimestamps: weekFixture.indexTimestamps,
      chunksByTimestamp: weekFixture.chunks,
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const result = await callSmard(harness, { resolution: "week", lookbackPoints: 4 });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<SmardPayload>(result);

      expect(payload.data.region).toBe("DE");
      expect(payload.data.resolution).toBe("week");
      expect(payload.data.unit).toBe("MW");
      expect(payload.data.returnedTrendPoints).toBe(4);
      expect(requestedUrls).toContain(`${SMARD_API_BASE_URL}/410/DE/index_week.json`);
      expect(requestedUrls).toContain(
        `${SMARD_API_BASE_URL}/410/DE/410_DE_week_1766962800000.json`,
      );

      // Trend newest-first:
      // [0] 2026-10-19 (169h DST fall-back week): 10,140,000 / 169 = 60,000 MW
      // [1] 2026-03-30 (gap > 169h -> nominal 168h fallback): 9,240,000 / 168 = 55,000 MW
      // [2] 2026-03-23 (167h DST spring-forward week): 8,350,000 / 167 = 50,000 MW
      // [3] 2026-03-16 (168h normal week): 8,400,000 / 168 = 50,000 MW
      expect(payload.data.trend).toEqual([
        {
          timestamp: "2026-10-18T22:00:00.000Z",
          demandMw: 60000,
          generationMw: 60000,
          renewableMw: 42000,
          renewableSharePct: 70,
        },
        {
          timestamp: "2026-03-29T22:00:00.000Z",
          demandMw: 55000,
          generationMw: 55000,
          renewableMw: 40000,
          renewableSharePct: 72.7,
        },
        {
          timestamp: "2026-03-22T23:00:00.000Z",
          demandMw: 50000,
          generationMw: 50000,
          renewableMw: 32000,
          renewableSharePct: 64,
        },
        {
          timestamp: "2026-03-15T23:00:00.000Z",
          demandMw: 50000,
          generationMw: 50000,
          renewableMw: 32000,
          renewableSharePct: 64,
        },
      ]);
    });
  });
});
