import { z } from "zod";

export const SMARD_REGIONS = ["DE", "DE-LU", "50Hertz", "Amprion", "TenneT", "TransnetBW"] as const;
export type SmardRegion = (typeof SMARD_REGIONS)[number];

export const SMARD_RESOLUTIONS = ["hour", "day", "week"] as const;
export type SmardResolution = (typeof SMARD_RESOLUTIONS)[number];

export type SmardGenerationCategory = "renewable" | "conventional";

export type SmardGenerationKey =
  | "solar"
  | "wind_onshore"
  | "wind_offshore"
  | "hydro"
  | "biomass"
  | "gas"
  | "lignite"
  | "hard_coal";

export type SmardFilterKey = "consumption" | SmardGenerationKey;

export interface SmardDemandFilterDescriptor {
  readonly id: 410;
  readonly key: "consumption";
  readonly label: "Total Grid Load";
  readonly role: "demand";
}

export interface SmardGenerationFilterDescriptor {
  readonly id: number;
  readonly key: SmardGenerationKey;
  readonly label: string;
  readonly role: "generation";
  readonly category: SmardGenerationCategory;
}

export type SmardFilterDescriptor = SmardDemandFilterDescriptor | SmardGenerationFilterDescriptor;

export const SMARD_DEMAND_FILTER: SmardDemandFilterDescriptor = {
  id: 410,
  key: "consumption",
  label: "Total Grid Load",
  role: "demand",
};

export const SMARD_GENERATION_FILTERS: readonly SmardGenerationFilterDescriptor[] = [
  { id: 4068, key: "solar", label: "Solar", role: "generation", category: "renewable" },
  {
    id: 4067,
    key: "wind_onshore",
    label: "Wind Onshore",
    role: "generation",
    category: "renewable",
  },
  {
    id: 1225,
    key: "wind_offshore",
    label: "Wind Offshore",
    role: "generation",
    category: "renewable",
  },
  { id: 1226, key: "hydro", label: "Hydro", role: "generation", category: "renewable" },
  { id: 4066, key: "biomass", label: "Biomass", role: "generation", category: "renewable" },
  { id: 4071, key: "gas", label: "Natural Gas", role: "generation", category: "conventional" },
  { id: 1223, key: "lignite", label: "Lignite", role: "generation", category: "conventional" },
  { id: 4069, key: "hard_coal", label: "Hard Coal", role: "generation", category: "conventional" },
];

export const SMARD_FILTERS: readonly SmardFilterDescriptor[] = [
  SMARD_DEMAND_FILTER,
  ...SMARD_GENERATION_FILTERS,
];

const MAX_ECMA_DATE_MS = 8_640_000_000_000_000;

const smardTimestampMsSchema = z.number().int().min(-MAX_ECMA_DATE_MS).max(MAX_ECMA_DATE_MS);

export const smardIndexResponseSchema = z.object({
  timestamps: z.array(smardTimestampMsSchema),
});

const smardMetaDataSchema = z
  .object({
    version: z.number().finite().nullish(),
    created: z.number().finite().nullish(),
  })
  .nullish();

const smardSeriesPointSchema = z.tuple([smardTimestampMsSchema, z.number().finite().nullable()]);

export const smardChunkResponseSchema = z.object({
  meta_data: smardMetaDataSchema,
  series: z.array(smardSeriesPointSchema),
});

export type SmardSeriesPoint = z.infer<typeof smardSeriesPointSchema>;

export interface SmardSourceBreakdownItem {
  key: SmardGenerationKey;
  label: string;
  category: SmardGenerationCategory;
  mw: number | null;
  sharePct: number | null;
}

export interface SmardLatestSnapshot {
  timestamp: string;
  demandMw: number | null;
  totalGenerationMw: number;
  renewableGenerationMw: number;
  conventionalGenerationMw: number;
  renewableSharePct: number | null;
  breakdown: SmardSourceBreakdownItem[];
}

export interface SmardPeriodSummary {
  startTimestamp: string;
  endTimestamp: string;
  pointCount: number;
  avgDemandMw: number | null;
  minDemandMw: number | null;
  maxDemandMw: number | null;
  avgGenerationMw: number;
  avgRenewableMw: number;
  avgConventionalMw: number;
  renewableSharePct: number | null;
  minRenewableSharePct: number | null;
  maxRenewableSharePct: number | null;
  breakdown: SmardSourceBreakdownItem[];
}

export interface SmardTrendPoint {
  timestamp: string;
  demandMw: number | null;
  generationMw: number;
  renewableMw: number;
  renewableSharePct: number | null;
}

export interface DegradedSmardFilter {
  filterId: number;
  key: SmardFilterKey;
  code: string;
  message: string;
}

export interface SmardGridResponseData {
  region: SmardRegion;
  resolution: SmardResolution;
  unit: "MW";
  requestedLookbackPoints: number;
  returnedTrendPoints: number;
  activeSources: SmardGenerationKey[];
  unavailableSources: SmardFilterKey[];
  degradedFilters: DegradedSmardFilter[];
  latestSnapshot: SmardLatestSnapshot;
  periodSummary: SmardPeriodSummary;
  trend: SmardTrendPoint[];
}

export interface ActiveGenerationSeries {
  readonly filter: SmardGenerationFilterDescriptor;
  readonly points: ReadonlyMap<number, number>;
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function computeSharePct(part: number, total: number): number | null {
  if (total <= 0) {
    return null;
  }
  return round1((part / total) * 100);
}

export function normalizeIndexTimestamps(timestamps: readonly number[]): number[] {
  return [...new Set(timestamps)].sort((a, b) => a - b);
}

export interface SmardSeriesAccumulator {
  readonly allTimestamps: Set<number>;
  readonly rawFiniteValues: Map<number, number>;
}

export function createSmardSeriesAccumulator(): SmardSeriesAccumulator {
  return {
    allTimestamps: new Set<number>(),
    rawFiniteValues: new Map<number, number>(),
  };
}

export function mergeChunkIntoAccumulator(
  acc: SmardSeriesAccumulator,
  series: readonly SmardSeriesPoint[],
): void {
  // Chunks arrive newest-to-oldest: keep the newer chunk's finite value on overlap,
  // while any finite value always beats null.
  const chunkFinite = new Map<number, number>();
  for (const [timestampMs, rawValue] of series) {
    acc.allTimestamps.add(timestampMs);
    if (rawValue !== null && Number.isFinite(rawValue)) {
      chunkFinite.set(timestampMs, rawValue);
    }
  }
  for (const [timestampMs, rawValue] of chunkFinite) {
    if (!acc.rawFiniteValues.has(timestampMs)) {
      acc.rawFiniteValues.set(timestampMs, rawValue);
    }
  }
}

const HOUR_MS = 3_600_000;

const RESOLUTION_DURATION_HOURS: Readonly<
  Record<SmardResolution, { readonly nominal: number; readonly min: number; readonly max: number }>
> = {
  hour: { nominal: 1, min: 1, max: 1 },
  day: { nominal: 24, min: 23, max: 25 },
  week: { nominal: 168, min: 167, max: 169 },
};

function resolveIntervalDurationHours(
  timestampMs: number,
  nextTimestampMs: number | undefined,
  resolution: SmardResolution,
): number {
  const bounds = RESOLUTION_DURATION_HOURS[resolution];
  if (resolution === "hour" || nextTimestampMs === undefined) {
    return bounds.nominal;
  }
  const gapHours = (nextTimestampMs - timestampMs) / HOUR_MS;
  if (gapHours >= bounds.min && gapHours <= bounds.max) {
    return gapHours;
  }
  return bounds.nominal;
}

export function finalizeSmardSeriesPoints(
  acc: SmardSeriesAccumulator,
  resolution: SmardResolution,
  clampNegative: boolean,
): Map<number, number> {
  const sortedTimestamps = [...acc.allTimestamps].sort((a, b) => a - b);
  const points = new Map<number, number>();
  for (const [index, timestampMs] of sortedTimestamps.entries()) {
    const rawValue = acc.rawFiniteValues.get(timestampMs);
    if (rawValue === undefined) {
      continue;
    }
    const durationHours = resolveIntervalDurationHours(
      timestampMs,
      sortedTimestamps[index + 1],
      resolution,
    );
    const mw = rawValue / durationHours;
    const value = clampNegative ? Math.max(0, mw) : mw;
    points.set(timestampMs, Object.is(value, -0) ? 0 : value);
  }
  return points;
}

export function alignSmardTimestamps(
  activeDemand: ReadonlyMap<number, number> | undefined,
  activeGeneration: readonly ActiveGenerationSeries[],
  lookbackPoints: number,
): number[] {
  const [firstGeneration, ...restGeneration] = activeGeneration;
  const limit = Math.trunc(lookbackPoints);
  if (firstGeneration === undefined || !Number.isFinite(limit) || limit <= 0) {
    return [];
  }

  const requiredMaps: Array<ReadonlyMap<number, number>> = [
    firstGeneration.points,
    ...restGeneration.map((s) => s.points),
  ];
  if (activeDemand !== undefined) {
    requiredMaps.push(activeDemand);
  }

  let smallest = firstGeneration.points;
  for (const map of requiredMaps) {
    if (map.size < smallest.size) {
      smallest = map;
    }
  }

  const strictAligned: number[] = [];
  for (const ts of smallest.keys()) {
    if (requiredMaps.every((map) => map.has(ts))) {
      strictAligned.push(ts);
    }
  }

  let aligned = strictAligned;
  if (aligned.length === 0) {
    const union = new Set<number>();
    for (const series of activeGeneration) {
      for (const ts of series.points.keys()) {
        union.add(ts);
      }
    }
    aligned = [...union];
  }

  aligned.sort((a, b) => a - b);
  return aligned.slice(-limit);
}

interface IntervalTotals {
  timestampMs: number;
  demandRaw: number | null;
  renewableRaw: number;
  conventionalRaw: number;
  totalGenRaw: number;
  renewableSharePct: number | null;
}

function summarizeInterval(
  timestampMs: number,
  activeDemand: ReadonlyMap<number, number> | undefined,
  activeGeneration: readonly ActiveGenerationSeries[],
): IntervalTotals {
  const demandRaw = activeDemand?.get(timestampMs) ?? null;
  let renewableRaw = 0;
  let conventionalRaw = 0;

  for (const { filter, points } of activeGeneration) {
    const value = points.get(timestampMs);
    if (value === undefined) {
      continue;
    }
    if (filter.category === "renewable") {
      renewableRaw += value;
    } else {
      conventionalRaw += value;
    }
  }

  const totalGenRaw = renewableRaw + conventionalRaw;

  return {
    timestampMs,
    demandRaw,
    renewableRaw,
    conventionalRaw,
    totalGenRaw,
    renewableSharePct: computeSharePct(renewableRaw, totalGenRaw),
  };
}

function buildLatestSnapshot(
  newest: IntervalTotals,
  activeGeneration: readonly ActiveGenerationSeries[],
): SmardLatestSnapshot {
  const breakdown: SmardSourceBreakdownItem[] = activeGeneration.map(({ filter, points }) => {
    const raw = points.get(newest.timestampMs);
    return {
      key: filter.key,
      label: filter.label,
      category: filter.category,
      mw: raw === undefined ? null : round1(raw),
      sharePct: raw === undefined ? null : computeSharePct(raw, newest.totalGenRaw),
    };
  });

  return {
    timestamp: new Date(newest.timestampMs).toISOString(),
    demandMw: newest.demandRaw === null ? null : round1(newest.demandRaw),
    totalGenerationMw: round1(newest.totalGenRaw),
    renewableGenerationMw: round1(newest.renewableRaw),
    conventionalGenerationMw: round1(newest.conventionalRaw),
    renewableSharePct: newest.renewableSharePct,
    breakdown,
  };
}

function buildPeriodBreakdown(
  windowTimestamps: readonly number[],
  activeGeneration: readonly ActiveGenerationSeries[],
  totalGenSum: number,
): SmardSourceBreakdownItem[] {
  return activeGeneration.map(({ filter, points }) => {
    let sourceSum = 0;
    let sourceCount = 0;
    for (const ts of windowTimestamps) {
      const value = points.get(ts);
      if (value !== undefined) {
        sourceSum += value;
        sourceCount += 1;
      }
    }
    if (sourceCount === 0) {
      return {
        key: filter.key,
        label: filter.label,
        category: filter.category,
        mw: null,
        sharePct: null,
      };
    }
    return {
      key: filter.key,
      label: filter.label,
      category: filter.category,
      mw: round1(sourceSum / sourceCount),
      sharePct: computeSharePct(sourceSum, totalGenSum),
    };
  });
}

function buildPeriodSummary(
  windowTimestamps: readonly [number, ...number[]],
  intervals: readonly [IntervalTotals, ...IntervalTotals[]],
  activeGeneration: readonly ActiveGenerationSeries[],
): SmardPeriodSummary {
  const oldest = intervals[0];
  const newest = intervals.at(-1) ?? oldest;

  let demandSum = 0;
  let demandCount = 0;
  let minDemand: number | null = null;
  let maxDemand: number | null = null;
  let totalGenSum = 0;
  let renewableSum = 0;
  let conventionalSum = 0;
  let minShare: number | null = null;
  let maxShare: number | null = null;

  for (const interval of intervals) {
    if (interval.demandRaw !== null) {
      demandSum += interval.demandRaw;
      demandCount += 1;
      minDemand = minDemand === null ? interval.demandRaw : Math.min(minDemand, interval.demandRaw);
      maxDemand = maxDemand === null ? interval.demandRaw : Math.max(maxDemand, interval.demandRaw);
    }
    totalGenSum += interval.totalGenRaw;
    renewableSum += interval.renewableRaw;
    conventionalSum += interval.conventionalRaw;
    if (interval.renewableSharePct !== null) {
      minShare =
        minShare === null
          ? interval.renewableSharePct
          : Math.min(minShare, interval.renewableSharePct);
      maxShare =
        maxShare === null
          ? interval.renewableSharePct
          : Math.max(maxShare, interval.renewableSharePct);
    }
  }

  const pointCount = intervals.length;
  return {
    startTimestamp: new Date(oldest.timestampMs).toISOString(),
    endTimestamp: new Date(newest.timestampMs).toISOString(),
    pointCount,
    avgDemandMw: demandCount > 0 ? round1(demandSum / demandCount) : null,
    minDemandMw: minDemand === null ? null : round1(minDemand),
    maxDemandMw: maxDemand === null ? null : round1(maxDemand),
    avgGenerationMw: round1(totalGenSum / pointCount),
    avgRenewableMw: round1(renewableSum / pointCount),
    avgConventionalMw: round1(conventionalSum / pointCount),
    renewableSharePct: computeSharePct(renewableSum, totalGenSum),
    minRenewableSharePct: minShare,
    maxRenewableSharePct: maxShare,
    breakdown: buildPeriodBreakdown(windowTimestamps, activeGeneration, totalGenSum),
  };
}

function buildTrend(intervals: readonly IntervalTotals[]): SmardTrendPoint[] {
  // Newest-first ordering keeps recent intervals intact if formatToolResult truncates the tail.
  return [...intervals].reverse().map((interval) => ({
    timestamp: new Date(interval.timestampMs).toISOString(),
    demandMw: interval.demandRaw === null ? null : round1(interval.demandRaw),
    generationMw: round1(interval.totalGenRaw),
    renewableMw: round1(interval.renewableRaw),
    renewableSharePct: interval.renewableSharePct,
  }));
}

export function computeSmardAnalytics(
  windowTimestamps: readonly [number, ...number[]],
  activeDemand: ReadonlyMap<number, number> | undefined,
  activeGeneration: readonly ActiveGenerationSeries[],
): {
  latestSnapshot: SmardLatestSnapshot;
  periodSummary: SmardPeriodSummary;
  trend: SmardTrendPoint[];
} {
  const [firstTs, ...restTs] = windowTimestamps;
  const firstInterval = summarizeInterval(firstTs, activeDemand, activeGeneration);
  const restIntervals = restTs.map((ts) => summarizeInterval(ts, activeDemand, activeGeneration));
  const intervals: readonly [IntervalTotals, ...IntervalTotals[]] = [
    firstInterval,
    ...restIntervals,
  ];
  const newest = restIntervals.at(-1) ?? firstInterval;

  return {
    latestSnapshot: buildLatestSnapshot(newest, activeGeneration),
    periodSummary: buildPeriodSummary(windowTimestamps, intervals, activeGeneration),
    trend: buildTrend(intervals),
  };
}
