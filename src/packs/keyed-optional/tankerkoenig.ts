import { z } from "zod";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../core/config.js";
import { ToolInputError, UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import { latestIsoTimestamp } from "../../core/text.js";
import { cityQuerySchema, resolveCityCoords } from "../geo-calendar/index.js";
import {
  FUEL_TYPES,
  TANKERKOENIG_LIST_URL,
  compareTankerkoenigStations,
  createTankerkoenigResponseSchema,
  normalizeTankerkoenigStation,
  roundCoord2,
  type FuelType,
} from "./tankerkoenig-normalize.js";

export {
  FUEL_TYPES,
  TANKERKOENIG_LIST_URL,
  type FuelType,
  type NormalizedFuelPricesMap,
  type NormalizedFuelStation,
} from "./tankerkoenig-normalize.js";

export const TANKERKOENIG_SOURCE = "tankerkoenig.de";
export const TANKERKOENIG_DOCS_URL = "https://creativecommons.tankerkoenig.de/";
export const TANKERKOENIG_TTL_SECONDS = 300;

const latSchema = z.number().finite().min(-90).max(90);
const lonSchema = z.number().finite().min(-180).max(180);
const radiusKmSchema = z.number().finite().min(1).max(25).default(5);
const fuelTypeSchema = z.enum(FUEL_TYPES).default("e10");
const openOnlySchema = z.boolean().default(true);
const limitSchema = z.number().int().min(1).max(25).default(10);

const fuelPricesInputShape = {
  lat: latSchema.optional().describe("Latitude in decimal degrees (-90..90)"),
  lon: lonSchema.optional().describe("Longitude in decimal degrees (-180..180)"),
  city: cityQuerySchema
    .optional()
    .describe(
      "German city or place name (resolved to coordinates via Photon when lat/lon omitted)",
    ),
  radiusKm: radiusKmSchema.describe("Search radius in kilometers (1–25, default 5)"),
  fuelType: fuelTypeSchema.describe(
    "Fuel type to query: 'e10' (default), 'e5', 'diesel', or 'all'",
  ),
  openOnly: openOnlySchema.describe("Return only currently open gas stations (default true)"),
  limit: limitSchema.describe("Maximum number of stations to return (1–25, default 10)"),
};

type FuelLocationInput =
  { kind: "coords"; lat: number; lon: number } | { kind: "city"; city: string };

interface ValidatedFuelPricesInput {
  location: FuelLocationInput;
  radiusKm: number;
  fuelType: FuelType;
  openOnly: boolean;
  limit: number;
}

const fuelPricesValidatedInputSchema = z
  .object(fuelPricesInputShape)
  .transform((data, ctx): ValidatedFuelPricesInput => {
    const hasLat = data.lat !== undefined;
    const hasLon = data.lon !== undefined;
    if (hasLat !== hasLon) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasLat ? "lon" : "lat"],
        message: "Both lat and lon must be provided together.",
      });
      return z.NEVER;
    }
    if (data.lat !== undefined && data.lon !== undefined) {
      return {
        location: { kind: "coords", lat: data.lat, lon: data.lon },
        radiusKm: data.radiusKm,
        fuelType: data.fuelType,
        openOnly: data.openOnly,
        limit: data.limit,
      };
    }
    if (data.city !== undefined) {
      return {
        location: { kind: "city", city: data.city },
        radiusKm: data.radiusKm,
        fuelType: data.fuelType,
        openOnly: data.openOnly,
        limit: data.limit,
      };
    }
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["city"],
      message: "Provide either lat and lon together, or a German city name.",
    });
    return z.NEVER;
  });

interface ResolvedPlaceSummary {
  label: string;
  name: string;
  city?: string;
  state?: string;
}

interface ResolvedFuelLocation {
  lat: number;
  lon: number;
  cached: boolean;
  retrievedAt?: string;
  resolvedPlace?: ResolvedPlaceSummary;
}

function buildTankerkoenigUrl(params: {
  lat: number;
  lon: number;
  radiusKm: number;
  fuelType: FuelType;
  apiKey: string;
}): string {
  const url = new URL(TANKERKOENIG_LIST_URL);
  url.searchParams.set("lat", params.lat.toFixed(2));
  url.searchParams.set("lng", params.lon.toFixed(2));
  url.searchParams.set("rad", String(params.radiusKm));
  url.searchParams.set("type", params.fuelType);
  url.searchParams.set("sort", params.fuelType === "all" ? "dist" : "price");
  url.searchParams.set("apikey", params.apiKey);
  return url.toString();
}

type FuelLocationOutcome =
  { ok: true; location: ResolvedFuelLocation } | { ok: false; city: string };

async function resolveFuelLocation(
  input: FuelLocationInput,
  ctx: ToolContext,
): Promise<FuelLocationOutcome> {
  if (input.kind === "coords") {
    return {
      ok: true,
      location: {
        lat: input.lat,
        lon: input.lon,
        cached: true,
      },
    };
  }
  const resolved = await resolveCityCoords(input.city, ctx);
  if (resolved === null) {
    return { ok: false, city: input.city };
  }
  return {
    ok: true,
    location: {
      lat: resolved.lat,
      lon: resolved.lon,
      cached: resolved.cached,
      retrievedAt: resolved.retrievedAt,
      resolvedPlace: {
        label: resolved.label,
        name: resolved.name,
        ...(resolved.city !== undefined ? { city: resolved.city } : {}),
        ...(resolved.state !== undefined ? { state: resolved.state } : {}),
      },
    },
  };
}

export const fuelPricesTool = defineTool({
  name: "de_fuel_prices",
  pack: "keyed",
  title: "German Live Fuel Station Prices (Tankerkönig / MTS-K)",
  description:
    "Query live German gas station fuel prices (E10, E5, Diesel, or all) within 1–25 km via Tankerkönig / MTS-K by coordinates or German city name. Requires a free personal Tankerkönig API key.",
  source: TANKERKOENIG_SOURCE,
  requiredKey: "tankerkoenig",
  docsUrl: TANKERKOENIG_DOCS_URL,
  inputSchema: fuelPricesInputShape,
  validateInput: fuelPricesValidatedInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const resolvedKey = ctx.config.keys.tankerkoenig?.trim();
    if (!resolvedKey) {
      return formatToolError(
        new UpstreamHttpError(
          401,
          `Tankerkönig API key is required for de_fuel_prices. Provide it via HTTP header ${KEY_HEADERS.tankerkoenig} or environment variable ${KEY_ENV_VARS.tankerkoenig}.`,
        ),
        {
          source: TANKERKOENIG_SOURCE,
          hint: `Obtain a free personal API key at ${TANKERKOENIG_DOCS_URL} and pass it via ${KEY_HEADERS.tankerkoenig} (HTTP header) or ${KEY_ENV_VARS.tankerkoenig} (env var).`,
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }

    const locationOutcome = await resolveFuelLocation(input.location, ctx);
    if (!locationOutcome.ok) {
      return formatToolError(
        new ToolInputError(
          `Could not resolve German city "${locationOutcome.city}" to coordinates. Check the spelling or provide explicit lat and lon.`,
          [{ path: "city", message: `No German location found for "${locationOutcome.city}".` }],
        ),
        {
          source: TANKERKOENIG_SOURCE,
          hint: "Check the German city spelling or pass explicit lat and lon coordinates instead.",
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }
    const resolvedLocation = locationOutcome.location;

    const roundedLat = roundCoord2(resolvedLocation.lat);
    const roundedLon = roundCoord2(resolvedLocation.lon);
    const requestUrl = buildTankerkoenigUrl({
      lat: roundedLat,
      lon: roundedLon,
      radiusKm: input.radiusKm,
      fuelType: input.fuelType,
      apiKey: resolvedKey,
    });

    const response = await ctx.http.fetchJson(requestUrl, {
      schema: createTankerkoenigResponseSchema(resolvedKey),
      ttlSeconds: TANKERKOENIG_TTL_SECONDS,
      apiKey: resolvedKey,
      keyed: true,
    });

    const filteredStations = response.data.stations
      .filter((station) => !input.openOnly || station.isOpen)
      .map((station) => normalizeTankerkoenigStation(station, input.fuelType))
      .sort((a, b) => compareTankerkoenigStations(a, b, input.fuelType));

    const returnedStations = filteredStations.slice(0, input.limit);
    const retrievedAt = latestIsoTimestamp(resolvedLocation.retrievedAt, response.retrievedAt);
    const cached = resolvedLocation.cached && response.cached;

    return formatToolResult({
      source: TANKERKOENIG_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        query: {
          lat: roundedLat,
          lon: roundedLon,
          radiusKm: input.radiusKm,
          fuelType: input.fuelType,
          openOnly: input.openOnly,
          limit: input.limit,
          ...(resolvedLocation.resolvedPlace !== undefined
            ? { resolvedPlace: resolvedLocation.resolvedPlace }
            : {}),
        },
        currency: "EUR",
        attribution: {
          license: response.data.license,
          data: response.data.data,
        },
        totalMatched: filteredStations.length,
        returnedCount: returnedStations.length,
        stations: returnedStations,
      },
    });
  },
});
