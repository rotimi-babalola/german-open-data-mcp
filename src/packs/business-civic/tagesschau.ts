import { z } from "zod";
import { formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import {
  TAGESSCHAU_MODES,
  TAGESSCHAU_REGION_NAMES,
  TAGESSCHAU_RESSORTS,
  normalizeTagesschauCandidates,
  resolveTagesschauRegionName,
  tagesschauFeedResponseSchema,
  tagesschauSearchResponseSchema,
  type NewsResponseData,
  type NormalizedNewsItem,
  type RawNewsCandidate,
  type TagesschauMode,
  type TagesschauRegionId,
  type TagesschauRessort,
} from "./tagesschau-normalize.js";

export {
  TAGESSCHAU_MODES,
  TAGESSCHAU_REGION_NAMES,
  TAGESSCHAU_RESSORTS,
  resolveTagesschauRegionName,
  type NewsResponseData,
  type NormalizedNewsItem,
  type TagesschauMode,
  type TagesschauRegionId,
  type TagesschauRessort,
};

export const TAGESSCHAU_SOURCE = "tagesschau.de";
export const TAGESSCHAU_API_BASE_URL = "https://www.tagesschau.de/api2u";
export const TAGESSCHAU_CACHE_TTL_SECONDS = 600;
export const DEFAULT_NEWS_LIMIT = 10;
export const MAX_NEWS_LIMIT = 25;
export const MAX_NEWS_QUERY_LENGTH = 200;
export const TAGESSCHAU_SEARCH_PAGE_SIZE = 25;

const newsInputShape = {
  mode: z
    .string()
    .optional()
    .describe(
      "Tagesschau feed mode: 'homepage', 'news', or 'search' (defaults to 'search' when query is provided, otherwise 'news').",
    ),
  query: z
    .string()
    .optional()
    .describe(
      "Keyword search query (1–200 chars; used with mode 'search' or when mode is omitted).",
    ),
  ressort: z
    .string()
    .optional()
    .describe(
      "Topic desk filter for mode 'news': 'inland', 'ausland', 'wirtschaft', 'wissen', or 'sport'.",
    ),
  regionId: z
    .number()
    .optional()
    .describe(
      "German federal state filter for mode 'news' (integer 1–16, alphabetical Baden-Württemberg=1 through Thüringen=16; distinct from German AGS codes).",
    ),
  limit: z
    .number()
    .optional()
    .describe(
      `Maximum number of news items to return (integer 1–${MAX_NEWS_LIMIT}, default ${DEFAULT_NEWS_LIMIT}).`,
    ),
};

type ValidatedNewsInput =
  | { mode: "homepage"; limit: number }
  | { mode: "search"; query: string; limit: number }
  | { mode: "news"; ressort?: TagesschauRessort; regionId?: TagesschauRegionId; limit: number };

const validatedNewsInputSchema = z
  .object({
    mode: z
      .enum(TAGESSCHAU_MODES, {
        errorMap: () => ({
          message: `mode must be one of ${TAGESSCHAU_MODES.map((m) => `'${m}'`).join(", ")}.`,
        }),
      })
      .optional(),
    query: z
      .string({ invalid_type_error: "query must be a non-empty string." })
      .trim()
      .min(1, "query must not be blank.")
      .max(MAX_NEWS_QUERY_LENGTH, `query must be at most ${MAX_NEWS_QUERY_LENGTH} characters.`)
      .optional(),
    ressort: z
      .enum(TAGESSCHAU_RESSORTS, {
        errorMap: () => ({
          message: `ressort must be one of ${TAGESSCHAU_RESSORTS.map((r) => `'${r}'`).join(", ")}.`,
        }),
      })
      .optional(),
    regionId: z
      .number({ invalid_type_error: "regionId must be an integer between 1 and 16." })
      .finite("regionId must be an integer between 1 and 16.")
      .int("regionId must be an integer between 1 and 16.")
      .min(1, "regionId must be between 1 (Baden-Württemberg) and 16 (Thüringen).")
      .max(16, "regionId must be between 1 (Baden-Württemberg) and 16 (Thüringen).")
      .optional(),
    limit: z
      .number({ invalid_type_error: `limit must be an integer between 1 and ${MAX_NEWS_LIMIT}.` })
      .finite(`limit must be an integer between 1 and ${MAX_NEWS_LIMIT}.`)
      .int(`limit must be an integer between 1 and ${MAX_NEWS_LIMIT}.`)
      .min(1, `limit must be between 1 and ${MAX_NEWS_LIMIT}.`)
      .max(MAX_NEWS_LIMIT, `limit must be between 1 and ${MAX_NEWS_LIMIT}.`)
      .optional()
      .default(DEFAULT_NEWS_LIMIT),
  })
  .transform((data, ctx): ValidatedNewsInput => {
    const effectiveMode: TagesschauMode =
      data.mode ?? (data.query !== undefined ? "search" : "news");
    let hasError = false;

    if (effectiveMode === "search" && data.query === undefined) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["query"],
        message:
          "query is required when mode is 'search'. Provide a non-empty search query (1–200 chars), or use mode: 'news' or 'homepage'.",
      });
    }

    if (data.mode !== undefined && data.mode !== "search" && data.query !== undefined) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["query"],
        message: `query cannot be combined with mode '${data.mode}'. Use mode: 'search' (or omit mode) to search Tagesschau articles.`,
      });
    }

    if (effectiveMode !== "news" && data.ressort !== undefined) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ressort"],
        message: `ressort filter is not supported with mode '${effectiveMode}'. Use mode: 'news' to filter by ressort.`,
      });
    }

    if (effectiveMode !== "news" && data.regionId !== undefined) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["regionId"],
        message: `regionId filter is not supported with mode '${effectiveMode}'. Use mode: 'news' to filter by federal state.`,
      });
    }

    if (hasError) {
      return z.NEVER;
    }

    if (effectiveMode === "homepage") {
      return { mode: "homepage", limit: data.limit };
    }
    if (effectiveMode === "search") {
      return { mode: "search", query: data.query!, limit: data.limit };
    }
    return {
      mode: "news",
      ...(data.ressort !== undefined ? { ressort: data.ressort } : {}),
      ...(data.regionId !== undefined ? { regionId: data.regionId as TagesschauRegionId } : {}),
      limit: data.limit,
    };
  });

function buildTagesschauRequestUrl(input: ValidatedNewsInput): string {
  if (input.mode === "homepage") {
    return `${TAGESSCHAU_API_BASE_URL}/homepage/`;
  }
  if (input.mode === "search") {
    const url = new URL(`${TAGESSCHAU_API_BASE_URL}/search/`);
    url.searchParams.set("searchText", input.query);
    url.searchParams.set("pageSize", String(TAGESSCHAU_SEARCH_PAGE_SIZE));
    return url.toString();
  }
  const url = new URL(`${TAGESSCHAU_API_BASE_URL}/news/`);
  if (input.regionId !== undefined) {
    url.searchParams.set("regions", String(input.regionId));
  }
  if (input.ressort !== undefined) {
    url.searchParams.set("ressort", input.ressort);
  }
  return url.toString();
}

export const newsTool = defineTool({
  name: "de_news",
  pack: "civic",
  title: "German Public News (ARD Tagesschau)",
  description:
    "Read compact, plain-text German public news headlines, topic/state feeds, and keyword search results from ARD Tagesschau (tagesschau.de/api2u).",
  source: TAGESSCHAU_SOURCE,
  inputSchema: newsInputShape,
  validateInput: validatedNewsInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const url = buildTagesschauRequestUrl(input);

    if (input.mode === "search") {
      const response = await ctx.http.fetchJson(url, {
        schema: tagesschauSearchResponseSchema,
        ttlSeconds: TAGESSCHAU_CACHE_TTL_SECONDS,
      });

      const candidates: RawNewsCandidate[] = response.data.searchResults.map((raw) => ({
        raw,
        fromRegional: false,
      }));
      const normalized = normalizeTagesschauCandidates(candidates);
      const items = normalized.slice(0, input.limit);
      const totalAvailable =
        response.data.totalItemCount !== null && response.data.totalItemCount !== undefined
          ? Math.max(response.data.totalItemCount, normalized.length)
          : normalized.length;

      return formatToolResult({
        source: TAGESSCHAU_SOURCE,
        retrievedAt: response.retrievedAt,
        cached: response.cached,
        maxResponseChars: ctx.config.maxResponseChars,
        data: {
          mode: input.mode,
          query: input.query,
          totalAvailable,
          count: items.length,
          items,
        } satisfies NewsResponseData,
      });
    }

    const response = await ctx.http.fetchJson(url, {
      schema: tagesschauFeedResponseSchema,
      ttlSeconds: TAGESSCHAU_CACHE_TTL_SECONDS,
    });

    const regionId = input.mode === "news" ? input.regionId : undefined;
    const ressort = input.mode === "news" ? input.ressort : undefined;

    const candidates: RawNewsCandidate[] = [
      ...(response.data.news ?? []).map((raw) => ({ raw, fromRegional: false })),
      ...(regionId !== undefined
        ? (response.data.regional ?? []).map((raw) => ({ raw, fromRegional: true }))
        : []),
    ];

    const normalized = normalizeTagesschauCandidates(candidates, {
      ...(regionId !== undefined ? { requestedRegionId: regionId } : {}),
      ...(ressort !== undefined ? { requestedRessort: ressort } : {}),
    });
    const items = normalized.slice(0, input.limit);

    return formatToolResult({
      source: TAGESSCHAU_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        mode: input.mode,
        ...(ressort !== undefined ? { ressort } : {}),
        ...(regionId !== undefined
          ? {
              regionId,
              regionName: resolveTagesschauRegionName(regionId),
            }
          : {}),
        totalAvailable: normalized.length,
        count: items.length,
        items,
      } satisfies NewsResponseData,
    });
  },
});
