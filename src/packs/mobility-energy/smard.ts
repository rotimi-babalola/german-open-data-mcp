import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { RateLimitError, UpstreamHttpError } from "../../core/errors.js";
import { classifyToolError, formatToolError, formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
  type ToolContext,
} from "../../core/registry.js";
import { latestIsoTimestamp } from "../../core/text.js";
import {
  SMARD_FILTERS,
  SMARD_REGIONS,
  SMARD_RESOLUTIONS,
  alignSmardTimestamps,
  computeSmardAnalytics,
  normalizeIndexTimestamps,
  normalizeSmardSeries,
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
  type SmardSeriesPoint,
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
export const MAX_SMARD_CHUNKS_PER_FILTER = 4;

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
    .describe("Time-series resolution ('hour', 'day', or 'week'). Default 'hour'."),
  lookbackPoints: z
    .number()
    .int()
    .min(1)
    .max(MAX_LOOKBACK_POINTS)
    .default(DEFAULT_LOOKBACK_POINTS)
    .describe("Number of recent aligned intervals to include (integer 1–168, default 24)."),
};

interface FetchedFilterResult {
  points: Map<number, number>;
  allCached: boolean;
  retrievedAt: string;
}

type FilterOutcome =
  | { status: "fulfilled"; filter: SmardFilterDescriptor; value: FetchedFilterResult }
  | { status: "rejected"; filter: SmardFilterDescriptor; reason: unknown };

interface CollectedSmardFilters {
  activeDemand: Map<number, number> | undefined;
  activeGeneration: ActiveGenerationSeries[];
  unavailableSources: SmardFilterKey[];
  degradedFilters: DegradedSmardFilter[];
  firstError: { reason: unknown } | undefined;
  firstGenerationError: { reason: unknown } | undefined;
  allCached: boolean;
  latestRetrievedAt: string;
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

async function fetchFilterWithBackfill(
  filter: SmardFilterDescriptor,
  region: SmardRegion,
  resolution: SmardResolution,
  lookbackPoints: number,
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
      points: new Map(),
      allCached: indexResponse.cached,
      retrievedAt: indexResponse.retrievedAt,
    };
  }

  const chunksNewestFirst: SmardSeriesPoint[][] = [];
  const seenFiniteTimestamps = new Set<number>();
  const candidateTimestamps = timestamps.slice(-MAX_SMARD_CHUNKS_PER_FILTER).reverse();
  let allCached = indexResponse.cached;
  let retrievedAt = indexResponse.retrievedAt;

  for (const chunkTimestamp of candidateTimestamps) {
    const chunkUrl = buildSmardChunkUrl(filter.id, region, resolution, chunkTimestamp);
    const chunkResponse = await ctx.http.fetchJson(chunkUrl, {
      schema: smardChunkResponseSchema,
      ttlSeconds: SMARD_CACHE_TTL_SECONDS,
    });
    allCached = allCached && chunkResponse.cached;
    retrievedAt = latestIsoTimestamp(retrievedAt, chunkResponse.retrievedAt);
    chunksNewestFirst.push(chunkResponse.data.series);

    for (const [timestampMs, rawValue] of chunkResponse.data.series) {
      if (rawValue !== null) {
        seenFiniteTimestamps.add(timestampMs);
      }
    }

    if (seenFiniteTimestamps.size >= lookbackPoints) {
      break;
    }
  }

  const points = normalizeSmardSeries(chunksNewestFirst, resolution, filter.role === "generation");
  return {
    points,
    allCached,
    retrievedAt,
  };
}

function collectSettledFilters(outcomes: readonly FilterOutcome[]): CollectedSmardFilters {
  let activeDemand: Map<number, number> | undefined;
  const activeGeneration: ActiveGenerationSeries[] = [];
  const unavailableSources: SmardFilterKey[] = [];
  const degradedFilters: DegradedSmardFilter[] = [];
  let firstError: { reason: unknown } | undefined;
  let firstGenerationError: { reason: unknown } | undefined;
  let allCached = true;
  let latestRetrievedAt = "";

  for (const outcome of outcomes) {
    const { filter } = outcome;
    if (outcome.status === "rejected") {
      allCached = false;
      firstError ??= { reason: outcome.reason };
      if (filter.role === "generation") {
        firstGenerationError ??= { reason: outcome.reason };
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

    const { points, allCached: filterCached, retrievedAt } = outcome.value;
    if (!filterCached) {
      allCached = false;
    }
    latestRetrievedAt = latestIsoTimestamp(latestRetrievedAt, retrievedAt);

    if (points.size === 0) {
      unavailableSources.push(filter.key);
      continue;
    }

    if (filter.role === "demand") {
      activeDemand = points;
    } else {
      activeGeneration.push({ filter, points });
    }
  }

  return {
    activeDemand,
    activeGeneration,
    unavailableSources,
    degradedFilters,
    firstError,
    firstGenerationError,
    allCached,
    latestRetrievedAt,
  };
}

function buildSmardHintOption(
  error: unknown,
  region: SmardRegion,
  resolution: SmardResolution,
  scope: "all" | "generation" | "empty",
): { hint?: string } {
  if (
    error instanceof RateLimitError ||
    (error instanceof UpstreamHttpError && error.status === 429)
  ) {
    return {};
  }

  const fallbackAction = region === "DE" ? "Retry shortly." : 'Retry shortly or query region "DE".';
  if (scope === "all") {
    return {
      hint: `All SMARD electricity grid filters failed for region "${region}" (${resolution}). ${fallbackAction}`,
    };
  }
  if (scope === "generation") {
    return {
      hint: `No SMARD generation filters returned usable data for region "${region}" (${resolution}) due to upstream failures, so generation mix and renewable share cannot be computed. ${fallbackAction}`,
    };
  }
  return {
    hint: `SMARD returned no published numeric generation values for region "${region}" (${resolution}). ${fallbackAction}`,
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
  input: InferToolInput<typeof electricityGridInputShape>,
  ctx: ToolContext,
): Promise<CallToolResult> {
  const { region, resolution, lookbackPoints } = input;

  const outcomes: FilterOutcome[] = await Promise.all(
    SMARD_FILTERS.map((filter): Promise<FilterOutcome> =>
      fetchFilterWithBackfill(filter, region, resolution, lookbackPoints, ctx).then(
        (value) => ({ status: "fulfilled", filter, value }),
        (reason: unknown) => ({ status: "rejected", filter, reason }),
      ),
    ),
  );

  const {
    activeDemand,
    activeGeneration,
    unavailableSources,
    degradedFilters,
    firstError,
    firstGenerationError,
    allCached,
    latestRetrievedAt,
  } = collectSettledFilters(outcomes);

  if (degradedFilters.length === SMARD_FILTERS.length) {
    return formatToolError(firstError?.reason, {
      source: SMARD_SOURCE,
      maxResponseChars: ctx.config.maxResponseChars,
      ...buildSmardHintOption(firstError?.reason, region, resolution, "all"),
    });
  }

  if (activeGeneration.length === 0 && firstGenerationError !== undefined) {
    return formatToolError(firstGenerationError.reason, {
      source: SMARD_SOURCE,
      ...(latestRetrievedAt ? { retrievedAt: latestRetrievedAt } : {}),
      maxResponseChars: ctx.config.maxResponseChars,
      ...buildSmardHintOption(firstGenerationError.reason, region, resolution, "generation"),
    });
  }

  const [firstTs, ...restTs] = alignSmardTimestamps(activeDemand, activeGeneration, lookbackPoints);
  if (firstTs === undefined) {
    const emptyError = new Error(
      `No usable SMARD electricity generation data points available for region "${region}" (${resolution}).`,
    );
    return formatToolError(emptyError, {
      source: SMARD_SOURCE,
      ...(latestRetrievedAt ? { retrievedAt: latestRetrievedAt } : {}),
      maxResponseChars: ctx.config.maxResponseChars,
      ...buildSmardHintOption(emptyError, region, resolution, "empty"),
    });
  }

  const { latestSnapshot, periodSummary, trend } = computeSmardAnalytics(
    [firstTs, ...restTs],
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
    cached: allCached,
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
    "Query live German electricity grid load, generation mix by source, renewable energy share, and recent hourly, daily, or weekly trends from Bundesnetzagentur SMARD (smard.de).",
  source: SMARD_SOURCE,
  inputSchema: electricityGridInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  execute: executeElectricityGrid,
});
