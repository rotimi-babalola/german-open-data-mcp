import { z } from "zod";
import { formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
} from "../../core/registry.js";
import {
  compareCodeUnits,
  firstText,
  matchesCaseInsensitive,
  nullableFiniteNumber,
  nullableString,
  omitUndefined,
  trimNonEmpty,
} from "./shared.js";

export const PEGELONLINE_SOURCE = "pegelonline.wsv.de";
const PEGELONLINE_STATIONS_URL =
  "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?includeTimeseries=true&includeCurrentMeasurement=true";
export const PEGELONLINE_TTL_SECONDS = 600;
/** WISKI/PEGELONLINE missing-value ("Fehlwert") sentinel emitted when a sensor reading is absent. */
const PEGELONLINE_MISSING_VALUE_SENTINEL = -777;

export type RiverWaterState = "high" | "low" | "normal" | "unknown";
export type RiverShippingState = "high" | "low" | "normal";
export type RiverWaterTrend = "rising" | "steady" | "falling" | "unknown";

export interface NormalizedRiverStation {
  uuid: string;
  number?: string;
  station: string;
  river: string;
  km?: number;
  agency?: string;
  coordinates?: {
    lat: number;
    lon: number;
  };
  level: number;
  unit: string;
  state: RiverWaterState;
  shippingState?: RiverShippingState;
  trend: RiverWaterTrend;
  measuredAt: string | null;
}

const riverLevelsInputShape = {
  river: z
    .string()
    .trim()
    .min(1, "river must not be empty.")
    .optional()
    .describe(
      "Optional case-insensitive river or waterway name filter (e.g. 'RHEIN', 'Elbe', 'Donau')",
    ),
  station: z
    .string()
    .trim()
    .min(1, "station must not be empty.")
    .optional()
    .describe(
      "Optional case-insensitive gauging station name or number filter (e.g. 'Köln', 'Dresden')",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(15)
    .describe("Maximum number of river stations to return (1–100, default 15)"),
};

type RiverLevelsInput = InferToolInput<typeof riverLevelsInputShape>;

const currentMeasurementSchema = z.object({
  timestamp: nullableString,
  value: nullableFiniteNumber,
  trend: nullableFiniteNumber,
  stateMnwMhw: nullableString,
  stateNswHsw: nullableString,
});

const timeseriesSchema = z.object({
  shortname: nullableString,
  longname: nullableString,
  unit: nullableString,
  currentMeasurement: currentMeasurementSchema.nullish(),
});

const waterSchema = z.object({
  shortname: nullableString,
  longname: nullableString,
});

const pegelStationSchema = z.object({
  uuid: z.string().min(1),
  number: nullableString,
  shortname: nullableString,
  longname: nullableString,
  km: nullableFiniteNumber,
  agency: nullableString,
  longitude: nullableFiniteNumber,
  latitude: nullableFiniteNumber,
  water: waterSchema.nullish(),
  timeseries: z.array(timeseriesSchema).nullish(),
});

const pegelStationsResponseSchema = z.array(pegelStationSchema);

type PegelTimeseries = z.infer<typeof timeseriesSchema>;
type PegelCurrentMeasurement = z.infer<typeof currentMeasurementSchema>;
type PegelStation = z.infer<typeof pegelStationSchema>;

interface WaterSeriesWithMeasurement extends PegelTimeseries {
  currentMeasurement: PegelCurrentMeasurement & { value: number };
}

const STATE_PRIORITY: Readonly<Record<RiverWaterState, number>> = {
  high: 0,
  low: 1,
  normal: 2,
  unknown: 3,
};

const TREND_BY_CODE: ReadonlyMap<number, RiverWaterTrend> = new Map([
  [1, "rising"],
  [0, "steady"],
  [-1, "falling"],
]);

function normalizeShippingState(raw: string | null | undefined): RiverShippingState | undefined {
  const clean = trimNonEmpty(raw)?.toLowerCase();
  if (clean === "high" || clean === "low" || clean === "normal") {
    return clean;
  }
  return undefined;
}

function normalizeWaterState(raw: string | null | undefined): RiverWaterState {
  return normalizeShippingState(raw) ?? "unknown";
}

function normalizeTrend(raw: number | null | undefined): RiverWaterTrend {
  return raw !== undefined && raw !== null ? (TREND_BY_CODE.get(raw) ?? "unknown") : "unknown";
}

function hasValidWaterMeasurement(series: PegelTimeseries): series is WaterSeriesWithMeasurement {
  if (trimNonEmpty(series.shortname)?.toUpperCase() !== "W") {
    return false;
  }
  const value = series.currentMeasurement?.value;
  return value !== undefined && value !== null && value !== PEGELONLINE_MISSING_VALUE_SENTINEL;
}

function normalizeStation(raw: PegelStation): NormalizedRiverStation | undefined {
  const waterSeries = raw.timeseries?.find(hasValidWaterMeasurement);
  if (!waterSeries) {
    return undefined;
  }
  const measurement = waterSeries.currentMeasurement;

  const station = firstText(raw.longname, raw.shortname, raw.uuid) ?? raw.uuid;
  const river = firstText(raw.water?.longname, raw.water?.shortname) ?? "UNKNOWN";
  const coordinates =
    raw.latitude !== undefined &&
    raw.latitude !== null &&
    raw.longitude !== undefined &&
    raw.longitude !== null
      ? { lat: raw.latitude, lon: raw.longitude }
      : undefined;

  return omitUndefined<NormalizedRiverStation>({
    uuid: raw.uuid,
    number: trimNonEmpty(raw.number),
    station,
    river,
    km: raw.km ?? undefined,
    agency: trimNonEmpty(raw.agency),
    coordinates,
    level: measurement.value,
    unit: trimNonEmpty(waterSeries.unit) ?? "cm",
    state: normalizeWaterState(measurement.stateMnwMhw),
    shippingState: normalizeShippingState(measurement.stateNswHsw),
    trend: normalizeTrend(measurement.trend),
    measuredAt: trimNonEmpty(measurement.timestamp) ?? null,
  });
}

function compareStations(a: NormalizedRiverStation, b: NormalizedRiverStation): number {
  const stateDiff = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state];
  if (stateDiff !== 0) {
    return stateDiff;
  }
  const riverDiff = compareCodeUnits(a.river.toLowerCase(), b.river.toLowerCase());
  if (riverDiff !== 0) {
    return riverDiff;
  }
  if (a.km !== undefined && b.km !== undefined && a.km !== b.km) {
    return a.km - b.km;
  }
  if (a.km !== undefined && b.km === undefined) {
    return -1;
  }
  if (a.km === undefined && b.km !== undefined) {
    return 1;
  }
  const stationDiff = compareCodeUnits(a.station.toLowerCase(), b.station.toLowerCase());
  if (stationDiff !== 0) {
    return stationDiff;
  }
  return compareCodeUnits(a.uuid, b.uuid);
}

function matchesFilters(raw: PegelStation, input: RiverLevelsInput): boolean {
  if (!matchesCaseInsensitive(input.river, raw.water?.longname, raw.water?.shortname)) {
    return false;
  }
  if (!matchesCaseInsensitive(input.station, raw.longname, raw.shortname, raw.number)) {
    return false;
  }
  return true;
}

export const riverLevelsTool = defineTool({
  name: "de_river_levels",
  pack: "weather",
  title: "German River & Waterway Flood Gauges (PEGELONLINE)",
  description:
    "Query live German federal waterway water levels (W, cm), flood/low-water states, and trends from WSV PEGELONLINE by optional river or station name.",
  source: PEGELONLINE_SOURCE,
  inputSchema: riverLevelsInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input: RiverLevelsInput, ctx) {
    const response = await ctx.http.fetchJson(PEGELONLINE_STATIONS_URL, {
      schema: pegelStationsResponseSchema,
      ttlSeconds: PEGELONLINE_TTL_SECONDS,
    });

    const normalized: NormalizedRiverStation[] = [];
    for (const raw of response.data) {
      if (!matchesFilters(raw, input)) {
        continue;
      }
      const station = normalizeStation(raw);
      if (station !== undefined) {
        normalized.push(station);
      }
    }

    normalized.sort(compareStations);
    const limited = normalized.slice(0, input.limit);

    return formatToolResult({
      source: PEGELONLINE_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        filters: omitUndefined({
          river: input.river,
          station: input.station,
        }),
        count: limited.length,
        totalMatched: normalized.length,
        stations: limited,
      },
    });
  },
});
