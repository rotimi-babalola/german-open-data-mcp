import { z } from "zod";
import { normalizeHttpUrl, stripHtmlToText } from "../../core/text.js";
import type { BundeslandCode } from "../geo-calendar/index.js";

export const TAGESSCHAU_MODES = ["homepage", "news", "search"] as const;
export type TagesschauMode = (typeof TAGESSCHAU_MODES)[number];

export const TAGESSCHAU_RESSORTS = ["inland", "ausland", "wirtschaft", "wissen", "sport"] as const;
export type TagesschauRessort = (typeof TAGESSCHAU_RESSORTS)[number];

export const TAGESSCHAU_REGION_NAMES = {
  1: "Baden-Württemberg",
  2: "Bayern",
  3: "Berlin",
  4: "Brandenburg",
  5: "Bremen",
  6: "Hamburg",
  7: "Hessen",
  8: "Mecklenburg-Vorpommern",
  9: "Niedersachsen",
  10: "Nordrhein-Westfalen",
  11: "Rheinland-Pfalz",
  12: "Saarland",
  13: "Sachsen",
  14: "Sachsen-Anhalt",
  15: "Schleswig-Holstein",
  16: "Thüringen",
} as const;

export type TagesschauRegionId = keyof typeof TAGESSCHAU_REGION_NAMES;

export const BUNDESLAND_TO_TAGESSCHAU_REGION_ID: Readonly<
  Record<BundeslandCode, TagesschauRegionId>
> = Object.freeze({
  BW: 1,
  BY: 2,
  BE: 3,
  BB: 4,
  HB: 5,
  HH: 6,
  HE: 7,
  MV: 8,
  NI: 9,
  NW: 10,
  RP: 11,
  SL: 12,
  SN: 13,
  ST: 14,
  SH: 15,
  TH: 16,
});

export function resolveTagesschauRegionId(code: BundeslandCode): TagesschauRegionId {
  return BUNDESLAND_TO_TAGESSCHAU_REGION_ID[code];
}

export function isTagesschauRegionId(value: unknown): value is TagesschauRegionId {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 16;
}

export interface NormalizedNewsItem {
  title: string;
  topline?: string;
  firstSentence?: string;
  date: string;
  ressort: string;
  tags: string[];
  shareUrl: string;
  breakingNews?: true;
}

export interface NewsResponseData {
  mode: TagesschauMode;
  query?: string;
  ressort?: TagesschauRessort;
  regionId?: TagesschauRegionId;
  regionName?: string;
  totalAvailable: number;
  count: number;
  items: NormalizedNewsItem[];
}

const rawTagEntrySchema = z
  .union([
    z.string(),
    z.object({
      tag: z.string().nullish(),
    }),
  ])
  .nullish();

export const rawTagesschauItemSchema = z.object({
  sophoraId: z.string().nullish(),
  title: z.string().nullish(),
  topline: z.string().nullish(),
  firstSentence: z.string().nullish(),
  date: z.string().nullish(),
  ressort: z.string().nullish(),
  tags: z.array(rawTagEntrySchema).nullish(),
  shareURL: z.string().nullish(),
  shareUrl: z.string().nullish(),
  detailsweb: z.string().nullish(),
  breakingNews: z.boolean().nullish(),
  regionId: z.number().nullish(),
  regionIds: z.array(z.number()).nullish(),
});

export type RawTagesschauItem = z.infer<typeof rawTagesschauItemSchema>;

export const tagesschauFeedResponseSchema = z
  .object({
    news: z.array(rawTagesschauItemSchema).nullish(),
    regional: z.array(rawTagesschauItemSchema).nullish(),
  })
  .refine(
    (payload) => Array.isArray(payload.news) || Array.isArray(payload.regional),
    "Expected Tagesschau feed payload to contain a 'news' or 'regional' array.",
  );

export type TagesschauFeedResponse = z.infer<typeof tagesschauFeedResponseSchema>;

export const tagesschauSearchResponseSchema = z.object({
  searchResults: z.array(rawTagesschauItemSchema),
  totalItemCount: z.number().int().nonnegative().nullish(),
});

export type TagesschauSearchResponse = z.infer<typeof tagesschauSearchResponseSchema>;

export interface NormalizeTagesschauOptions {
  regionalItems?: readonly RawTagesschauItem[];
  requestedRegionId?: TagesschauRegionId;
  requestedRessort?: TagesschauRessort;
}

export function resolveTagesschauRegionName(regionId: TagesschauRegionId): string {
  return TAGESSCHAU_REGION_NAMES[regionId];
}

function resolveShareUrl(raw: RawTagesschauItem): string | undefined {
  return (
    normalizeHttpUrl(raw.shareURL) ??
    normalizeHttpUrl(raw.shareUrl) ??
    normalizeHttpUrl(raw.detailsweb)
  );
}

function normalizeTags(rawTags: RawTagesschauItem["tags"]): string[] {
  if (!Array.isArray(rawTags) || rawTags.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of rawTags) {
    if (entry === null || entry === undefined) {
      continue;
    }
    const text = stripHtmlToText(typeof entry === "string" ? entry : entry.tag, {
      singleLine: true,
    });
    if (text !== undefined && !seen.has(text)) {
      seen.add(text);
      result.push(text);
    }
  }
  return result;
}

function normalizeRessort(
  rawRessort: string | null | undefined,
  fromRegional: boolean,
  itemRegions: readonly TagesschauRegionId[],
): string {
  const cleaned = rawRessort?.trim().toLowerCase();
  if (cleaned !== undefined && cleaned.length > 0) {
    return cleaned;
  }
  return fromRegional || itemRegions.length > 0 ? "regional" : "unknown";
}

function extractItemRegionIds(raw: RawTagesschauItem): TagesschauRegionId[] {
  const ids = new Set<TagesschauRegionId>();
  for (const candidate of [raw.regionId, ...(raw.regionIds ?? [])]) {
    if (isTagesschauRegionId(candidate)) {
      ids.add(candidate);
    }
  }
  return [...ids];
}

function matchesNewsFilters(
  itemRegions: readonly TagesschauRegionId[],
  normalizedRessort: string,
  requestedRegionId: TagesschauRegionId | undefined,
  requestedRessort: TagesschauRessort | undefined,
): boolean {
  // Tagesschau's /news/ endpoint may prioritize ressort over regions when both are supplied,
  // so enforce both dimensions client-side.
  if (requestedRegionId !== undefined && requestedRessort !== undefined) {
    return itemRegions.includes(requestedRegionId) && normalizedRessort === requestedRessort;
  }

  // On regions-only queries, retain items without state region metadata while excluding
  // items explicitly tagged exclusively for a different Bundesland.
  if (requestedRegionId !== undefined && itemRegions.length > 0) {
    return itemRegions.includes(requestedRegionId);
  }

  return true;
}

export function normalizeTagesschauItems(
  primaryItems: readonly RawTagesschauItem[],
  options: NormalizeTagesschauOptions = {},
): NormalizedNewsItem[] {
  const seenSophoraIds = new Set<string>();
  const seenShareUrls = new Set<string>();
  const seenTitleDates = new Set<string>();
  const items: NormalizedNewsItem[] = [];

  const itemGroups: ReadonlyArray<readonly [readonly RawTagesschauItem[], boolean]> = [
    [primaryItems, false],
    ...(options.regionalItems !== undefined ? [[options.regionalItems, true] as const] : []),
  ];

  for (const [group, fromRegional] of itemGroups) {
    for (const raw of group) {
      const title = stripHtmlToText(raw.title, { singleLine: true });
      const shareUrl = resolveShareUrl(raw);
      if (title === undefined || shareUrl === undefined) {
        continue;
      }

      const sophoraId = raw.sophoraId?.trim();
      const hasSophoraId = sophoraId !== undefined && sophoraId.length > 0;
      const date = raw.date?.trim() ?? "";
      const titleDateKey = date.length > 0 ? `${title.toLowerCase()}\0${date}` : undefined;

      if (
        (hasSophoraId && seenSophoraIds.has(sophoraId)) ||
        seenShareUrls.has(shareUrl) ||
        (titleDateKey !== undefined && seenTitleDates.has(titleDateKey))
      ) {
        continue;
      }

      const itemRegions = extractItemRegionIds(raw);
      const ressort = normalizeRessort(raw.ressort, fromRegional, itemRegions);
      if (
        !matchesNewsFilters(
          itemRegions,
          ressort,
          options.requestedRegionId,
          options.requestedRessort,
        )
      ) {
        continue;
      }

      if (hasSophoraId) {
        seenSophoraIds.add(sophoraId);
      }
      seenShareUrls.add(shareUrl);
      if (titleDateKey !== undefined) {
        seenTitleDates.add(titleDateKey);
      }

      const topline = stripHtmlToText(raw.topline, { singleLine: true });
      const firstSentence = stripHtmlToText(raw.firstSentence, { singleLine: true });
      const tags = normalizeTags(raw.tags);

      items.push({
        title,
        ...(topline !== undefined ? { topline } : {}),
        ...(firstSentence !== undefined ? { firstSentence } : {}),
        date,
        ressort,
        tags,
        shareUrl,
        ...(raw.breakingNews === true ? { breakingNews: true as const } : {}),
      });
    }
  }

  return items;
}
