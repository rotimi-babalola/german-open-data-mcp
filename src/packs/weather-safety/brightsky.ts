import { z } from "zod";
import { classifyToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import {
  germanLocationInputShape,
  isoCalendarDateSchema,
  parseGermanLocationInput,
  resolveGermanLocation,
  type ResolvedPlaceSummary,
} from "../geo-calendar/index.js";
import {
  brightSkyAlertsResponseSchema,
  brightSkyCurrentResponseSchema,
  brightSkyDatedResponseSchema,
  normalizeAlerts,
  normalizeCurrentWeather,
  normalizeHourlyRecord,
  normalizeStation,
  summarizeHourlyWeather,
  type NormalizedCurrentWeather,
  type NormalizedDailyWeatherSummary,
  type NormalizedHourlyWeather,
  type NormalizedWeatherAlert,
  type NormalizedWeatherStation,
} from "./brightsky-normalize.js";
import { latestIsoTimestamp, omitUndefined } from "./shared.js";

export type {
  NormalizedCurrentWeather,
  NormalizedDailyWeatherSummary,
  NormalizedHourlyWeather,
  NormalizedWeatherAlert,
  NormalizedWeatherStation,
} from "./brightsky-normalize.js";

export const BRIGHTSKY_SOURCE = "api.brightsky.dev";
const BRIGHTSKY_BASE_URL = "https://api.brightsky.dev";
export const BRIGHTSKY_WEATHER_TTL_SECONDS = 600;
export const BRIGHTSKY_ALERTS_TTL_SECONDS = 180;

const includeAlertsSchema = z.boolean().default(true);

const weatherInputShape = {
  ...germanLocationInputShape,
  date: isoCalendarDateSchema
    .optional()
    .describe("Optional calendar date (YYYY-MM-DD) for hourly forecast/observations"),
  includeAlerts: includeAlertsSchema.describe(
    "Include active DWD weather alerts for the location (default true)",
  ),
};

const weatherValidatedInputSchema = z.object(weatherInputShape).transform((data, ctx) => {
  const location = parseGermanLocationInput(data, ctx);
  if (location === null) {
    return z.NEVER;
  }
  return {
    location,
    date: data.date,
    includeAlerts: data.includeAlerts,
  };
});

export interface WeatherAlertsError {
  code: string;
  message: string;
}

interface ResolvedWeatherLocation {
  lat: number;
  lon: number;
  resolvedPlace?: ResolvedPlaceSummary;
}

type WeatherFetchPayload =
  | {
      mode: "current";
      location: ResolvedWeatherLocation;
      station?: NormalizedWeatherStation;
      current: NormalizedCurrentWeather | null;
    }
  | {
      mode: "dated";
      date: string;
      location: ResolvedWeatherLocation;
      station?: NormalizedWeatherStation;
      summary: NormalizedDailyWeatherSummary | null;
      hourly: NormalizedHourlyWeather[];
    };

interface WeatherFetchResult {
  retrievedAt: string;
  cached: boolean;
  data: WeatherFetchPayload;
}

type AlertsFetchOutcome =
  | { kind: "skipped" }
  | { kind: "ok"; alerts: NormalizedWeatherAlert[]; retrievedAt: string; cached: boolean }
  | { kind: "error"; alertsError: WeatherAlertsError };

function buildBrightSkyUrl(path: string, params: Record<string, string>): string {
  const url = new URL(path, BRIGHTSKY_BASE_URL);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

async function fetchDatedWeather(
  location: ResolvedWeatherLocation,
  date: string,
  ctx: ToolContext,
): Promise<WeatherFetchResult> {
  const res = await ctx.http.fetchJson(
    buildBrightSkyUrl("/weather", {
      lat: String(location.lat),
      lon: String(location.lon),
      date,
      tz: "Europe/Berlin",
    }),
    { schema: brightSkyDatedResponseSchema, ttlSeconds: BRIGHTSKY_WEATHER_TTL_SECONDS },
  );
  const station = normalizeStation(res.data.sources, res.data.weather[0]?.source_id);
  return {
    retrievedAt: res.retrievedAt,
    cached: res.cached,
    data: omitUndefined({
      mode: "dated" as const,
      date,
      location,
      station,
      summary: summarizeHourlyWeather(res.data.weather),
      hourly: res.data.weather.map(normalizeHourlyRecord),
    }),
  };
}

async function fetchCurrentWeather(
  location: ResolvedWeatherLocation,
  ctx: ToolContext,
): Promise<WeatherFetchResult> {
  const res = await ctx.http.fetchJson(
    buildBrightSkyUrl("/current_weather", {
      lat: String(location.lat),
      lon: String(location.lon),
      tz: "Europe/Berlin",
    }),
    { schema: brightSkyCurrentResponseSchema, ttlSeconds: BRIGHTSKY_WEATHER_TTL_SECONDS },
  );
  const station = normalizeStation(res.data.sources, res.data.weather?.source_id);
  const current = res.data.weather !== null ? normalizeCurrentWeather(res.data.weather) : null;
  return {
    retrievedAt: res.retrievedAt,
    cached: res.cached,
    data: omitUndefined({
      mode: "current" as const,
      location,
      station,
      current,
    }),
  };
}

async function fetchWeatherAlerts(
  location: ResolvedWeatherLocation,
  includeAlerts: boolean,
  ctx: ToolContext,
): Promise<AlertsFetchOutcome> {
  if (!includeAlerts) {
    return { kind: "skipped" };
  }
  try {
    const res = await ctx.http.fetchJson(
      buildBrightSkyUrl("/alerts", {
        lat: String(location.lat),
        lon: String(location.lon),
        tz: "Europe/Berlin",
      }),
      { schema: brightSkyAlertsResponseSchema, ttlSeconds: BRIGHTSKY_ALERTS_TTL_SECONDS },
    );
    return {
      kind: "ok",
      alerts: normalizeAlerts(res.data.alerts),
      retrievedAt: res.retrievedAt,
      cached: res.cached,
    };
  } catch (error: unknown) {
    const classified = classifyToolError(error);
    return {
      kind: "error",
      alertsError: { code: classified.code, message: classified.message },
    };
  }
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
    const resolvedLocation = await resolveGermanLocation(input.location, ctx);
    const location: ResolvedWeatherLocation = {
      lat: resolvedLocation.lat,
      lon: resolvedLocation.lon,
      ...(resolvedLocation.resolvedPlace !== undefined
        ? { resolvedPlace: resolvedLocation.resolvedPlace }
        : {}),
    };

    const weatherPromise =
      input.date !== undefined
        ? fetchDatedWeather(location, input.date, ctx)
        : fetchCurrentWeather(location, ctx);
    const alertsPromise = fetchWeatherAlerts(location, input.includeAlerts, ctx);

    const [weatherResult, alertsOutcome] = await Promise.all([weatherPromise, alertsPromise]);

    const retrievedAt = latestIsoTimestamp(
      resolvedLocation.retrievedAt,
      weatherResult.retrievedAt,
      alertsOutcome.kind === "ok" ? alertsOutcome.retrievedAt : undefined,
    );
    const cached =
      resolvedLocation.cached &&
      weatherResult.cached &&
      (alertsOutcome.kind === "skipped" || (alertsOutcome.kind === "ok" && alertsOutcome.cached));

    return formatToolResult({
      source: BRIGHTSKY_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        ...weatherResult.data,
        ...(alertsOutcome.kind === "ok" ? { alerts: alertsOutcome.alerts } : {}),
        ...(alertsOutcome.kind === "error" ? { alertsError: alertsOutcome.alertsError } : {}),
      },
    });
  },
});
