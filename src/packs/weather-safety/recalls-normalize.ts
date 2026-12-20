import { z } from "zod";
import { normalizeHttpUrl, stripNonVisibleHtml } from "../../core/text.js";
import {
  BUNDESLAND_CODES,
  BundeslandCode,
  resolveBundeslandCodeFromName,
} from "../geo-calendar/index.js";
import { decodeHtmlEntities, stripHtmlToText, truncatePlainText } from "./html.js";
import {
  compareCodeUnits,
  compareIsoTimestamps,
  firstText,
  normalizeUnixTimestamp,
  omitUndefined,
} from "./shared.js";

export const RECALLS_SOURCE = "lebensmittelwarnung.de";
export const RECALLS_ENDPOINT_URL =
  "https://www.lebensmittelwarnung.de/___LMW-Redaktion/RSSNewsfeed/Functions/RssFeeds/rssnewsfeed_Alle_DE.xml";
export const RECALLS_TTL_SECONDS = 900;
const RECALL_MAX_REASON_CHARS = 500;

export const RECALL_CATEGORIES = ["food", "cosmetics", "consumer_products", "all"] as const;
export type RecallCategoryFilter = (typeof RECALL_CATEGORIES)[number];
export type NormalizedRecallCategory = Exclude<RecallCategoryFilter, "all">;

export type RecallUpstreamFeedType =
  | "lebensmittel"
  | "kosmetischemittel"
  | "bedarfsgegenstaende"
  | "babyundkinderprodukte"
  | "mittelzumtaetowieren";

export interface RecallFeedSpec {
  readonly type: RecallUpstreamFeedType;
  readonly category: NormalizedRecallCategory;
}

export const RECALL_FEED_SPECS: readonly RecallFeedSpec[] = Object.freeze([
  { type: "lebensmittel", category: "food" },
  { type: "kosmetischemittel", category: "cosmetics" },
  { type: "bedarfsgegenstaende", category: "consumer_products" },
  { type: "babyundkinderprodukte", category: "consumer_products" },
  { type: "mittelzumtaetowieren", category: "consumer_products" },
]);

export interface NormalizedFoodRecall {
  title: string;
  category: NormalizedRecallCategory;
  publishedDate: string | null;
  affectedStates: BundeslandCode[];
  reason?: string;
  manufacturer?: string;
  url?: string;
}

const rssFeedEnvelopeSchema = z.object({
  channelXml: z.string(),
});

const NATIONWIDE_STATE_MARKERS = new Set([
  "alle bundesländer",
  "alle bundeslaender",
  "bundesweit",
  "deutschlandweit",
  "alle",
]);

const ALL_BUNDESLAND_CODES_SORTED: readonly BundeslandCode[] = [...BUNDESLAND_CODES].sort(
  compareCodeUnits,
);

export function selectRecallFeeds(category: RecallCategoryFilter): readonly RecallFeedSpec[] {
  if (category === "all") {
    return RECALL_FEED_SPECS;
  }
  return RECALL_FEED_SPECS.filter((feed) => feed.category === category);
}

export function buildRecallFeedUrl(type: RecallUpstreamFeedType): string {
  const url = new URL(RECALLS_ENDPOINT_URL);
  url.searchParams.set("type", type);
  return url.toString();
}

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function extractXmlTagContent(block: string, tagName: string): string | undefined {
  const match = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}\\s*>`, "i").exec(block);
  if (!match?.[1]) {
    return undefined;
  }
  return unwrapCdata(match[1]);
}

function normalizeUrlValue(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return normalizeHttpUrl(decodeHtmlEntities(raw.trim()));
}

export function normalizeAffectedStates(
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
    if (NATIONWIDE_STATE_MARKERS.has(cleaned.toLowerCase())) {
      return [...ALL_BUNDESLAND_CODES_SORTED];
    }

    const parsedCode = BundeslandCode.safeParse(cleaned.toUpperCase());
    if (parsedCode.success) {
      codes.add(parsedCode.data);
      continue;
    }

    const fromName = resolveBundeslandCodeFromName(cleaned);
    if (fromName !== undefined) {
      codes.add(fromName);
    }
  }

  return [...codes].sort(compareCodeUnits);
}

interface ParsedDescriptionFields {
  reason?: string;
  manufacturer?: string;
  productDescription?: string;
  affectedStates: BundeslandCode[];
}

function parseDescriptionFields(descriptionHtml: string | undefined): ParsedDescriptionFields {
  if (descriptionHtml === undefined || descriptionHtml.trim().length === 0) {
    return { affectedStates: [] };
  }

  const sanitized = stripNonVisibleHtml(descriptionHtml);
  const labelRegex = /<b\b[^>]*>([\s\S]*?)<\/b\s*>/gi;
  const matches = [...sanitized.matchAll(labelRegex)];

  if (matches.length === 0) {
    const plainReason = stripHtmlToText(sanitized, { singleLine: true });
    return {
      ...(plainReason !== undefined
        ? { reason: truncatePlainText(plainReason, RECALL_MAX_REASON_CHARS).text }
        : {}),
      affectedStates: [],
    };
  }

  let reason: string | undefined;
  let manufacturer: string | undefined;
  let productDescription: string | undefined;
  let affectedStates: BundeslandCode[] = [];

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    if (!current || current.index === undefined) {
      continue;
    }

    const labelText = stripHtmlToText(current[1] ?? "", { singleLine: true });
    if (labelText === undefined) {
      continue;
    }
    const normalizedLabel = labelText.replace(/:+\s*$/, "").toLowerCase();
    const valueStart = current.index + current[0].length;
    const valueEnd = matches[i + 1]?.index ?? sanitized.length;
    const valueHtml = sanitized.slice(valueStart, valueEnd);

    if (normalizedLabel.startsWith("grund der meldung")) {
      const cleaned = stripHtmlToText(valueHtml, { singleLine: true });
      if (cleaned !== undefined) {
        reason = truncatePlainText(cleaned, RECALL_MAX_REASON_CHARS).text;
      }
    } else if (normalizedLabel.startsWith("hersteller")) {
      manufacturer = stripHtmlToText(valueHtml, { singleLine: true });
    } else if (normalizedLabel.startsWith("produktbezeichnung")) {
      productDescription = stripHtmlToText(valueHtml, { singleLine: true });
    } else if (
      normalizedLabel.startsWith("betroffene bundesländer") ||
      normalizedLabel.startsWith("betroffene bundeslaender")
    ) {
      const cleaned = stripHtmlToText(valueHtml, { singleLine: true });
      if (cleaned !== undefined) {
        affectedStates = normalizeAffectedStates(cleaned.split(/[,;]/));
      }
    }
  }

  return omitUndefined<ParsedDescriptionFields>({
    reason,
    manufacturer,
    productDescription,
    affectedStates,
  });
}

function parseRssItem(
  itemXml: string,
  category: NormalizedRecallCategory,
): NormalizedFoodRecall | undefined {
  const rawTitle = extractXmlTagContent(itemXml, "title");
  const rawDescription = extractXmlTagContent(itemXml, "description");
  const fields = parseDescriptionFields(rawDescription);

  const title = stripHtmlToText(rawTitle, { singleLine: true }) ?? fields.productDescription;
  if (title === undefined) {
    return undefined;
  }

  const rawPubDate = extractXmlTagContent(itemXml, "pubDate");
  const publishedDate = normalizeUnixTimestamp(rawPubDate);
  const url = firstText(
    normalizeUrlValue(extractXmlTagContent(itemXml, "link")),
    normalizeUrlValue(extractXmlTagContent(itemXml, "guid")),
  );

  return omitUndefined<NormalizedFoodRecall>({
    title,
    category,
    publishedDate,
    affectedStates: fields.affectedStates,
    reason: fields.reason,
    manufacturer: fields.manufacturer,
    url,
  });
}

export function parseRecallsRssFeed(
  xml: string,
  category: NormalizedRecallCategory,
): NormalizedFoodRecall[] {
  const rssMatch = /<rss\b[^>]*>[\s\S]*?<channel\b[^>]*>([\s\S]*?)<\/channel\s*>/i.exec(xml);
  const validated = rssFeedEnvelopeSchema.parse(rssMatch ? { channelXml: rssMatch[1] } : null);

  const items: NormalizedFoodRecall[] = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi;
  for (const match of validated.channelXml.matchAll(itemRegex)) {
    const itemBody = match[1];
    if (itemBody === undefined) {
      continue;
    }
    const parsed = parseRssItem(itemBody, category);
    if (parsed !== undefined) {
      items.push(parsed);
    }
  }

  return items;
}

export function recallDedupeKey(recall: NormalizedFoodRecall): string {
  if (recall.url !== undefined && recall.url.length > 0) {
    return `url:${recall.url}`;
  }
  return `fallback:${recall.title.toLowerCase()}|${recall.publishedDate ?? ""}`;
}

export function compareRecalls(a: NormalizedFoodRecall, b: NormalizedFoodRecall): number {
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
