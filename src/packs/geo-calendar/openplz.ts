import { z } from "zod";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { createHttpClient, type HttpClient } from "../../core/http.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import { resolveBundeslandCodeFromAgsKey, resolveBundeslandCodeFromName } from "./bundesland.js";

export const OPENPLZ_SOURCE = "openplzapi.org";
const OPENPLZ_BASE_URL = "https://openplzapi.org/de";
export const OPENPLZ_TTL_SECONDS = 86_400;

export interface NormalizedPostcodeMatch {
  postalCode: string;
  locality: string;
  municipality: string | null;
  district: string | null;
  federalState: {
    code: string;
    name: string;
  };
  street?: string;
}

const lookupPostcodeInputShape = {
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{2,5}$/, "postalCode must be a 2 to 5 digit German postcode (PLZ).")
    .optional()
    .describe("Exact 5-digit German postcode (PLZ) or 2–4 digit prefix, e.g. '10115' or '803'"),
  locality: z
    .string()
    .trim()
    .min(2, "locality must be at least 2 characters.")
    .optional()
    .describe("German city, town, or locality name, e.g. 'München'"),
  street: z
    .string()
    .trim()
    .min(2, "street must be at least 2 characters.")
    .optional()
    .describe("Optional street name filter (queries street-level OpenPLZ records when supplied)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(15)
    .describe("Maximum number of matches to return (1–50, default 15)"),
};

const lookupPostcodeValidatedSchema = z
  .object(lookupPostcodeInputShape)
  .refine(
    (input) =>
      input.postalCode !== undefined || input.locality !== undefined || input.street !== undefined,
    {
      message: "Provide at least one filter: postalCode, locality, or street.",
    },
  );

const openPlzNamedRefSchema = z.object({
  key: z.string(),
  name: z.string(),
});

const openPlzLocalitySchema = z.object({
  name: z.string(),
  postalCode: z.string(),
  municipality: openPlzNamedRefSchema.nullish(),
  district: openPlzNamedRefSchema.nullish(),
  federalState: openPlzNamedRefSchema,
});

const openPlzStreetSchema = openPlzLocalitySchema.extend({
  locality: z.string(),
});

const openPlzLocalitiesResponseSchema = z.array(openPlzLocalitySchema);
const openPlzStreetsResponseSchema = z.array(openPlzStreetSchema);

type OpenPlzLocalityItem = z.infer<typeof openPlzLocalitySchema>;
type OpenPlzStreetItem = z.infer<typeof openPlzStreetSchema>;

function formatPostalCodeParam(postalCode: string): string {
  return postalCode.length === 5 ? postalCode : `^${postalCode}`;
}

function normalizeFederalState(raw: { key: string; name: string }): { code: string; name: string } {
  const code =
    resolveBundeslandCodeFromAgsKey(raw.key) ?? resolveBundeslandCodeFromName(raw.name) ?? raw.key;
  return { code, name: raw.name };
}

function normalizeBaseRecord(
  item: OpenPlzLocalityItem,
  locality: string,
  street?: string,
): NormalizedPostcodeMatch {
  return {
    postalCode: item.postalCode,
    locality,
    municipality: item.municipality?.name ?? null,
    district: item.district?.name ?? null,
    federalState: normalizeFederalState(item.federalState),
    ...(street !== undefined ? { street } : {}),
  };
}

function buildOpenPlzUrl(
  endpoint: "Localities" | "Streets",
  params: Record<string, string | undefined>,
  limit: number,
): string {
  const url = new URL(`${OPENPLZ_BASE_URL}/${endpoint}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }
  url.searchParams.set("page", "1");
  url.searchParams.set("pageSize", String(limit));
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

export const lookupPostcodeTool = defineTool({
  name: "de_lookup_postcode",
  pack: "geo",
  title: "German Postcode, Locality & Street Lookup",
  description:
    "Look up German postal codes (PLZ), localities, municipalities, districts, federal states, and streets via OpenPLZ.",
  inputSchema: lookupPostcodeInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const parsed = lookupPostcodeValidatedSchema.safeParse(input);
    if (!parsed.success) {
      return formatToolError(parsed.error, {
        context: "input",
        source: OPENPLZ_SOURCE,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }

    const { postalCode, locality, street, limit } = parsed.data;
    const formattedPostalCode =
      postalCode !== undefined ? formatPostalCodeParam(postalCode) : undefined;
    const http = resolveHttpClient(ctx);

    let results: NormalizedPostcodeMatch[];
    let retrievedAt: string;
    let cached: boolean;

    if (street !== undefined) {
      const url = buildOpenPlzUrl(
        "Streets",
        { name: street, postalCode: formattedPostalCode, locality },
        limit,
      );
      const response = await http.fetchJson(url, {
        schema: openPlzStreetsResponseSchema,
        ttlSeconds: OPENPLZ_TTL_SECONDS,
      });
      results = response.data
        .slice(0, limit)
        .map((item: OpenPlzStreetItem) => normalizeBaseRecord(item, item.locality, item.name));
      retrievedAt = response.retrievedAt;
      cached = response.cached;
    } else {
      const url = buildOpenPlzUrl(
        "Localities",
        { postalCode: formattedPostalCode, name: locality },
        limit,
      );
      const response = await http.fetchJson(url, {
        schema: openPlzLocalitiesResponseSchema,
        ttlSeconds: OPENPLZ_TTL_SECONDS,
      });
      results = response.data
        .slice(0, limit)
        .map((item: OpenPlzLocalityItem) => normalizeBaseRecord(item, item.name));
      retrievedAt = response.retrievedAt;
      cached = response.cached;
    }

    return formatToolResult({
      source: OPENPLZ_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: { count: results.length, results },
    });
  },
});
