import { z } from "zod";
import { formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
  type ToolContext,
} from "../../core/registry.js";
import { BundeslandCode, getBerlinDateHour } from "../geo-calendar/index.js";
import {
  compareCodeUnits,
  latestIsoTimestamp,
  matchesCaseInsensitive,
  omitUndefined,
} from "./shared.js";
import {
  AIR_QUALITY_POLLUTANTS,
  parseActiveStations,
  parseComponents,
  parseLatestMatchingReading,
  parseNetworks,
  ubaAirQualityResponseSchema,
  ubaComponentsResponseSchema,
  ubaTabularResponseSchema,
  type NormalizedAirQualityStation,
  type ParsedNetwork,
  type ParsedStation,
} from "./uba-normalize.js";

export {
  AIR_QUALITY_POLLUTANTS,
  type AirQualityPollutantFilter,
  type AirQualityRating,
  type NormalizedAirQualityStation,
  type NormalizedPollutant,
  type NormalizedPollutantReading,
} from "./uba-normalize.js";

export const UBA_SOURCE = "luftdaten.umweltbundesamt.de";
const UBA_API_BASE_URL = "https://luftdaten.umweltbundesamt.de/api/air-data/v4";
export const UBA_AIR_QUALITY_TTL_SECONDS = 900;
export const UBA_METADATA_TTL_SECONDS = 3600;
export const UBA_ATTRIBUTION = "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes";
const UBA_TIMEZONE = "Europe/Berlin";
const UBA_LOOKBACK_HOURS = 6;
const MS_PER_HOUR = 3_600_000;

const airQualityInputShape = {
  city: z
    .string()
    .trim()
    .min(1, "city must not be empty.")
    .optional()
    .describe(
      "Optional case-insensitive German city or station name filter (e.g. 'Berlin', 'München')",
    ),
  state: BundeslandCode.optional().describe(
    "Optional 2-letter German federal state code (e.g. 'BE', 'BY', 'BW')",
  ),
  pollutant: z
    .enum(AIR_QUALITY_POLLUTANTS)
    .default("all")
    .describe("Pollutant filter ('PM2.5', 'PM10', 'NO2', 'O3', or 'all', default 'all')"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum number of monitoring stations to return (1–50, default 10)"),
};

type AirQualityInput = InferToolInput<typeof airQualityInputShape>;

function computeLookbackWindow(now: Date): {
  dateFrom: string;
  dateTo: string;
  timeFrom: number;
  timeTo: number;
  todayDate: string;
} {
  const end = getBerlinDateHour(now);
  const start = getBerlinDateHour(new Date(now.getTime() - UBA_LOOKBACK_HOURS * MS_PER_HOUR));
  return {
    dateFrom: start.date,
    dateTo: end.date,
    timeFrom: start.hour + 1,
    timeTo: end.hour + 1,
    todayDate: end.date,
  };
}

function compareAirStations(
  a: NormalizedAirQualityStation,
  b: NormalizedAirQualityStation,
): number {
  const rankA = a.airQualityIndex ?? -1;
  const rankB = b.airQualityIndex ?? -1;
  if (rankA !== rankB) {
    return rankB - rankA;
  }
  const cityDiff = compareCodeUnits(a.city.toLowerCase(), b.city.toLowerCase());
  if (cityDiff !== 0) {
    return cityDiff;
  }
  const nameDiff = compareCodeUnits(a.stationName.toLowerCase(), b.stationName.toLowerCase());
  if (nameDiff !== 0) {
    return nameDiff;
  }
  return compareCodeUnits(a.stationCode, b.stationCode);
}

function matchesStationFilters(station: ParsedStation, input: AirQualityInput): boolean {
  if (input.state !== undefined && station.state !== input.state) {
    return false;
  }
  return matchesCaseInsensitive(input.city, station.city, station.stationName);
}

async function fetchNetworksBestEffort(ctx: ToolContext): Promise<{
  networks: ReadonlyMap<string, ParsedNetwork>;
  cached: boolean;
  retrievedAt?: string;
}> {
  try {
    const res = await ctx.http.fetchJson(`${UBA_API_BASE_URL}/networks/json?lang=en`, {
      schema: ubaTabularResponseSchema,
      ttlSeconds: UBA_METADATA_TTL_SECONDS,
    });
    return {
      networks: parseNetworks(res.data),
      cached: res.cached,
      retrievedAt: res.retrievedAt,
    };
  } catch (error: unknown) {
    ctx.logger.warn("UBA networks lookup failed; continuing with inline station network metadata", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      networks: new Map(),
      cached: false,
    };
  }
}

export const airQualityTool = defineTool({
  name: "de_air_quality",
  pack: "weather",
  title: "German Ambient Air Quality & Pollutants (UBA)",
  description:
    "Query live German air quality index (LQI) ratings and latest hourly pollutant concentrations (PM2.5, PM10, NO2, O3 in µg/m³; timestamps in Europe/Berlin local time) from Umweltbundesamt Air Data v4.",
  source: UBA_SOURCE,
  inputSchema: airQualityInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input: AirQualityInput, ctx) {
    const window = computeLookbackWindow(new Date());
    const airQualityUrl = new URL(`${UBA_API_BASE_URL}/airquality/json`);
    airQualityUrl.searchParams.set("date_from", window.dateFrom);
    airQualityUrl.searchParams.set("date_to", window.dateTo);
    airQualityUrl.searchParams.set("time_from", String(window.timeFrom));
    airQualityUrl.searchParams.set("time_to", String(window.timeTo));
    airQualityUrl.searchParams.set("lang", "en");

    const [stationsRes, componentsRes, networksOutcome, airQualityRes] = await Promise.all([
      ctx.http.fetchJson(`${UBA_API_BASE_URL}/stations/json?lang=en`, {
        schema: ubaTabularResponseSchema,
        ttlSeconds: UBA_METADATA_TTL_SECONDS,
      }),
      ctx.http.fetchJson(`${UBA_API_BASE_URL}/components/json?lang=en`, {
        schema: ubaComponentsResponseSchema,
        ttlSeconds: UBA_METADATA_TTL_SECONDS,
      }),
      fetchNetworksBestEffort(ctx),
      ctx.http.fetchJson(airQualityUrl.toString(), {
        schema: ubaAirQualityResponseSchema,
        ttlSeconds: UBA_AIR_QUALITY_TTL_SECONDS,
      }),
    ]);

    const components = parseComponents(componentsRes.data);
    const stations = parseActiveStations(
      stationsRes.data,
      networksOutcome.networks,
      window.todayDate,
    );

    const matched: NormalizedAirQualityStation[] = [];
    const rawData = airQualityRes.data.data;
    if (!Array.isArray(rawData)) {
      for (const [stationId, entries] of Object.entries(rawData)) {
        const station = stations.get(stationId);
        if (station === undefined || !matchesStationFilters(station, input)) {
          continue;
        }
        const latest = parseLatestMatchingReading(entries, components, input.pollutant);
        if (latest === undefined) {
          continue;
        }
        matched.push({
          ...station,
          measuredAt: latest.measuredAt,
          airQualityIndex: latest.airQualityIndex,
          rating: latest.rating,
          pollutants: latest.pollutants,
        });
      }
    }

    matched.sort(compareAirStations);
    const limited = matched.slice(0, input.limit);

    const retrievedAt = latestIsoTimestamp(
      stationsRes.retrievedAt,
      componentsRes.retrievedAt,
      networksOutcome.retrievedAt,
      airQualityRes.retrievedAt,
    );
    const cached =
      stationsRes.cached && componentsRes.cached && networksOutcome.cached && airQualityRes.cached;

    return formatToolResult({
      source: UBA_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        filters: omitUndefined({
          city: input.city,
          state: input.state,
          pollutant: input.pollutant,
        }),
        attribution: UBA_ATTRIBUTION,
        timezone: UBA_TIMEZONE,
        count: limited.length,
        totalMatched: matched.length,
        stations: limited,
      },
    });
  },
});
