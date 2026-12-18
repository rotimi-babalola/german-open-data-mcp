import { afterEach, describe, expect, it, vi } from "vitest";
import { RateLimitError } from "../../../src/core/errors.js";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type ToolPack,
} from "../../../src/core/registry.js";
import {
  AUTOBAHN_SOURCE,
  MAX_SMARD_CHUNKS_PER_FILTER,
  SMARD_API_BASE_URL,
  SMARD_REGIONS,
  SMARD_RESOLUTIONS,
  SMARD_SOURCE,
  autobahnStatusTool,
  electricityGridTool,
  mobilityEnergyPack,
  type SmardGridResponseData,
} from "../../../src/packs/mobility-energy/index.js";
import {
  SMARD_GENERATION_FILTERS,
  alignSmardTimestamps,
  smardChunkResponseSchema,
} from "../../../src/packs/mobility-energy/smard-normalize.js";
import {
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

const ALL_FILTER_IDS = [410, 4068, 4067, 1225, 1226, 4066, 4071, 1223, 4069] as const;

interface SmardChunkFixture {
  meta_data?: { version?: number; created?: number };
  series: Array<[number, number | null]>;
}

interface SmardPayload {
  source: string;
  retrievedAt: string;
  cached: boolean;
  truncated?: boolean;
  hint?: string;
  data: SmardGridResponseData;
}

function createDeFixtureFetchMock(options?: {
  region?: string;
  resolution?: "hour" | "day" | "week";
  indexTimestamps?: number[];
  chunkOverrides?: Partial<Record<number, SmardChunkFixture>>;
  chunksByTimestamp?: Record<string, Partial<Record<number, SmardChunkFixture>>>;
  indexOverrides?: Partial<Record<number, { timestamps: number[] }>>;
}) {
  const region = options?.region ?? "DE";
  const resolution = options?.resolution ?? "hour";
  const defaultIndex = loadJsonFixture("mobility-energy/smard-de-hour-index.json") as {
    timestamps: number[];
  };
  const defaultChunks = loadJsonFixture("mobility-energy/smard-de-hour-chunks.json") as Record<
    string,
    SmardChunkFixture
  >;
  const requestedUrls: string[] = [];

  const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
    const urlStr = String(input);
    requestedUrls.push(urlStr);
    const url = new URL(urlStr);
    if (url.origin !== "https://www.smard.de") {
      return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
    }

    const indexMatch = /^\/app\/chart_data\/(\d+)\/([^/]+)\/index_(hour|day|week)\.json$/.exec(
      url.pathname,
    );
    if (indexMatch) {
      const filterId = Number(indexMatch[1]);
      const reqRegion = indexMatch[2];
      const reqResolution = indexMatch[3];
      if (reqRegion !== region || reqResolution !== resolution) {
        return Promise.resolve(jsonResponse({ error: "wrong region or resolution" }, 404));
      }
      const override = options?.indexOverrides?.[filterId];
      if (override !== undefined) {
        return Promise.resolve(jsonResponse(override));
      }
      return Promise.resolve(
        jsonResponse(
          options?.indexTimestamps !== undefined
            ? { timestamps: options.indexTimestamps }
            : defaultIndex,
        ),
      );
    }

    const chunkMatch =
      /^\/app\/chart_data\/(\d+)\/([^/]+)\/(\d+)_([^_]+)_(hour|day|week)_(\d+)\.json$/.exec(
        url.pathname,
      );
    if (chunkMatch) {
      const filterId = Number(chunkMatch[1]);
      const reqRegion = chunkMatch[2];
      const reqResolution = chunkMatch[5];
      const reqTimestamp = chunkMatch[6];
      if (reqRegion !== region || reqResolution !== resolution) {
        return Promise.resolve(jsonResponse({ error: "wrong region or resolution" }, 404));
      }
      const byTimestamp =
        reqTimestamp !== undefined
          ? options?.chunksByTimestamp?.[reqTimestamp]?.[filterId]
          : undefined;
      if (byTimestamp !== undefined) {
        return Promise.resolve(jsonResponse(byTimestamp));
      }
      const override = options?.chunkOverrides?.[filterId];
      if (override !== undefined) {
        return Promise.resolve(jsonResponse(override));
      }
      const fixture = defaultChunks[String(filterId)];
      if (fixture !== undefined) {
        return Promise.resolve(jsonResponse(fixture));
      }
    }

    return Promise.reject(new Error(`Unexpected SMARD URL: ${urlStr}`));
  });

  return { fetchMock, requestedUrls };
}

function createSyntheticSeriesMock(
  seriesByFilter: Partial<Record<number, Array<[number, number | null]>>>,
  chunkTimestamp = 1797202800000,
) {
  const chunkOverrides: Partial<Record<number, SmardChunkFixture>> = {};
  for (const filterId of ALL_FILTER_IDS) {
    chunkOverrides[filterId] = {
      meta_data: { version: 1, created: 1797626021853 },
      series: seriesByFilter[filterId] ?? [[chunkTimestamp, null]],
    };
  }
  return createDeFixtureFetchMock({
    indexTimestamps: [chunkTimestamp],
    chunkOverrides,
  });
}

type SmardHarness = Awaited<ReturnType<typeof createSmardHarness>>;

function createSmardHarness(options?: { enabledPacks?: string; extraPacks?: readonly ToolPack[] }) {
  return createToolTestHarness({
    packs: [mobilityEnergyPack, ...(options?.extraPacks ?? [])],
    serverName: "test-mobility-pack",
    ...(options?.enabledPacks !== undefined ? { enabledPacks: options.enabledPacks } : {}),
  });
}

async function withSmardHarness<T>(
  fn: (harness: SmardHarness) => Promise<T>,
  options?: { enabledPacks?: string; extraPacks?: readonly ToolPack[] },
): Promise<T> {
  const harness = await createSmardHarness(options);
  try {
    return await fn(harness);
  } finally {
    await harness.close();
  }
}

function callSmard(harness: SmardHarness, args: Record<string, unknown> = {}) {
  return harness.client.callTool({ name: "de_electricity_grid", arguments: args });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mobilityEnergyPack assembly & registration", () => {
  it("exports a frozen mobility ToolPack registering both zero-key tools with read-only annotations and schema", async () => {
    expect(Object.isFrozen(mobilityEnergyPack)).toBe(true);
    expect(Object.isFrozen(mobilityEnergyPack.tools)).toBe(true);
    expect(mobilityEnergyPack.id).toBe("mobility");
    expect(mobilityEnergyPack.description.length).toBeGreaterThan(0);
    expect(mobilityEnergyPack.tools).toEqual([autobahnStatusTool, electricityGridTool]);
    expect(AUTOBAHN_SOURCE).toBe("verkehr.autobahn.de");
    expect(MAX_SMARD_CHUNKS_PER_FILTER).toBe(4);
    expect(SMARD_API_BASE_URL).toBe("https://www.smard.de/app/chart_data");
    expect(SMARD_SOURCE).toBe("smard.de");

    await withSmardHarness(async (harness) => {
      expect(harness.summary.activePacks).toEqual(["mobility"]);
      expect(harness.summary.registeredTools).toEqual([
        "de_autobahn_status",
        "de_electricity_grid",
      ]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_autobahn_status", "de_electricity_grid"]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }

      const gridTool = tools.find((tool) => tool.name === "de_electricity_grid");
      const props = gridTool?.inputSchema.properties as
        Record<string, { enum?: string[]; type?: string }> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["lookbackPoints", "region", "resolution"]);
      expect(props?.region?.enum).toEqual([...SMARD_REGIONS]);
      expect(props?.resolution?.enum).toEqual(["hour", "day", "week"]);
      expect([...SMARD_RESOLUTIONS]).toEqual(["hour", "day", "week"]);
    });
  });

  it("skips both mobility tools cleanly when mobility is excluded from enabledPacks", async () => {
    const geoStubPack: ToolPack = {
      id: "geo",
      description: "Stub geo pack for mobility pack-gating test",
      tools: [
        defineTool({
          name: "de_stub_geo",
          pack: "geo",
          title: "Stub Geo",
          description: "Stub tool used to verify mobility pack gating.",
          inputSchema: {},
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute() {
            return formatToolResult({ source: "stub", data: { ok: true } });
          },
        }),
      ],
    };

    await withSmardHarness(
      async (harness) => {
        expect(harness.summary.activePacks).toEqual(["geo"]);
        expect(harness.summary.skippedPacks).toEqual(["mobility"]);
        expect(harness.summary.registeredTools).toEqual(["de_stub_geo"]);
        const { tools } = await harness.client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
      },
      { enabledPacks: "geo", extraPacks: [geoStubPack] },
    );
  });
});

describe("de_electricity_grid via assembled mobilityEnergyPack + McpServer + InMemoryTransport", () => {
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

  it("constructs matching regional index and chunk URLs for DE-LU and all four German TSOs", async () => {
    for (const region of ["DE-LU", "50Hertz", "Amprion", "TenneT", "TransnetBW"] as const) {
      const { fetchMock, requestedUrls } = createDeFixtureFetchMock({ region });
      vi.stubGlobal("fetch", fetchMock);

      await withSmardHarness(async (harness) => {
        const result = await callSmard(harness, { region, resolution: "hour", lookbackPoints: 4 });
        expect(result.isError).not.toBe(true);
        const payload = parseToolPayload<SmardPayload>(result);

        expect(payload.data.region).toBe(region);
        expect(payload.data.returnedTrendPoints).toBe(4);
        expect(payload.data.trend).toHaveLength(4);
        expect(requestedUrls).toContain(`${SMARD_API_BASE_URL}/410/${region}/index_hour.json`);
        expect(requestedUrls).toContain(
          `${SMARD_API_BASE_URL}/4068/${region}/4068_${region}_hour_1797202800000.json`,
        );
      });
    }
  });

  it("computes energy-weighted periodSummary renewableSharePct, demand stats, and source breakdown accurately", async () => {
    const t1 = 1797202800000;
    const t2 = 1797206400000;
    // Hour 1: demand=300, solar=0, wind_onshore=100, gas=100 -> gen=200, ren=100 (50.0%)
    // Hour 2: demand=700, solar=200, wind_onshore=200, gas=100 -> gen=500, ren=400 (80.0%)
    // Energy-weighted period renewableSharePct = (100 + 400) / (200 + 500) * 100 = 71.4% (NOT 65.0%)
    const { fetchMock } = createSyntheticSeriesMock({
      410: [
        [t1, 300],
        [t2, 700],
      ],
      4068: [
        [t1, 0],
        [t2, 200],
      ],
      4067: [
        [t1, 100],
        [t2, 200],
      ],
      4071: [
        [t1, 100],
        [t2, 100],
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 10 }),
      );

      expect(payload.data.periodSummary).toEqual({
        startTimestamp: new Date(t1).toISOString(),
        endTimestamp: new Date(t2).toISOString(),
        pointCount: 2,
        avgDemandMw: 500,
        minDemandMw: 300,
        maxDemandMw: 700,
        avgGenerationMw: 350,
        avgRenewableMw: 250,
        avgConventionalMw: 100,
        renewableSharePct: 71.4,
        minRenewableSharePct: 50,
        maxRenewableSharePct: 80,
        breakdown: [
          { key: "solar", label: "Solar", category: "renewable", mw: 100, sharePct: 28.6 },
          {
            key: "wind_onshore",
            label: "Wind Onshore",
            category: "renewable",
            mw: 150,
            sharePct: 42.9,
          },
          { key: "gas", label: "Natural Gas", category: "conventional", mw: 100, sharePct: 28.6 },
        ],
      });
    });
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

  it("clamps small negative generation telemetry to 0 and returns null percentages when total generation is zero", async () => {
    const t1 = 1797202800000;
    const t2 = 1797206400000;
    const { fetchMock } = createSyntheticSeriesMock({
      410: [
        [t1, 1200],
        [t2, 1000],
      ],
      4068: [
        [t1, -5.2],
        [t2, -12.4],
      ],
      4067: [
        [t1, 600],
        [t2, 0],
      ],
      4071: [
        [t1, 400],
        [t2, 0],
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 2 }),
      );

      // Newest point (t2) has clamped solar=0, wind=0, gas=0 -> totalGenerationMw=0 and null percentages
      expect(payload.data.latestSnapshot).toEqual({
        timestamp: new Date(t2).toISOString(),
        demandMw: 1000,
        totalGenerationMw: 0,
        renewableGenerationMw: 0,
        conventionalGenerationMw: 0,
        renewableSharePct: null,
        breakdown: [
          { key: "solar", label: "Solar", category: "renewable", mw: 0, sharePct: null },
          {
            key: "wind_onshore",
            label: "Wind Onshore",
            category: "renewable",
            mw: 0,
            sharePct: null,
          },
          { key: "gas", label: "Natural Gas", category: "conventional", mw: 0, sharePct: null },
        ],
      });

      // Earlier point (t1) has solar clamped to 0 so renewable share stays strictly in [0, 100]
      expect(payload.data.trend[1]).toEqual({
        timestamp: new Date(t1).toISOString(),
        demandMw: 1200,
        generationMw: 1000,
        renewableMw: 600,
        renewableSharePct: 60,
      });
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

  it("falls back to timestamps with at least one active generation filter when strict intersection is empty", async () => {
    const t1 = 1797202800000;
    const t2 = 1797206400000;
    const { fetchMock } = createSyntheticSeriesMock({
      4068: [
        [t1, 500],
        [t2, null],
      ],
      4067: [
        [t1, null],
        [t2, 1000],
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 5 }),
      );

      expect(payload.data.latestSnapshot).toEqual({
        timestamp: new Date(t2).toISOString(),
        demandMw: null,
        totalGenerationMw: 1000,
        renewableGenerationMw: 1000,
        conventionalGenerationMw: 0,
        renewableSharePct: 100,
        breakdown: [
          { key: "solar", label: "Solar", category: "renewable", mw: null, sharePct: null },
          {
            key: "wind_onshore",
            label: "Wind Onshore",
            category: "renewable",
            mw: 1000,
            sharePct: 100,
          },
        ],
      });
      expect(payload.data.periodSummary.avgDemandMw).toBeNull();
      expect(payload.data.periodSummary.minDemandMw).toBeNull();
      expect(payload.data.periodSummary.maxDemandMw).toBeNull();
      expect(payload.data.periodSummary.pointCount).toBe(2);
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

    expect(
      smardChunkResponseSchema.safeParse({
        meta_data: { version: 1 },
        series: [[1797202800000, Number.POSITIVE_INFINITY]],
      }).success,
    ).toBe(false);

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

  it("returns null period breakdown metrics when an active source only has observations before the lookback window", async () => {
    const t1 = 1797202800000;
    const t2 = 1797206400000;
    const { fetchMock } = createSyntheticSeriesMock({
      4068: [[t1, 500]],
      4067: [[t2, 1000]],
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 1 }),
      );

      expect(payload.data.periodSummary.pointCount).toBe(1);
      expect(payload.data.periodSummary.breakdown).toEqual([
        { key: "solar", label: "Solar", category: "renewable", mw: null, sharePct: null },
        {
          key: "wind_onshore",
          label: "Wind Onshore",
          category: "renewable",
          mw: 1000,
          sharePct: 100,
        },
      ]);
    });
  });

  it("guards alignSmardTimestamps against non-positive or non-finite lookbackPoints", () => {
    const solar = SMARD_GENERATION_FILTERS[0]!;
    const active = [{ filter: solar, points: new Map([[1797202800000, 100]]) }];
    expect(alignSmardTimestamps(undefined, active, 0)).toEqual([]);
    expect(alignSmardTimestamps(undefined, active, -3)).toEqual([]);
    expect(alignSmardTimestamps(undefined, active, Number.NaN)).toEqual([]);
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

  it("backfills across Monday weekly chunk boundaries and prefers finite values over null on overlapping timestamps", async () => {
    const rollover = loadJsonFixture("mobility-energy/smard-de-hour-rollover.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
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

  it("recovers cleanly from a newly pre-allocated 100%-null latest chunk by walking back into preceding chunks", async () => {
    const rollover = loadJsonFixture("mobility-energy/smard-de-hour-rollover.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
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
    const rollover = loadJsonFixture("mobility-energy/smard-de-hour-rollover.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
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

  it("prefers the newer chunk's finite value when two adjacent chunks both contain a finite value for an overlapping timestamp", async () => {
    const tOld = 1796598000000;
    const tOverlap = 1797202800000;
    const tNew = 1797206400000;
    const oldChunk: Partial<Record<number, SmardChunkFixture>> = {};
    const newChunk: Partial<Record<number, SmardChunkFixture>> = {};
    for (const filterId of ALL_FILTER_IDS) {
      oldChunk[filterId] = {
        meta_data: { version: 1, created: 1797626021853 },
        series: [
          [tOld, filterId === 410 ? 40000 : 1000],
          [tOverlap, filterId === 410 ? 41000 : 1000],
        ],
      };
      newChunk[filterId] = {
        meta_data: { version: 1, created: 1797626021853 },
        series: [
          [tOverlap, filterId === 410 ? 45000 : 2000],
          [tNew, filterId === 410 ? 46000 : 2000],
        ],
      };
    }

    const { fetchMock } = createDeFixtureFetchMock({
      indexTimestamps: [tOld, tOverlap],
      chunksByTimestamp: {
        [String(tOld)]: oldChunk,
        [String(tOverlap)]: newChunk,
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { lookbackPoints: 3 }),
      );
      expect(payload.data.returnedTrendPoints).toBe(3);
      const overlapPoint = payload.data.trend.find(
        (point) => point.timestamp === new Date(tOverlap).toISOString(),
      );
      expect(overlapPoint?.demandMw).toBe(45000);
      expect(overlapPoint?.generationMw).toBe(16000);
    });
  });

  it("normalizes daily MWh series to average MW using DST-bounded 23h/24h/25h intervals and nominal 24h fallback", async () => {
    const dayFixture = loadJsonFixture("mobility-energy/smard-de-day-chunks.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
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

  it("backfills daily chunks across a January yearly rollover and applies nominal 24h fallback at the end of a series", async () => {
    const dayFixture = loadJsonFixture("mobility-energy/smard-de-day-chunks.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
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
    const weekFixture = loadJsonFixture("mobility-energy/smard-de-week-chunks.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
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

  it("constructs matching day and week URLs across DE-LU and all four German TSO regions", async () => {
    const dayFixture = loadJsonFixture("mobility-energy/smard-de-day-chunks.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };
    const weekFixture = loadJsonFixture("mobility-energy/smard-de-week-chunks.json") as {
      indexTimestamps: number[];
      chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
    };

    for (const region of ["DE-LU", "50Hertz", "Amprion", "TenneT", "TransnetBW"] as const) {
      for (const [resolution, fixture, latestTs] of [
        ["day", dayFixture, 1767222000000],
        ["week", weekFixture, 1766962800000],
      ] as const) {
        const { fetchMock, requestedUrls } = createDeFixtureFetchMock({
          region,
          resolution,
          indexTimestamps: fixture.indexTimestamps,
          chunksByTimestamp: fixture.chunks,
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

  it("falls back to nominal 24h and 168h durations when the final numeric daily or weekly point has no following timestamp", async () => {
    const singleDayTs = 1767222000000;
    const dayOverrides: Partial<Record<number, SmardChunkFixture>> = {};
    const weekOverrides: Partial<Record<number, SmardChunkFixture>> = {};
    for (const filterId of ALL_FILTER_IDS) {
      dayOverrides[filterId] = {
        meta_data: { version: 1, created: 1797595808849 },
        series: [[singleDayTs, filterId === 410 ? 1_200_000 : 120_000]],
      };
      weekOverrides[filterId] = {
        meta_data: { version: 1, created: 1797287004404 },
        series: [[singleDayTs, filterId === 410 ? 8_400_000 : 840_000]],
      };
    }

    const dayMock = createDeFixtureFetchMock({
      resolution: "day",
      indexTimestamps: [singleDayTs],
      chunkOverrides: dayOverrides,
    });
    vi.stubGlobal("fetch", dayMock.fetchMock);
    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { resolution: "day", lookbackPoints: 1 }),
      );
      expect(payload.data.latestSnapshot.demandMw).toBe(50000);
      expect(payload.data.latestSnapshot.totalGenerationMw).toBe(40000);
    });

    const weekMock = createDeFixtureFetchMock({
      resolution: "week",
      indexTimestamps: [singleDayTs],
      chunkOverrides: weekOverrides,
    });
    vi.stubGlobal("fetch", weekMock.fetchMock);
    await withSmardHarness(async (harness) => {
      const payload = parseToolPayload<SmardPayload>(
        await callSmard(harness, { resolution: "week", lookbackPoints: 1 }),
      );
      expect(payload.data.latestSnapshot.demandMw).toBe(50000);
      expect(payload.data.latestSnapshot.totalGenerationMw).toBe(40000);
    });
  });
});
