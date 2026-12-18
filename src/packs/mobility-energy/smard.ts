import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { classifyToolError, formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import { latestIsoTimestamp } from "../../core/text.js";
import {
  SMARD_FILTERS,
  SMARD_REGIONS,
  SMARD_RESOLUTIONS,
  alignSmardTimestamps,
  computeSmardAnalytics,
  extractHourlySeriesPoints,
  normalizeIndexTimestamps,
  smardChunkResponseSchema,
  smardIndexResponseSchema,
  type ActiveGenerationSeries,
  type DegradedSmardFilter,
  type SmardFilterDescriptor,
  type SmardFilterKey,
  type SmardGenerationKey,
  type SmardGridResponseData,
  type SmardLatestSnapshot,
  type SmardPeriodSummary,
  type SmardRegion,
  type SmardResolution,
  type SmardSourceBreakdownItem,
  type SmardTrendPoint,
} from "./smard-normalize.js";

export {
  SMARD_FILTERS,
  SMARD_REGIONS,
  SMARD_RESOLUTIONS,
  type DegradedSmardFilter,
  type SmardFilterDescriptor,
  type SmardFilterKey,
  type SmardGenerationKey,
  type SmardGridResponseData,
  type SmardLatestSnapshot,
  type SmardPeriodSummary,
  type SmardRegion,
  type SmardResolution,
  type SmardSourceBreakdownItem,
  type SmardTrendPoint,
};

export const SMARD_SOURCE = "smard.de";
export const SMARD_API_BASE_URL = "https://www.smard.de/app/chart_data";
export const SMARD_CACHE_TTL_SECONDS = 900;

export const DEFAULT_SMARD_REGION: SmardRegion = "DE";
export const DEFAULT_SMARD_RESOLUTION: SmardResolution = "hour";
export const DEFAULT_LOOKBACK_POINTS = 24;
export const MAX_LOOKBACK_POINTS = 168;

const electricityGridInputShape = {
  region: z
    .enum(SMARD_REGIONS)
    .default(DEFAULT_SMARD_REGION)
    .describe(
      "German grid region: 'DE', 'DE-LU' bidding zone, or TSO control area ('50Hertz', 'Amprion', 'TenneT', 'TransnetBW'). Default 'DE'.",
    ),
  resolution: z
    .enum(SMARD_RESOLUTIONS)
    .default(DEFAULT_SMARD_RESOLUTION)
    .describe("Time-series resolution ('hour'). Default 'hour'."),
  lookbackPoints: z
    .number()
    .int()
    .min(1)
    .max(MAX_LOOKBACK_POINTS)
    .default(DEFAULT_LOOKBACK_POINTS)
    .describe("Number of recent aligned intervals to include (integer 1–168, default 24)."),
};

interface FetchedFilterResult {
  filter: SmardFilterDescriptor;
  points: Map<number, number>;
  allCached: boolean;
  retrievedAt: string;
}

function buildSmardIndexUrl(
  filterId: number,
  region: SmardRegion,
  resolution: SmardResolution,
): string {
  const encodedRegion = encodeURIComponent(region);
  return `${SMARD_API_BASE_URL}/${filterId}/${encodedRegion}/index_${resolution}.json`;
}

function buildSmardChunkUrl(
  filterId: number,
  region: SmardRegion,
  resolution: SmardResolution,
  timestampMs: number,
): string {
  const encodedRegion = encodeURIComponent(region);
  return `${SMARD_API_BASE_URL}/${filterId}/${encodedRegion}/${filterId}_${encodedRegion}_${resolution}_${timestampMs}.json`;
}

async function fetchFilterLatestChunk(
  filter: SmardFilterDescriptor,
  region: SmardRegion,
  resolution: SmardResolution,
  ctx: ToolContext,
): Promise<FetchedFilterResult> {
  const indexUrl = buildSmardIndexUrl(filter.id, region, resolution);
  const indexResponse = await ctx.http.fetchJson(indexUrl, {
    schema: smardIndexResponseSchema,
    ttlSeconds: SMARD_CACHE_TTL_SECONDS,
  });

  const timestamps = normalizeIndexTimestamps(indexResponse.data.timestamps);
  if (timestamps.length === 0) {
    return {
      filter,
      points: new Map(),
      allCached: indexResponse.cached,
      retrievedAt: indexResponse.retrievedAt,
    };
  }

  const latestTimestamp = timestamps[timestamps.length - 1]!;
  const chunkUrl = buildSmardChunkUrl(filter.id, region, resolution, latestTimestamp);
  const chunkResponse = await ctx.http.fetchJson(chunkUrl, {
    schema: smardChunkResponseSchema,
    ttlSeconds: SMARD_CACHE_TTL_SECONDS,
  });

  const points = extractHourlySeriesPoints(chunkResponse.data.series, filter.role === "generation");
  return {
    filter,
    points,
    allCached: indexResponse.cached && chunkResponse.cached,
    retrievedAt: latestIsoTimestamp(indexResponse.retrievedAt, chunkResponse.retrievedAt),
  };
}

function reconcileTruncatedTrendCount(data: unknown): void {
  if (data === null || typeof data !== "object") {
    return;
  }
  const payload = data as Partial<SmardGridResponseData>;
  if (Array.isArray(payload.trend)) {
    payload.returnedTrendPoints = payload.trend.length;
  }
}

async function executeElectricityGrid(
  input: { region: SmardRegion; resolution: SmardResolution; lookbackPoints: number },
  ctx: ToolContext,
): Promise<CallToolResult> {
  const { region, resolution, lookbackPoints } = input;

  const settled = await Promise.allSettled(
    SMARD_FILTERS.map((filter) => fetchFilterLatestChunk(filter, region, resolution, ctx)),
  );

  let activeDemand: Map<number, number> | undefined;
  const activeGeneration: ActiveGenerationSeries[] = [];
  const unavailableSources: SmardFilterKey[] = [];
  const degradedFilters: DegradedSmardFilter[] = [];
  const rejectedErrors: unknown[] = [];
  const generationRejectedErrors: unknown[] = [];
  let succeededCount = 0;
  let succeededGenerationCount = 0;
  let allCached = true;
  let latestRetrievedAt = "";

  for (const [index, outcome] of settled.entries()) {
    const filter = SMARD_FILTERS[index]!;
    if (outcome.status === "rejected") {
      allCached = false;
      rejectedErrors.push(outcome.reason);
      if (filter.role === "generation") {
        generationRejectedErrors.push(outcome.reason);
      }
      const classified = classifyToolError(outcome.reason);
      degradedFilters.push({
        filterId: filter.id,
        key: filter.key,
        code: classified.code,
        message: classified.message,
      });
      continue;
    }

    succeededCount += 1;
    const { points, allCached: filterCached, retrievedAt } = outcome.value;
    if (!filterCached) {
      allCached = false;
    }
    latestRetrievedAt = latestIsoTimestamp(latestRetrievedAt, retrievedAt);

    if (filter.role === "demand") {
      if (points.size > 0) {
        activeDemand = points;
      } else {
        unavailableSources.push(filter.key);
      }
      continue;
    }

    succeededGenerationCount += 1;
    if (points.size > 0) {
      activeGeneration.push({ filter, points });
    } else {
      unavailableSources.push(filter.key);
    }
  }

  if (succeededCount === 0) {
    return formatToolError(rejectedErrors[0], {
      source: SMARD_SOURCE,
      maxResponseChars: ctx.config.maxResponseChars,
      hint: `All SMARD electricity grid filters failed for region "${region}" (${resolution}). Retry shortly or query region "DE".`,
    });
  }

  if (succeededGenerationCount === 0) {
    return formatToolError(generationRejectedErrors[0], {
      source: SMARD_SOURCE,
      ...(latestRetrievedAt ? { retrievedAt: latestRetrievedAt } : {}),
      maxResponseChars: ctx.config.maxResponseChars,
      hint: `All SMARD generation filters failed for region "${region}" (${resolution}), so generation mix and renewable share cannot be computed. Retry shortly or query region "DE".`,
    });
  }

  const windowTimestamps = alignSmardTimestamps(activeDemand, activeGeneration, lookbackPoints);
  if (windowTimestamps.length === 0) {
    return formatToolError(
      new Error(
        `No usable SMARD electricity generation data points available for region "${region}" (${resolution}).`,
      ),
      {
        source: SMARD_SOURCE,
        ...(latestRetrievedAt ? { retrievedAt: latestRetrievedAt } : {}),
        maxResponseChars: ctx.config.maxResponseChars,
        hint: `SMARD returned no published numeric generation values for region "${region}" (${resolution}). Retry later or try region "DE".`,
      },
    );
  }

  const { latestSnapshot, periodSummary, trend } = computeSmardAnalytics(
    windowTimestamps,
    activeDemand,
    activeGeneration,
  );

  const activeSources: SmardGenerationKey[] = activeGeneration.map((entry) => entry.filter.key);

  const data: SmardGridResponseData = {
    region,
    resolution,
    unit: "MW",
    requestedLookbackPoints: lookbackPoints,
    returnedTrendPoints: trend.length,
    activeSources,
    unavailableSources,
    degradedFilters,
    latestSnapshot,
    periodSummary,
    trend,
  };

  return formatToolResult({
    source: SMARD_SOURCE,
    retrievedAt: latestRetrievedAt || new Date().toISOString(),
    cached: allCached && degradedFilters.length === 0,
    maxResponseChars: ctx.config.maxResponseChars,
    onTruncate: reconcileTruncatedTrendCount,
    data,
  });
}

export const electricityGridTool = defineTool({
  name: "de_electricity_grid",
  pack: "mobility",
  title: "German Electricity Grid Analytics (SMARD)",
  description:
    "Query live German electricity grid load, generation mix by source, renewable energy share, and recent hourly trends from Bundesnetzagentur SMARD (smard.de).",
  source: SMARD_SOURCE,
  inputSchema: electricityGridInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  execute: executeElectricityGrid,
});
