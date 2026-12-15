import { z } from "zod";
import {
  compareCodeUnits,
  compareIsoTimestamps,
  firstNumber,
  firstText,
  nullableFiniteNumber,
  nullableString,
  omitUndefined,
} from "./shared.js";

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

export const brightSkyCurrentResponseSchema = z.object({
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

export const brightSkyDatedResponseSchema = z.object({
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

export const brightSkyAlertsResponseSchema = z.object({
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

export function normalizeStation(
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
  const station = omitUndefined<NormalizedWeatherStation>({
    name: firstText(chosen.station_name),
    distanceMeters: firstNumber(chosen.distance),
    observationType: firstText(chosen.observation_type),
  });
  return Object.keys(station).length > 0 ? station : undefined;
}

export function normalizeCurrentWeather(
  record: z.infer<typeof brightSkyCurrentRecordSchema>,
): NormalizedCurrentWeather {
  return omitUndefined<NormalizedCurrentWeather>({
    timestamp: record.timestamp,
    temperatureC: firstNumber(record.temperature),
    relativeHumidityPct: firstNumber(record.relative_humidity),
    precipitationMm: firstNumber(
      record.precipitation_60,
      record.precipitation_30,
      record.precipitation_10,
      record.precipitation,
    ),
    windSpeedKmh: firstNumber(
      record.wind_speed_60,
      record.wind_speed_30,
      record.wind_speed_10,
      record.wind_speed,
    ),
    windDirectionDeg: firstNumber(
      record.wind_direction_60,
      record.wind_direction_30,
      record.wind_direction_10,
      record.wind_direction,
    ),
    windGustSpeedKmh: firstNumber(
      record.wind_gust_speed_60,
      record.wind_gust_speed_30,
      record.wind_gust_speed_10,
      record.wind_gust_speed,
    ),
    cloudCoverPct: firstNumber(record.cloud_cover),
    visibilityM: firstNumber(record.visibility),
    pressureMslHpa: firstNumber(record.pressure_msl),
    condition: firstText(record.condition),
    icon: firstText(record.icon),
  });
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

export function normalizeHourlyRecord(
  record: z.infer<typeof brightSkyHourlyRecordSchema>,
): NormalizedHourlyWeather {
  return omitUndefined<NormalizedHourlyWeather>({
    timestamp: record.timestamp,
    temperatureC: firstNumber(record.temperature),
    precipitationMm: firstNumber(record.precipitation),
    windSpeedKmh: firstNumber(record.wind_speed),
    visibilityM: firstNumber(record.visibility),
    condition: firstText(record.condition),
    icon: firstText(record.icon),
  });
}

export function summarizeHourlyWeather(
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

  return omitUndefined<NormalizedDailyWeatherSummary>({
    hourCount: records.length,
    minTempC,
    maxTempC,
    totalPrecipitationMm: hasPrecip ? Math.round(totalPrecip * 100) / 100 : undefined,
    maxWindSpeedKmh,
    maxWindGustSpeedKmh,
    dominantCondition: pickDominantLabel(conditions),
    dominantIcon: pickDominantLabel(icons),
  });
}

export function normalizeAlerts(
  alerts: z.infer<typeof brightSkyAlertSchema>[],
): NormalizedWeatherAlert[] {
  return alerts
    .map((alert): NormalizedWeatherAlert => {
      const event = firstText(alert.event_de, alert.event_en, alert.event) ?? "Weather Alert";
      return omitUndefined<NormalizedWeatherAlert>({
        id:
          firstText(alert.alert_id) ??
          (alert.id !== undefined && alert.id !== null ? String(alert.id) : "unknown"),
        event,
        severity: (firstText(alert.severity) ?? "unknown").toLowerCase(),
        urgency: firstText(alert.urgency)?.toLowerCase(),
        headline: firstText(alert.headline_de, alert.headline_en, alert.headline) ?? event,
        description: firstText(alert.description_de, alert.description_en, alert.description),
        instruction: firstText(alert.instruction_de, alert.instruction_en, alert.instruction),
        onsetIso: firstText(alert.onset, alert.effective),
        expiresIso: firstText(alert.expires),
      });
    })
    .sort((a, b) => {
      const rankDiff =
        (ALERT_SEVERITY_RANK[b.severity] ?? 0) - (ALERT_SEVERITY_RANK[a.severity] ?? 0);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      const onsetDiff = compareIsoTimestamps(a.onsetIso, b.onsetIso, "asc");
      if (onsetDiff !== 0) {
        return onsetDiff;
      }
      return compareCodeUnits(a.id, b.id);
    });
}
