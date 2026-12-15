import { z } from "zod";
import { ToolInputError } from "../../core/errors.js";
import { formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import { isoCalendarDateSchema } from "../geo-calendar/calendar-dates.js";
import { cityQuerySchema, resolveCityCoords } from "../geo-calendar/photon.js";

export const BRIGHTSKY_SOURCE = "api.brightsky.dev";
const BRIGHTSKY_BASE_URL = "https://api.brightsky.dev";
export const BRIGHTSKY_WEATHER_TTL_SECONDS = 600;
export const BRIGHTSKY_ALERTS_TTL_SECONDS = 180;

const latSchema = z.number().finite().min(-90).max(90);
const lonSchema = z.number().finite().min(-180).max(180);
const includeAlertsSchema = z.boolean().default(true);

const weatherInputShape = {
  lat: latSchema.optional().describe("Latitude in decimal degrees (-90..90)"),
  lon: lonSchema.optional().describe("Longitude in decimal degrees (-180..180)"),
  city: cityQuerySchema
    .optional()
    .describe(
      "German city or place name (resolved to coordinates via Photon when lat/lon omitted)",
    ),
  date: isoCalendarDateSchema
    .optional()
    .describe("Optional calendar date (YYYY-MM-DD) for hourly forecast/observations"),
  includeAlerts: includeAlertsSchema.describe(
    "Include active DWD weather alerts for the location (default true)",
  ),
};

const weatherValidatedInputSchema = z.object(weatherInputShape).superRefine((data, ctx) => {
  const hasLat = data.lat !== undefined;
  const hasLon = data.lon !== undefined;
  if (hasLat !== hasLon) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [hasLat ? "lon" : "lat"],
      message: "Both lat and lon must be provided together.",
    });
    return;
  }
  if (!hasLat && data.city === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["city"],
      message: "Provide either lat and lon together, or a German city name.",
    });
  }
});
const nullableFiniteNumber = z.number().finite().nullish();
const nullableString = z.string().nullish();

const brightSkySourceSchema = z.object({
  id: z.number().int().nullish(),
  station_name: nullableString,
  distance: nullableFiniteNumber,
  observation_type: nullableString,
});

const brightSkyCurrentRecordSchema = z.object({
  timestamp: z.string(),
  source_id: z.number().int().nullish(),
  temperature: nullableFiniteNumber,
  relative_humidity: nullableFiniteNumber,
  precipitation: nullableFiniteNumber,
  precipitation_10: nullableFiniteNumber,
  precipitation_30: nullableFiniteNumber,
  precipitation_60: nullableFiniteNumber,
  wind_speed: nullableFiniteNumber,
  wind_speed_10: nullableFiniteNumber,
  wind_speed_30: nullableFiniteNumber,
  wind_speed_60: nullableFiniteNumber,
  wind_direction: nullableFiniteNumber,
  wind_direction_10: nullableFiniteNumber,
  wind_direction_30: nullableFiniteNumber,
  wind_direction_60: nullableFiniteNumber,
  wind_gust_speed: nullableFiniteNumber,
  wind_gust_speed_10: nullableFiniteNumber,
  wind_gust_speed_30: nullableFiniteNumber,
  wind_gust_speed_60: nullableFiniteNumber,
  cloud_cover: nullableFiniteNumber,
  visibility: nullableFiniteNumber,
  pressure_msl: nullableFiniteNumber,
  condition: nullableString,
  icon: nullableString,
});

const brightSkyCurrentResponseSchema = z.object({
  weather: brightSkyCurrentRecordSchema.nullable(),
  sources: z.array(brightSkySourceSchema).optional(),
});

const brightSkyHourlyRecordSchema = z.object({
  timestamp: z.string(),
  source_id: z.number().int().nullish(),
  temperature: nullableFiniteNumber,
  precipitation: nullableFiniteNumber,
  wind_speed: nullableFiniteNumber,
  wind_gust_speed: nullableFiniteNumber,
  visibility: nullableFiniteNumber,
  condition: nullableString,
  icon: nullableString,
});

const brightSkyDatedResponseSchema = z.object({
  weather: z.array(brightSkyHourlyRecordSchema),
  sources: z.array(brightSkySourceSchema).optional(),
});

const brightSkyAlertSchema = z.object({
  id: z.union([z.string(), z.number()]).nullish(),
  alert_id: nullableString,
  onset: nullableString,
  expires: nullableString,
  effective: nullableString,
  severity: nullableString,
  urgency: nullableString,
  event: nullableString,
  event_de: nullableString,
  event_en: nullableString,
  headline: nullableString,
  headline_de: nullableString,
  headline_en: nullableString,
  description: nullableString,
  description_de: nullableString,
  description_en: nullableString,
  instruction: nullableString,
  instruction_de: nullableString,
  instruction_en: nullableString,
});

const brightSkyAlertsResponseSchema = z.object({
  alerts: z.array(brightSkyAlertSchema),
});

export interface NormalizedWeatherStation {
  name?: string;
  distanceMeters?: number;
  observationType?: string;
}

export interface NormalizedCurrentWeather {
  timestamp: string;
  temperatureC?: number;
  relativeHumidityPct?: number;
  precipitationMm?: number;
  windSpeedKmh?: number;
  windDirectionDeg?: number;
  windGustSpeedKmh?: number;
  cloudCoverPct?: number;
  visibilityM?: number;
  pressureMslHpa?: number;
  condition?: string;
  icon?: string;
}

export interface NormalizedHourlyWeather {
  timestamp: string;
  temperatureC?: number;
  precipitationMm?: number;
  windSpeedKmh?: number;
  visibilityM?: number;
  condition?: string;
  icon?: string;
}

export interface NormalizedDailyWeatherSummary {
  hourCount: number;
  minTempC?: number;
  maxTempC?: number;
  totalPrecipitationMm?: number;
  maxWindSpeedKmh?: number;
  maxWindGustSpeedKmh?: number;
  dominantCondition?: string;
  dominantIcon?: string;
}

export interface NormalizedWeatherAlert {
  id: string;
  event: string;
  severity: string;
  urgency?: string;
  headline: string;
  description?: string;
  instruction?: string;
  onsetIso?: string;
  expiresIso?: string;
}

const ALERT_SEVERITY_RANK: Readonly<Record<string, number>> = {
  extreme: 4,
  severe: 3,
  moderate: 2,
  minor: 1,
};

function firstNumber(...values: Array<number | null | undefined>): number | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

function firstText(...values: Array<string | null | undefined>): string | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeStation(
  sources: z.infer<typeof brightSkySourceSchema>[] | undefined,
  sourceId?: number | null,
): NormalizedWeatherStation | undefined {
  if (!sources || sources.length === 0) {
    return undefined;
  }
  const chosen =
    (sourceId !== undefined && sourceId !== null
      ? sources.find((s) => s.id === sourceId)
      : undefined) ?? sources[0];
  if (!chosen) {
    return undefined;
  }
  const name = firstText(chosen.station_name);
  const distanceMeters = firstNumber(chosen.distance);
  const observationType = firstText(chosen.observation_type);
  if (name === undefined && distanceMeters === undefined && observationType === undefined) {
    return undefined;
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(distanceMeters !== undefined ? { distanceMeters } : {}),
    ...(observationType !== undefined ? { observationType } : {}),
  };
}

function normalizeCurrentWeather(
  record: z.infer<typeof brightSkyCurrentRecordSchema>,
): NormalizedCurrentWeather {
  const temperatureC = firstNumber(record.temperature);
  const relativeHumidityPct = firstNumber(record.relative_humidity);
  const precipitationMm = firstNumber(
    record.precipitation_60,
    record.precipitation_30,
    record.precipitation_10,
    record.precipitation,
  );
  const windSpeedKmh = firstNumber(
    record.wind_speed_60,
    record.wind_speed_30,
    record.wind_speed_10,
    record.wind_speed,
  );
  const windDirectionDeg = firstNumber(
    record.wind_direction_60,
    record.wind_direction_30,
    record.wind_direction_10,
    record.wind_direction,
  );
  const windGustSpeedKmh = firstNumber(
    record.wind_gust_speed_60,
    record.wind_gust_speed_30,
    record.wind_gust_speed_10,
    record.wind_gust_speed,
  );
  const cloudCoverPct = firstNumber(record.cloud_cover);
  const visibilityM = firstNumber(record.visibility);
  const pressureMslHpa = firstNumber(record.pressure_msl);
  const condition = firstText(record.condition);
  const icon = firstText(record.icon);

  return {
    timestamp: record.timestamp,
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(relativeHumidityPct !== undefined ? { relativeHumidityPct } : {}),
    ...(precipitationMm !== undefined ? { precipitationMm } : {}),
    ...(windSpeedKmh !== undefined ? { windSpeedKmh } : {}),
    ...(windDirectionDeg !== undefined ? { windDirectionDeg } : {}),
    ...(windGustSpeedKmh !== undefined ? { windGustSpeedKmh } : {}),
    ...(cloudCoverPct !== undefined ? { cloudCoverPct } : {}),
    ...(visibilityM !== undefined ? { visibilityM } : {}),
    ...(pressureMslHpa !== undefined ? { pressureMslHpa } : {}),
    ...(condition !== undefined ? { condition } : {}),
    ...(icon !== undefined ? { icon } : {}),
  };
}

function pickDominantLabel(values: Array<string | undefined>): string | undefined {
  const counts = new Map<string, number>();
  let best: string | undefined;
  let bestCount = 0;
  for (const value of values) {
    if (value === undefined) {
      continue;
    }
    const next = (counts.get(value) ?? 0) + 1;
    counts.set(value, next);
    if (next > bestCount) {
      best = value;
      bestCount = next;
    }
  }
  return best;
}

function normalizeHourlyRecord(
  record: z.infer<typeof brightSkyHourlyRecordSchema>,
): NormalizedHourlyWeather {
  const temperatureC = firstNumber(record.temperature);
  const precipitationMm = firstNumber(record.precipitation);
  const windSpeedKmh = firstNumber(record.wind_speed);
  const visibilityM = firstNumber(record.visibility);
  const condition = firstText(record.condition);
  const icon = firstText(record.icon);
  return {
    timestamp: record.timestamp,
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(precipitationMm !== undefined ? { precipitationMm } : {}),
    ...(windSpeedKmh !== undefined ? { windSpeedKmh } : {}),
    ...(visibilityM !== undefined ? { visibilityM } : {}),
    ...(condition !== undefined ? { condition } : {}),
    ...(icon !== undefined ? { icon } : {}),
  };
}

function summarizeHourlyWeather(
  records: z.infer<typeof brightSkyHourlyRecordSchema>[],
): NormalizedDailyWeatherSummary | null {
  if (records.length === 0) {
    return null;
  }

  let minTempC: number | undefined;
  let maxTempC: number | undefined;
  let totalPrecip = 0;
  let hasPrecip = false;
  let maxWindSpeedKmh: number | undefined;
  let maxWindGustSpeedKmh: number | undefined;
  const conditions: Array<string | undefined> = [];
  const icons: Array<string | undefined> = [];

  for (const record of records) {
    if (record.temperature !== undefined && record.temperature !== null) {
      minTempC =
        minTempC === undefined ? record.temperature : Math.min(minTempC, record.temperature);
      maxTempC =
        maxTempC === undefined ? record.temperature : Math.max(maxTempC, record.temperature);
    }
    if (record.precipitation !== undefined && record.precipitation !== null) {
      totalPrecip += record.precipitation;
      hasPrecip = true;
    }
    if (record.wind_speed !== undefined && record.wind_speed !== null) {
      maxWindSpeedKmh =
        maxWindSpeedKmh === undefined
          ? record.wind_speed
          : Math.max(maxWindSpeedKmh, record.wind_speed);
    }
    if (record.wind_gust_speed !== undefined && record.wind_gust_speed !== null) {
      maxWindGustSpeedKmh =
        maxWindGustSpeedKmh === undefined
          ? record.wind_gust_speed
          : Math.max(maxWindGustSpeedKmh, record.wind_gust_speed);
    }
    conditions.push(firstText(record.condition));
    icons.push(firstText(record.icon));
  }

  const dominantCondition = pickDominantLabel(conditions);
  const dominantIcon = pickDominantLabel(icons);

  return {
    hourCount: records.length,
    ...(minTempC !== undefined ? { minTempC } : {}),
    ...(maxTempC !== undefined ? { maxTempC } : {}),
    ...(hasPrecip ? { totalPrecipitationMm: Math.round(totalPrecip * 100) / 100 } : {}),
    ...(maxWindSpeedKmh !== undefined ? { maxWindSpeedKmh } : {}),
    ...(maxWindGustSpeedKmh !== undefined ? { maxWindGustSpeedKmh } : {}),
    ...(dominantCondition !== undefined ? { dominantCondition } : {}),
    ...(dominantIcon !== undefined ? { dominantIcon } : {}),
  };
}

function normalizeAlerts(alerts: z.infer<typeof brightSkyAlertSchema>[]): NormalizedWeatherAlert[] {
  return alerts
    .map((alert): NormalizedWeatherAlert => {
      const id =
        firstText(alert.alert_id) ??
        (alert.id !== undefined && alert.id !== null ? String(alert.id) : "unknown");
      const severity = (firstText(alert.severity) ?? "unknown").toLowerCase();
      const urgency = firstText(alert.urgency)?.toLowerCase();
      const event = firstText(alert.event_de, alert.event_en, alert.event) ?? "Weather Alert";
      const headline = firstText(alert.headline_de, alert.headline_en, alert.headline) ?? event;
      const description = firstText(alert.description_de, alert.description_en, alert.description);
      const instruction = firstText(alert.instruction_de, alert.instruction_en, alert.instruction);
      const onsetIso = firstText(alert.onset, alert.effective);
      const expiresIso = firstText(alert.expires);

      return {
        id,
        event,
        severity,
        ...(urgency !== undefined ? { urgency } : {}),
        headline,
        ...(description !== undefined ? { description } : {}),
        ...(instruction !== undefined ? { instruction } : {}),
        ...(onsetIso !== undefined ? { onsetIso } : {}),
        ...(expiresIso !== undefined ? { expiresIso } : {}),
      };
    })
    .sort((a, b) => {
      const rankDiff =
        (ALERT_SEVERITY_RANK[b.severity] ?? 0) - (ALERT_SEVERITY_RANK[a.severity] ?? 0);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      const onsetA = a.onsetIso ?? "";
      const onsetB = b.onsetIso ?? "";
      if (onsetA !== onsetB) {
        if (onsetA === "") return 1;
        if (onsetB === "") return -1;
        return compareCodeUnits(onsetA, onsetB);
      }
      return compareCodeUnits(a.id, b.id);
    });
}

function buildBrightSkyUrl(path: string, params: Record<string, string>): string {
  const url = new URL(path, BRIGHTSKY_BASE_URL);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

interface ResolvedWeatherLocation {
  lat: number;
  lon: number;
  resolvedPlace?: {
    label: string;
    name: string;
    city?: string;
    state?: string;
  };
}

async function resolveWeatherLocation(
  input: { lat?: number | undefined; lon?: number | undefined; city?: string | undefined },
  ctx: ToolContext,
): Promise<ResolvedWeatherLocation> {
  if (input.lat !== undefined && input.lon !== undefined) {
    return { lat: input.lat, lon: input.lon };
  }
  const city = input.city!;
  const resolved = await resolveCityCoords(city, ctx);
  if (resolved === null) {
    throw new ToolInputError(
      `Could not resolve German city "${city}" to coordinates. Check the spelling or provide explicit lat and lon.`,
      [
        {
          path: "city",
          message: `No German location found for "${city}".`,
        },
      ],
    );
  }
  return {
    lat: resolved.lat,
    lon: resolved.lon,
    resolvedPlace: {
      label: resolved.label,
      name: resolved.name,
      ...(resolved.city !== undefined ? { city: resolved.city } : {}),
      ...(resolved.state !== undefined ? { state: resolved.state } : {}),
    },
  };
}

export const weatherTool = defineTool({
  name: "de_weather",
  pack: "weather",
  title: "German Weather & DWD Alerts",
  description:
    "Get current weather conditions or dated hourly forecasts/observations for Germany plus active DWD weather alerts via Bright Sky (resolving city names via Photon when coordinates are omitted).",
  source: BRIGHTSKY_SOURCE,
  inputSchema: weatherInputShape,
  validateInput: weatherValidatedInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const location = await resolveWeatherLocation(input, ctx);
    const { lat, lon } = location;

    const alertsPromise = input.includeAlerts
      ? ctx.http.fetchJson(
          buildBrightSkyUrl("/alerts", {
            lat: String(lat),
            lon: String(lon),
          }),
          {
            schema: brightSkyAlertsResponseSchema,
            ttlSeconds: BRIGHTSKY_ALERTS_TTL_SECONDS,
          },
        )
      : Promise.resolve(undefined);

    const weatherPromise: Promise<{
      retrievedAt: string;
      cached: boolean;
      data: Record<string, unknown>;
    }> =
      input.date !== undefined
        ? ctx.http
            .fetchJson(
              buildBrightSkyUrl("/weather", {
                lat: String(lat),
                lon: String(lon),
                date: input.date,
                tz: "Europe/Berlin",
              }),
              {
                schema: brightSkyDatedResponseSchema,
                ttlSeconds: BRIGHTSKY_WEATHER_TTL_SECONDS,
              },
            )
            .then((weatherRes) => {
              const station = normalizeStation(
                weatherRes.data.sources,
                weatherRes.data.weather[0]?.source_id,
              );
              return {
                retrievedAt: weatherRes.retrievedAt,
                cached: weatherRes.cached,
                data: {
                  mode: "dated",
                  date: input.date,
                  location,
                  ...(station !== undefined ? { station } : {}),
                  summary: summarizeHourlyWeather(weatherRes.data.weather),
                  hourly: weatherRes.data.weather.map(normalizeHourlyRecord),
                },
              };
            })
        : ctx.http
            .fetchJson(
              buildBrightSkyUrl("/current_weather", {
                lat: String(lat),
                lon: String(lon),
                tz: "Europe/Berlin",
              }),
              {
                schema: brightSkyCurrentResponseSchema,
                ttlSeconds: BRIGHTSKY_WEATHER_TTL_SECONDS,
              },
            )
            .then((weatherRes) => {
              const station = normalizeStation(
                weatherRes.data.sources,
                weatherRes.data.weather?.source_id,
              );
              const current =
                weatherRes.data.weather !== null
                  ? normalizeCurrentWeather(weatherRes.data.weather)
                  : null;
              return {
                retrievedAt: weatherRes.retrievedAt,
                cached: weatherRes.cached,
                data: {
                  mode: "current",
                  location,
                  ...(station !== undefined ? { station } : {}),
                  current,
                },
              };
            });

    const [weatherResult, alertsRes] = await Promise.all([weatherPromise, alertsPromise]);
    const retrievedAt =
      alertsRes !== undefined && alertsRes.retrievedAt > weatherResult.retrievedAt
        ? alertsRes.retrievedAt
        : weatherResult.retrievedAt;
    const cached =
      alertsRes !== undefined ? weatherResult.cached && alertsRes.cached : weatherResult.cached;

    return formatToolResult({
      source: BRIGHTSKY_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        ...weatherResult.data,
        ...(alertsRes !== undefined ? { alerts: normalizeAlerts(alertsRes.data.alerts) } : {}),
      },
    });
  },
});
