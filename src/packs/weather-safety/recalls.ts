import { z } from "zod";
import { formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
} from "../../core/registry.js";
import {
  BUNDESLAND_CODES,
  BundeslandCode,
  resolveBundeslandCodeFromName,
} from "../geo-calendar/bundesland.js";
import { stripHtmlToText, truncatePlainText } from "./html.js";
import {
  compareCodeUnits,
  compareIsoTimestamps,
  firstText,
  matchesCaseInsensitive,
  nullableString,
  omitUndefined,
} from "./shared.js";

export const RECALLS_SOURCE = "lebensmittelwarnung.de";
export const RECALLS_ENDPOINT_URL =
  "https://megov.bayern.de/verbraucherschutz/baystmuv-verbraucherinfo/rest/api/warnings/merged";
export const RECALLS_TTL_SECONDS = 900;
const RECALLS_CACHE_KEY = "lebensmittelwarnung:merged";
const RECALLS_UPSTREAM_ROWS = 100;
const RECALL_MAX_REASON_CHARS = 500;
/** Public mobile-app client header required by the Bavarian consumer-protection REST API. */
const RECALLS_PUBLIC_CLIENT_AUTH =
  "baystmuv-vi-1.0 os=ios, key=9d9e8972-ff15-4943-8fea-117b5a973c61";

export const RECALL_CATEGORIES = ["food", "cosmetics", "consumer_products", "all"] as const;
export type RecallCategoryFilter = (typeof RECALL_CATEGORIES)[number];
export type NormalizedRecallCategory = Exclude<RecallCategoryFilter, "all">;

export interface NormalizedFoodRecall {
  title: string;
  category: NormalizedRecallCategory;
  publishedDate: string | null;
  affectedStates: BundeslandCode[];
  reason?: string;
  manufacturer?: string;
  url?: string;
}

const recallsInputShape = {
  category: z
    .enum(RECALL_CATEGORIES)
    .default("all")
    .describe(
      "Recall category filter: 'food', 'cosmetics', 'consumer_products', or 'all' (default 'all')",
    ),
  state: BundeslandCode.optional().describe(
    "Optional 2-letter German federal state code (BundeslandCode, e.g. 'BY', 'NW', 'BE')",
  ),
  query: z
    .string()
    .trim()
    .min(1, "query must not be empty.")
    .optional()
    .describe("Optional case-insensitive keyword filter matching title, reason, or manufacturer"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(15)
    .describe("Maximum number of recalls to return (1–50, default 15)"),
};

type RecallsInput = InferToolInput<typeof recallsInputShape>;

const recallProductSchema = z.object({
  _type: nullableString,
  designation: nullableString,
  manufacturer: nullableString,
  category: nullableString,
});

const recallSafetyInfoSchema = z.object({
  hazardDescription: nullableString,
  hazard: nullableString,
  measure: nullableString,
});

const recallRapexInfoSchema = z.object({
  hazard: nullableString,
  hazardDescription: nullableString,
  riskType: nullableString,
});

const recallDocSchema = z.object({
  _type: nullableString,
  archived: z.boolean().nullish(),
  id: z.union([z.number(), z.string()]).nullish(),
  link: nullableString,
  publishedDate: z.union([z.number().finite(), z.string()]).nullish(),
  title: nullableString,
  warning: nullableString,
  category: nullableString,
  affectedStates: z.array(z.string()).nullish(),
  product: recallProductSchema.nullish(),
  safetyInformation: recallSafetyInfoSchema.nullish(),
  rapexInformation: recallRapexInfoSchema.nullish(),
});

const recallsMergedResponseSchema = z.object({
  response: z
    .object({
      docs: z.array(recallDocSchema).nullish(),
      numFound: z.number().nullish(),
    })
    .nullish(),
});

type RecallDoc = z.infer<typeof recallDocSchema>;

const NATIONWIDE_STATE_MARKERS = new Set([
  "alle bundesländer",
  "alle bundeslaender",
  "bundesweit",
  "deutschlandweit",
  "alle",
]);

const BUNDESLAND_CODE_SET: ReadonlySet<string> = new Set(BUNDESLAND_CODES);

function normalizePublishedDate(raw: number | string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      return null;
    }
    const ms = Math.abs(raw) < 1e12 ? raw * 1000 : raw;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    return normalizePublishedDate(Number(trimmed));
  }
  const parsedMs = Date.parse(trimmed);
  return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : null;
}

function classifyRecallCategory(doc: RecallDoc): NormalizedRecallCategory {
  const categoryHints = [doc.category, doc.product?.category, doc._type, doc.product?._type]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.toLowerCase());

  if (categoryHints.some((hint) => hint.includes("kosmetik") || hint.includes("cosmetic"))) {
    return "cosmetics";
  }

  const rawType = (doc._type ?? "").toLowerCase();
  if (rawType.includes("food") || categoryHints.some((hint) => hint.includes("lebensmittel"))) {
    return "food";
  }

  if (
    rawType.includes("product") ||
    categoryHints.some(
      (hint) =>
        hint.includes("bedarf") ||
        hint.includes("spielzeug") ||
        hint.includes("tabak") ||
        hint.includes("consumer") ||
        hint.includes("rapex"),
    )
  ) {
    return "consumer_products";
  }

  return "food";
}

function normalizeAffectedStates(
  rawStates: readonly string[] | null | undefined,
): BundeslandCode[] {
  if (!rawStates || rawStates.length === 0) {
    return [];
  }

  const codes = new Set<BundeslandCode>();
  for (const rawState of rawStates) {
    const cleaned = stripHtmlToText(rawState, { singleLine: true });
    if (cleaned === undefined) {
      continue;
    }
    const lower = cleaned.toLowerCase();
    if (NATIONWIDE_STATE_MARKERS.has(lower)) {
      for (const code of BUNDESLAND_CODES) {
        codes.add(code);
      }
      continue;
    }

    const upper = cleaned.toUpperCase();
    if (BUNDESLAND_CODE_SET.has(upper)) {
      codes.add(upper as BundeslandCode);
      continue;
    }

    const fromName = resolveBundeslandCodeFromName(cleaned);
    if (fromName !== undefined) {
      codes.add(fromName);
    }
  }

  return [...codes].sort(compareCodeUnits);
}

function normalizeRecallDoc(doc: RecallDoc): NormalizedFoodRecall | undefined {
  const title = stripHtmlToText(firstText(doc.title, doc.product?.designation), {
    singleLine: true,
  });
  if (title === undefined) {
    return undefined;
  }

  const rawReason = stripHtmlToText(
    firstText(
      doc.warning,
      doc.safetyInformation?.hazardDescription,
      doc.safetyInformation?.hazard,
      doc.rapexInformation?.hazard,
      doc.rapexInformation?.hazardDescription,
      doc.rapexInformation?.riskType,
    ),
    { singleLine: true },
  );
  const reason =
    rawReason !== undefined
      ? truncatePlainText(rawReason, RECALL_MAX_REASON_CHARS).text
      : undefined;

  const manufacturer = stripHtmlToText(doc.product?.manufacturer, { singleLine: true });
  const url = firstText(doc.link);

  return omitUndefined<NormalizedFoodRecall>({
    title,
    category: classifyRecallCategory(doc),
    publishedDate: normalizePublishedDate(doc.publishedDate),
    affectedStates: normalizeAffectedStates(doc.affectedStates),
    ...(reason !== undefined ? { reason } : {}),
    ...(manufacturer !== undefined ? { manufacturer } : {}),
    ...(url !== undefined ? { url } : {}),
  });
}

function compareRecalls(a: NormalizedFoodRecall, b: NormalizedFoodRecall): number {
  const dateDiff = compareIsoTimestamps(a.publishedDate, b.publishedDate, "desc");
  if (dateDiff !== 0) {
    return dateDiff;
  }
  const titleDiff = compareCodeUnits(a.title, b.title);
  if (titleDiff !== 0) {
    return titleDiff;
  }
  return compareCodeUnits(a.url ?? "", b.url ?? "");
}

function buildRecallsRequestBody() {
  const queryBlock = {
    rows: RECALLS_UPSTREAM_ROWS,
    sort: "publishedDate desc, title asc",
    start: 0,
  };
  return {
    food: queryBlock,
    products: queryBlock,
  };
}

export const foodRecallsTool = defineTool({
  name: "de_food_recalls",
  pack: "weather",
  title: "German Food & Consumer Product Recalls",
  description:
    "Fetch official German food, cosmetics, and consumer product recalls from lebensmittelwarnung.de with optional category, federal state (Bundesland), and keyword filters.",
  source: RECALLS_SOURCE,
  inputSchema: recallsInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input: RecallsInput, ctx) {
    const response = await ctx.http.fetchJson(RECALLS_ENDPOINT_URL, {
      method: "POST",
      body: buildRecallsRequestBody(),
      headers: {
        Authorization: RECALLS_PUBLIC_CLIENT_AUTH,
      },
      schema: recallsMergedResponseSchema,
      ttlSeconds: RECALLS_TTL_SECONDS,
      cacheKey: RECALLS_CACHE_KEY,
    });

    const rawDocs = response.data.response?.docs ?? [];
    const normalized: NormalizedFoodRecall[] = [];

    for (const doc of rawDocs) {
      const item = normalizeRecallDoc(doc);
      if (item === undefined) {
        continue;
      }
      if (input.category !== "all" && item.category !== input.category) {
        continue;
      }
      if (input.state !== undefined && !item.affectedStates.includes(input.state)) {
        continue;
      }
      if (!matchesCaseInsensitive(input.query, item.title, item.reason, item.manufacturer)) {
        continue;
      }
      normalized.push(item);
    }

    normalized.sort(compareRecalls);
    const limited = normalized.slice(0, input.limit);

    const filters = omitUndefined({
      category: input.category,
      state: input.state,
      query: input.query,
    });

    return formatToolResult({
      source: RECALLS_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        filters,
        count: limited.length,
        totalMatched: normalized.length,
        recalls: limited,
      },
    });
  },
});
