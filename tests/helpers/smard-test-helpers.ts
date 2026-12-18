import { vi } from "vitest";
import {
  mobilityEnergyPack,
  type SmardGridResponseData,
} from "../../src/packs/mobility-energy/index.js";
import { createToolTestHarness, jsonResponse, loadJsonFixture } from "./mcp-tool-harness.js";

export const ALL_FILTER_IDS = [410, 4068, 4067, 1225, 1226, 4066, 4071, 1223, 4069] as const;

export interface SmardChunkFixture {
  meta_data?: { version?: number; created?: number };
  series: Array<[number, number | null]>;
}

export interface SmardMultiChunkFixture {
  indexTimestamps: number[];
  chunks: Record<string, Partial<Record<number, SmardChunkFixture>>>;
}

export interface SmardPayload {
  source: string;
  retrievedAt: string;
  cached: boolean;
  truncated?: boolean;
  hint?: string;
  data: SmardGridResponseData;
}

export function loadMultiChunkFixture(filename: string): SmardMultiChunkFixture {
  return loadJsonFixture(`mobility-energy/${filename}`) as SmardMultiChunkFixture;
}

export function createDeFixtureFetchMock(options?: {
  region?: string;
  resolution?: "hour" | "day" | "week";
  indexTimestamps?: number[];
  chunkOverrides?: Partial<Record<number, SmardChunkFixture>>;
  chunksByTimestamp?: Record<string, Partial<Record<number, SmardChunkFixture>>>;
  indexOverrides?: Partial<Record<number, { timestamps: number[] }>>;
}) {
  const region = options?.region ?? "DE";
  const resolution = options?.resolution ?? "hour";
  let defaultIndex: { timestamps: number[] } | undefined;
  let defaultChunks: Record<string, SmardChunkFixture> | undefined;
  const getDefaultIndex = () => {
    defaultIndex ??= loadJsonFixture("mobility-energy/smard-de-hour-index.json") as {
      timestamps: number[];
    };
    return defaultIndex;
  };
  const getDefaultChunks = () => {
    defaultChunks ??= loadJsonFixture("mobility-energy/smard-de-hour-chunks.json") as Record<
      string,
      SmardChunkFixture
    >;
    return defaultChunks;
  };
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
      if (options?.indexTimestamps !== undefined) {
        return Promise.resolve(jsonResponse({ timestamps: options.indexTimestamps }));
      }
      if (resolution === "hour") {
        return Promise.resolve(jsonResponse(getDefaultIndex()));
      }
    }

    const chunkMatch =
      /^\/app\/chart_data\/(\d+)\/([^/]+)\/(\d+)_([^_]+)_(hour|day|week)_(\d+)\.json$/.exec(
        url.pathname,
      );
    if (chunkMatch) {
      const filterId = Number(chunkMatch[1]);
      const reqRegion = chunkMatch[2];
      const fileFilterId = Number(chunkMatch[3]);
      const fileRegion = chunkMatch[4];
      const reqResolution = chunkMatch[5];
      const reqTimestamp = chunkMatch[6];
      if (
        fileFilterId !== filterId ||
        fileRegion !== reqRegion ||
        reqRegion !== region ||
        reqResolution !== resolution
      ) {
        return Promise.resolve(jsonResponse({ error: "wrong region or resolution" }, 404));
      }
      const override = options?.chunkOverrides?.[filterId];
      if (override !== undefined) {
        return Promise.resolve(jsonResponse(override));
      }
      if (options?.chunksByTimestamp !== undefined) {
        const byTimestamp =
          reqTimestamp !== undefined
            ? options.chunksByTimestamp[reqTimestamp]?.[filterId]
            : undefined;
        if (byTimestamp !== undefined) {
          return Promise.resolve(jsonResponse(byTimestamp));
        }
        return Promise.reject(
          new Error(
            `Unexpected SMARD chunk timestamp ${reqTimestamp ?? "(missing)"} for filter ${filterId}: ${urlStr}`,
          ),
        );
      }
      if (resolution === "hour") {
        const fixture = getDefaultChunks()[String(filterId)];
        if (fixture !== undefined) {
          return Promise.resolve(jsonResponse(fixture));
        }
      }
    }

    return Promise.reject(new Error(`Unexpected SMARD URL: ${urlStr}`));
  });

  return { fetchMock, requestedUrls };
}

export function createSyntheticSeriesMock(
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

export type SmardHarness = Awaited<ReturnType<typeof createSmardHarness>>;

function createSmardHarness() {
  return createToolTestHarness({
    packs: [mobilityEnergyPack],
    serverName: "test-mobility-pack",
  });
}

export async function withSmardHarness<T>(fn: (harness: SmardHarness) => Promise<T>): Promise<T> {
  const harness = await createSmardHarness();
  try {
    return await fn(harness);
  } finally {
    await harness.close();
  }
}

export function callSmard(harness: SmardHarness, args: Record<string, unknown> = {}) {
  return harness.client.callTool({ name: "de_electricity_grid", arguments: args });
}
