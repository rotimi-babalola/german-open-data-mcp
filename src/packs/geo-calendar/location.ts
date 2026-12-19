import { z } from "zod";
import { ToolInputError } from "../../core/errors.js";
import type { ToolContext } from "../../core/registry.js";
import { cityQuerySchema, resolveCityCoords } from "./photon.js";

export const latitudeSchema = z.number().finite().min(-90).max(90);
export const longitudeSchema = z.number().finite().min(-180).max(180);

export const germanLocationInputShape = {
  lat: latitudeSchema.optional().describe("Latitude in decimal degrees (-90..90)"),
  lon: longitudeSchema.optional().describe("Longitude in decimal degrees (-180..180)"),
  city: cityQuerySchema
    .optional()
    .describe(
      "German city or place name (resolved to coordinates via Photon when lat/lon omitted)",
    ),
};

export type GermanLocationInput =
  { kind: "coords"; lat: number; lon: number } | { kind: "city"; city: string };

export interface ResolvedPlaceSummary {
  label: string;
  name: string;
  city?: string;
  state?: string;
}

export interface ResolvedGermanLocation {
  lat: number;
  lon: number;
  cached: boolean;
  retrievedAt?: string;
  resolvedPlace?: ResolvedPlaceSummary;
}

export function parseGermanLocationInput(
  data: { lat?: number | undefined; lon?: number | undefined; city?: string | undefined },
  ctx: z.RefinementCtx,
): GermanLocationInput | null {
  const hasLat = data.lat !== undefined;
  const hasLon = data.lon !== undefined;
  if (hasLat !== hasLon) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [hasLat ? "lon" : "lat"],
      message: "Both lat and lon must be provided together.",
    });
    return null;
  }
  if (data.lat !== undefined && data.lon !== undefined) {
    return { kind: "coords", lat: data.lat, lon: data.lon };
  }
  if (data.city !== undefined) {
    return { kind: "city", city: data.city };
  }
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ["city"],
    message: "Provide either lat and lon together, or a German city name.",
  });
  return null;
}

export async function resolveGermanLocation(
  input: GermanLocationInput,
  ctx: ToolContext,
): Promise<ResolvedGermanLocation> {
  if (input.kind === "coords") {
    return {
      lat: input.lat,
      lon: input.lon,
      cached: true,
    };
  }
  const resolved = await resolveCityCoords(input.city, ctx);
  if (resolved === null) {
    throw new ToolInputError(
      `Could not resolve German city "${input.city}" to coordinates. Check the spelling or provide explicit lat and lon.`,
      [{ path: "city", message: `No German location found for "${input.city}".` }],
    );
  }
  return {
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
  };
}
