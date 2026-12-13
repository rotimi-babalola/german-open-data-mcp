import { z } from "zod";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { createHttpClient, type HttpClient } from "../../core/http.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";

export const PHOTON_SOURCE = "photon.komoot.io";
const PHOTON_FORWARD_URL = "https://photon.komoot.io/api/";
const PHOTON_REVERSE_URL = "https://photon.komoot.io/reverse";
export const GERMANY_BBOX = "5.86,47.27,15.04,55.06";
export const PHOTON_TTL_SECONDS = 3_600;

export interface NormalizedGeocodeMatch {
  label: string;
  name: string;
  street?: string;
  postcode?: string;
  city?: string;
  state?: string;
  country: string;
  lat: number;
  lon: number;
}

export interface ResolvedCityCoords {
  lat: number;
  lon: number;
  label: string;
  name: string;
  city?: string;
  state?: string;
  country: string;
  cached: boolean;
  retrievedAt: string;
}

const latSchema = z
  .number({ required_error: "lat is required when mode is 'reverse'." })
  .finite()
  .min(-90)
  .max(90);

const lonSchema = z
  .number({ required_error: "lon is required when mode is 'reverse'." })
  .finite()
  .min(-180)
  .max(180);

const langSchema = z.enum(["de", "en"]).default("de");
const limitSchema = z.number().int().min(1).max(20).default(5);
const germanyOnlySchema = z.boolean().default(true);

const geocodeInputShape = {
  mode: z
    .enum(["forward", "reverse"])
    .describe(
      "Geocoding direction: 'forward' (text query -> coords) or 'reverse' (coords -> place)",
    ),
  query: z
    .string()
    .optional()
    .describe("Place, address, or city name to geocode (required when mode is 'forward')"),
  lat: latSchema
    .optional()
    .describe("Latitude in decimal degrees -90..90 (required when mode is 'reverse')"),
  lon: lonSchema
    .optional()
    .describe("Longitude in decimal degrees -180..180 (required when mode is 'reverse')"),
  lang: langSchema.describe("Preferred result language ('de' or 'en', default 'de')"),
  limit: limitSchema.describe("Maximum number of geocoding results (1–20, default 5)"),
  germanyOnly: germanyOnlySchema.describe(
    "Restrict forward searches to Germany's bounding box (default true)",
  ),
};

const geocodeDiscriminatedSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("forward"),
    query: z
      .string({ required_error: "query is required when mode is 'forward'." })
      .trim()
      .min(2, "query must be at least 2 characters."),
    lang: langSchema,
    limit: limitSchema,
    germanyOnly: germanyOnlySchema,
  }),
  z.object({
    mode: z.literal("reverse"),
    lat: latSchema,
    lon: lonSchema,
    lang: langSchema,
    limit: limitSchema,
  }),
]);

const cityQuerySchema = z.string().trim().min(2, "city must be at least 2 characters.");

const photonFeatureSchema = z.object({
  type: z.literal("Feature"),
  geometry: z.object({
    type: z.literal("Point"),
    coordinates: z.tuple([z.number().finite(), z.number().finite()]),
  }),
  properties: z.object({
    name: z.string().optional(),
    street: z.string().optional(),
    housenumber: z.string().optional(),
    postcode: z.string().optional(),
    city: z.string().optional(),
    town: z.string().optional(),
    village: z.string().optional(),
    locality: z.string().optional(),
    state: z.string().optional(),
    country: z.string().optional(),
  }),
});

const photonResponseSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(photonFeatureSchema),
});

type PhotonFeature = z.infer<typeof photonFeatureSchema>;

function trimOptional(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function formatStreet(
  street: string | undefined,
  housenumber: string | undefined,
): string | undefined {
  const cleanStreet = trimOptional(street);
  if (!cleanStreet) {
    return undefined;
  }
  const cleanNumber = trimOptional(housenumber);
  return cleanNumber ? `${cleanStreet} ${cleanNumber}` : cleanStreet;
}

function buildLabel(parts: {
  name: string;
  street?: string;
  postcode?: string;
  city?: string;
  state?: string;
  country: string;
}): string {
  const segments: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (value: string | undefined): void => {
    if (!value) {
      return;
    }
    const key = value.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    segments.push(value);
  };

  pushUnique(parts.name);
  pushUnique(parts.street);

  if (parts.postcode && parts.city) {
    const cityKey = parts.city.toLowerCase();
    if (!seen.has(cityKey)) {
      seen.add(cityKey);
      segments.push(`${parts.postcode} ${parts.city}`);
    } else {
      pushUnique(parts.postcode);
    }
  } else if (parts.postcode) {
    pushUnique(parts.postcode);
  } else {
    pushUnique(parts.city);
  }

  pushUnique(parts.state);
  pushUnique(parts.country);

  return segments.join(", ");
}

function normalizePhotonFeature(feature: PhotonFeature): NormalizedGeocodeMatch {
  const [lon, lat] = feature.geometry.coordinates;
  const props = feature.properties;

  const street = formatStreet(props.street, props.housenumber);
  const postcode = trimOptional(props.postcode);
  const city =
    trimOptional(props.city) ??
    trimOptional(props.town) ??
    trimOptional(props.village) ??
    trimOptional(props.locality);
  const state = trimOptional(props.state);
  const country = trimOptional(props.country) ?? "";
  const name = trimOptional(props.name) ?? street ?? city ?? postcode ?? country;

  const optionalFields = {
    ...(street !== undefined ? { street } : {}),
    ...(postcode !== undefined ? { postcode } : {}),
    ...(city !== undefined ? { city } : {}),
    ...(state !== undefined ? { state } : {}),
  };

  const label = buildLabel({ name, ...optionalFields, country });

  return {
    label,
    name,
    ...optionalFields,
    country,
    lat,
    lon,
  };
}

function buildForwardUrl(options: {
  query: string;
  lang: "de" | "en";
  limit: number;
  germanyOnly: boolean;
}): string {
  const url = new URL(PHOTON_FORWARD_URL);
  url.searchParams.set("q", options.query);
  url.searchParams.set("lang", options.lang);
  url.searchParams.set("limit", String(options.limit));
  if (options.germanyOnly) {
    url.searchParams.set("bbox", GERMANY_BBOX);
  }
  return url.toString();
}

function buildReverseUrl(options: {
  lat: number;
  lon: number;
  lang: "de" | "en";
  limit: number;
}): string {
  const url = new URL(PHOTON_REVERSE_URL);
  url.searchParams.set("lat", String(options.lat));
  url.searchParams.set("lon", String(options.lon));
  url.searchParams.set("lang", options.lang);
  url.searchParams.set("limit", String(options.limit));
  return url.toString();
}

function resolveHttpClient(ctx: ToolContext): HttpClient {
  return (
    ctx.http ??
    createHttpClient({
      requestTimeoutMs: ctx.config.requestTimeoutMs,
      logger: ctx.logger,
    })
  );
}

export async function resolveCityCoords(
  city: string,
  ctx: ToolContext,
): Promise<ResolvedCityCoords | null> {
  const validatedCity = cityQuerySchema.parse(city);
  const http = resolveHttpClient(ctx);
  const url = buildForwardUrl({
    query: validatedCity,
    lang: "de",
    limit: 1,
    germanyOnly: true,
  });

  const response = await http.fetchJson(url, {
    schema: photonResponseSchema,
    ttlSeconds: PHOTON_TTL_SECONDS,
  });

  const first = response.data.features[0];
  if (first === undefined) {
    return null;
  }

  const normalized = normalizePhotonFeature(first);
  return {
    lat: normalized.lat,
    lon: normalized.lon,
    label: normalized.label,
    name: normalized.name,
    ...(normalized.city !== undefined ? { city: normalized.city } : {}),
    ...(normalized.state !== undefined ? { state: normalized.state } : {}),
    country: normalized.country,
    cached: response.cached,
    retrievedAt: response.retrievedAt,
  };
}

export const geocodeTool = defineTool({
  name: "de_geocode",
  pack: "geo",
  title: "German Forward & Reverse Geocoding",
  description:
    "Forward-geocode German places/addresses to coordinates (bounded to Germany by default) or reverse-geocode lat/lon coordinates via Komoot Photon.",
  inputSchema: geocodeInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const parsed = geocodeDiscriminatedSchema.safeParse(input);
    if (!parsed.success) {
      return formatToolError(parsed.error, {
        context: "input",
        source: PHOTON_SOURCE,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }

    const request = parsed.data;
    const http = resolveHttpClient(ctx);
    const url =
      request.mode === "forward"
        ? buildForwardUrl({
            query: request.query,
            lang: request.lang,
            limit: request.limit,
            germanyOnly: request.germanyOnly,
          })
        : buildReverseUrl({
            lat: request.lat,
            lon: request.lon,
            lang: request.lang,
            limit: request.limit,
          });

    const response = await http.fetchJson(url, {
      schema: photonResponseSchema,
      ttlSeconds: PHOTON_TTL_SECONDS,
    });

    const results = response.data.features
      .slice(0, request.limit)
      .map((feature) => normalizePhotonFeature(feature));

    return formatToolResult({
      source: PHOTON_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: { count: results.length, results },
    });
  },
});
