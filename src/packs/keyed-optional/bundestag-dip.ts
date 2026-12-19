import { z } from "zod";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../core/config.js";
import { isoCalendarDateSchema } from "../../core/dates.js";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import {
  BUNDESTAG_DIP_API_BASE_URL,
  DIP_ENTITIES,
  dipDrucksacheEnvelopeSchema,
  dipVorgangEnvelopeSchema,
  normalizeDrucksacheList,
  normalizeVorgangList,
  reconcileTruncatedDipResult,
  type BundestagBillsResponseData,
  type DipEntity,
} from "./bundestag-dip-normalize.js";

export {
  BUNDESTAG_DIP_API_BASE_URL,
  BUNDESTAG_DIP_WEB_BASE_URL,
  DIP_ENTITIES,
  MAX_DIP_ABSTRACT_CHARS,
  MAX_DIP_AUTHORS,
  MAX_DIP_INITIATORS,
  MAX_DIP_RELATED_PROCEEDINGS,
  type BundestagBillsResponseData,
  type DipEntity,
  type NormalizedDipItem,
  type NormalizedDrucksacheItem,
  type NormalizedRelatedProceeding,
  type NormalizedVorgangItem,
} from "./bundestag-dip-normalize.js";

export const BUNDESTAG_DIP_SOURCE = "dip.bundestag.de";
export const BUNDESTAG_DIP_DOCS_URL = "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api";
export const BUNDESTAG_DIP_TTL_SECONDS = 1800;

export const DEFAULT_DIP_LIMIT = 10;
export const MAX_DIP_LIMIT = 25;
export const MAX_DIP_QUERY_LENGTH = 200;
export const MIN_WAHLPERIODE = 1;
export const MAX_WAHLPERIODE = 30;

const entitySchema = z.enum(DIP_ENTITIES).default("vorgang");
const querySchema = z
  .string()
  .trim()
  .min(1, "query must not be blank.")
  .max(MAX_DIP_QUERY_LENGTH, `query must be at most ${MAX_DIP_QUERY_LENGTH} characters.`)
  .optional();
const wahlperiodeSchema = z
  .number()
  .finite()
  .int()
  .min(MIN_WAHLPERIODE)
  .max(MAX_WAHLPERIODE)
  .optional();
const limitSchema = z.number().finite().int().min(1).max(MAX_DIP_LIMIT).default(DEFAULT_DIP_LIMIT);

const bundestagBillsInputShape = {
  entity: entitySchema.describe(
    "DIP entity to search: 'vorgang' for legislative proceedings (default) or 'drucksache' for parliamentary papers.",
  ),
  query: querySchema.describe("Optional title keyword search filter (1–200 characters)."),
  wahlperiode: wahlperiodeSchema.describe(
    `Optional German Bundestag legislative term number (${MIN_WAHLPERIODE}–${MAX_WAHLPERIODE}, e.g. 20 or 21).`,
  ),
  startDate: isoCalendarDateSchema
    .optional()
    .describe("Optional start date filter in YYYY-MM-DD format (inclusive)."),
  endDate: isoCalendarDateSchema
    .optional()
    .describe("Optional end date filter in YYYY-MM-DD format (inclusive; must be >= startDate)."),
  limit: limitSchema.describe(
    `Maximum number of items to return (integer 1–${MAX_DIP_LIMIT}, default ${DEFAULT_DIP_LIMIT}).`,
  ),
};

const bundestagBillsValidatedInputSchema = z
  .object(bundestagBillsInputShape)
  .refine(
    (input) =>
      input.startDate === undefined ||
      input.endDate === undefined ||
      input.startDate <= input.endDate,
    {
      message: "startDate must be on or before endDate.",
      path: ["endDate"],
    },
  );

function buildDipRequestUrl(params: {
  entity: DipEntity;
  query?: string | undefined;
  wahlperiode?: number | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
}): string {
  const url = new URL(`${BUNDESTAG_DIP_API_BASE_URL}/${params.entity}`);
  url.searchParams.set("format", "json");
  if (params.query !== undefined) {
    url.searchParams.set("f.titel", params.query);
  }
  if (params.wahlperiode !== undefined) {
    url.searchParams.set("f.wahlperiode", String(params.wahlperiode));
  }
  if (params.startDate !== undefined) {
    url.searchParams.set("f.datum.start", params.startDate);
  }
  if (params.endDate !== undefined) {
    url.searchParams.set("f.datum.end", params.endDate);
  }
  return url.toString();
}

export const bundestagBillsTool = defineTool({
  name: "de_bundestag_bills",
  pack: "keyed",
  title: "German Bundestag Legislative Proceedings & Papers (DIP)",
  description:
    "Search German Bundestag legislative proceedings (Vorgänge) or parliamentary papers (Drucksachen) via the official Bundestag DIP API v1 by keyword, legislative term (Wahlperiode), and date range. Requires a Bundestag DIP API key.",
  source: BUNDESTAG_DIP_SOURCE,
  requiredKey: "bundestagDip",
  docsUrl: BUNDESTAG_DIP_DOCS_URL,
  inputSchema: bundestagBillsInputShape,
  validateInput: bundestagBillsValidatedInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const resolvedKey = ctx.config.keys.bundestagDip?.trim();
    if (!resolvedKey) {
      return formatToolError(
        new UpstreamHttpError(
          401,
          `Bundestag DIP API key is required for de_bundestag_bills. Provide it via HTTP header ${KEY_HEADERS.bundestagDip} or environment variable ${KEY_ENV_VARS.bundestagDip}.`,
        ),
        {
          source: BUNDESTAG_DIP_SOURCE,
          hint: `Obtain a Bundestag DIP API key at ${BUNDESTAG_DIP_DOCS_URL} and pass it via ${KEY_HEADERS.bundestagDip} (HTTP header) or ${KEY_ENV_VARS.bundestagDip} (env var).`,
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }

    const requestUrl = buildDipRequestUrl({
      entity: input.entity,
      query: input.query,
      wahlperiode: input.wahlperiode,
      startDate: input.startDate,
      endDate: input.endDate,
    });
    const requestHeaders = { Authorization: `ApiKey ${resolvedKey}` };

    let data: BundestagBillsResponseData;
    let retrievedAt: string;
    let cached: boolean;

    if (input.entity === "drucksache") {
      const response = await ctx.http.fetchJson(requestUrl, {
        schema: dipDrucksacheEnvelopeSchema,
        headers: requestHeaders,
        ttlSeconds: BUNDESTAG_DIP_TTL_SECONDS,
        apiKey: resolvedKey,
        keyed: true,
      });
      data = normalizeDrucksacheList(response.data, input.limit);
      retrievedAt = response.retrievedAt;
      cached = response.cached;
    } else {
      const response = await ctx.http.fetchJson(requestUrl, {
        schema: dipVorgangEnvelopeSchema,
        headers: requestHeaders,
        ttlSeconds: BUNDESTAG_DIP_TTL_SECONDS,
        apiKey: resolvedKey,
        keyed: true,
      });
      data = normalizeVorgangList(response.data, input.limit);
      retrievedAt = response.retrievedAt;
      cached = response.cached;
    }

    return formatToolResult({
      source: BUNDESTAG_DIP_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data,
      onTruncate: reconcileTruncatedDipResult,
    });
  },
});
