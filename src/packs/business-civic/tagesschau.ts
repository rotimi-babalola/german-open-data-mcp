import { z } from "zod";
import { formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import {
  BUNDESLAND_TO_TAGESSCHAU_REGION_ID,
  TAGESSCHAU_MODES,
  TAGESSCHAU_REGION_NAMES,
  TAGESSCHAU_RESSORTS,
  isTagesschauRegionId,
  normalizeTagesschauItems,
  resolveTagesschauRegionId,
  resolveTagesschauRegionName,
  tagesschauFeedResponseSchema,
  tagesschauSearchResponseSchema,
  type NewsResponseData,
  type NormalizeTagesschauOptions,
  type NormalizedNewsItem,
  type RawTagesschauItem,
  type TagesschauMode,
  type TagesschauRegionId,
  type TagesschauRessort,
} from "./tagesschau-normalize.js";

export {
  BUNDESLAND_TO_TAGESSCHAU_REGION_ID,
  TAGESSCHAU_MODES,
  TAGESSCHAU_REGION_NAMES,
  TAGESSCHAU_RESSORTS,
  resolveTagesschauRegionId,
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
      .refine(
        isTagesschauRegionId,
        "regionId must be an integer between 1 (Baden-Württemberg) and 16 (Thüringen).",
      )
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

    if (effectiveMode === "search") {
      if (data.query === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["query"],
          message:
            "query is required when mode is 'search'. Provide a non-empty search query (1–200 chars), or use mode: 'news' or 'homepage'.",
        });
        return z.NEVER;
      }
      if (hasError) {
        return z.NEVER;
      }
      return { mode: "search", query: data.query, limit: data.limit };
    }

    if (hasError) {
      return z.NEVER;
    }

    if (effectiveMode === "homepage") {
      return { mode: "homepage", limit: data.limit };
    }
    return {
      mode: "news",
      ...(data.ressort !== undefined ? { ressort: data.ressort } : {}),
      ...(data.regionId !== undefined ? { regionId: data.regionId } : {}),
      limit: data.limit,
    };
  });

interface TagesschauModeFetchResult {
  retrievedAt: string;
  cached: boolean;
  primaryItems: readonly RawTagesschauItem[];
  normalizeOptions?: NormalizeTagesschauOptions;
  upstreamTotalCount?: number;
  meta: Omit<NewsResponseData, "totalAvailable" | "count" | "items">;
}

async function fetchTagesschauMode(
  input: ValidatedNewsInput,
  ctx: ToolContext,
): Promise<TagesschauModeFetchResult> {
  switch (input.mode) {
    case "homepage": {
      const response = await ctx.http.fetchJson(`${TAGESSCHAU_API_BASE_URL}/homepage/`, {
        schema: tagesschauFeedResponseSchema,
        ttlSeconds: TAGESSCHAU_CACHE_TTL_SECONDS,
      });
      return {
        retrievedAt: response.retrievedAt,
        cached: response.cached,
        primaryItems: response.data.news ?? [],
        meta: { mode: "homepage" },
      };
    }
    case "search": {
      const url = new URL(`${TAGESSCHAU_API_BASE_URL}/search/`);
      url.searchParams.set("searchText", input.query);
      url.searchParams.set("pageSize", String(TAGESSCHAU_SEARCH_PAGE_SIZE));
      const response = await ctx.http.fetchJson(url.toString(), {
        schema: tagesschauSearchResponseSchema,
        ttlSeconds: TAGESSCHAU_CACHE_TTL_SECONDS,
      });
      return {
        retrievedAt: response.retrievedAt,
        cached: response.cached,
        primaryItems: response.data.searchResults,
        ...(response.data.totalItemCount !== null && response.data.totalItemCount !== undefined
          ? { upstreamTotalCount: response.data.totalItemCount }
          : {}),
        meta: { mode: "search", query: input.query },
      };
    }
    case "news": {
      const url = new URL(`${TAGESSCHAU_API_BASE_URL}/news/`);
      if (input.regionId !== undefined) {
        url.searchParams.set("regions", String(input.regionId));
      }
      if (input.ressort !== undefined) {
        url.searchParams.set("ressort", input.ressort);
      }
      const response = await ctx.http.fetchJson(url.toString(), {
        schema: tagesschauFeedResponseSchema,
        ttlSeconds: TAGESSCHAU_CACHE_TTL_SECONDS,
      });
      return {
        retrievedAt: response.retrievedAt,
        cached: response.cached,
        primaryItems: response.data.news ?? [],
        normalizeOptions: {
          ...(input.regionId !== undefined
            ? {
                regionalItems: response.data.regional ?? [],
                requestedRegionId: input.regionId,
              }
            : {}),
          ...(input.ressort !== undefined ? { requestedRessort: input.ressort } : {}),
        },
        meta: {
          mode: "news",
          ...(input.ressort !== undefined ? { ressort: input.ressort } : {}),
          ...(input.regionId !== undefined
            ? {
                regionId: input.regionId,
                regionName: resolveTagesschauRegionName(input.regionId),
              }
            : {}),
        },
      };
    }
  }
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
    const fetched = await fetchTagesschauMode(input, ctx);
    const normalized = normalizeTagesschauItems(fetched.primaryItems, fetched.normalizeOptions);
    const items = normalized.slice(0, input.limit);
    const totalAvailable =
      fetched.upstreamTotalCount !== undefined
        ? Math.max(fetched.upstreamTotalCount, normalized.length)
        : normalized.length;

    return formatToolResult({
      source: TAGESSCHAU_SOURCE,
      retrievedAt: fetched.retrievedAt,
      cached: fetched.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        ...fetched.meta,
        totalAvailable,
        count: items.length,
        items,
      } satisfies NewsResponseData,
    });
  },
});
