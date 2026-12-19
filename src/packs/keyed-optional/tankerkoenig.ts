import { z } from "zod";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../core/config.js";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import { latestIsoTimestamp } from "../../core/text.js";
import {
  germanLocationInputShape,
  parseGermanLocationInput,
  resolveGermanLocation,
} from "../geo-calendar/index.js";
import {
  FUEL_TYPES,
  TANKERKOENIG_LIST_URL,
  createTankerkoenigResponseSchema,
  roundCoord2,
  selectTankerkoenigStations,
  type FuelType,
} from "./tankerkoenig-normalize.js";

export {
  FUEL_TYPES,
  TANKERKOENIG_LIST_URL,
  type FuelType,
  type NormalizedAllFuelStation,
  type NormalizedFuelPricesMap,
  type NormalizedFuelStation,
  type NormalizedSingleFuelStation,
} from "./tankerkoenig-normalize.js";

export const TANKERKOENIG_SOURCE = "tankerkoenig.de";
export const TANKERKOENIG_DOCS_URL = "https://creativecommons.tankerkoenig.de/";
export const TANKERKOENIG_TTL_SECONDS = 300;

const radiusKmSchema = z.number().finite().min(1).max(25).default(5);
const fuelTypeSchema = z.enum(FUEL_TYPES).default("e10");
const openOnlySchema = z.boolean().default(true);
const limitSchema = z.number().int().min(1).max(25).default(10);

const fuelPricesInputShape = {
  ...germanLocationInputShape,
  radiusKm: radiusKmSchema.describe("Search radius in kilometers (1–25, default 5)"),
  fuelType: fuelTypeSchema.describe(
    "Fuel type to query: 'e10' (default), 'e5', 'diesel', or 'all'",
  ),
  openOnly: openOnlySchema.describe("Return only currently open gas stations (default true)"),
  limit: limitSchema.describe("Maximum number of stations to return (1–25, default 10)"),
};

const fuelPricesValidatedInputSchema = z.object(fuelPricesInputShape).transform((data, ctx) => {
  const location = parseGermanLocationInput(data, ctx);
  if (location === null) {
    return z.NEVER;
  }
  return {
    location,
    radiusKm: data.radiusKm,
    fuelType: data.fuelType,
    openOnly: data.openOnly,
    limit: data.limit,
  };
});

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

    const resolvedLocation = await resolveGermanLocation(input.location, ctx);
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

    const selected = selectTankerkoenigStations(response.data.stations, {
      fuelType: input.fuelType,
      openOnly: input.openOnly,
      limit: input.limit,
    });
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
        totalMatched: selected.totalMatched,
        returnedCount: selected.stations.length,
        stations: selected.stations,
      },
    });
  },
});
