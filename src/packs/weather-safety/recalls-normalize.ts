import { z } from "zod";
import {
  normalizeHttpUrl,
  stripNonVisibleHtml,
  stripSanitizedHtmlToText,
} from "../../core/text.js";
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

type RssItemTagName = "title" | "description" | "pubDate" | "link" | "guid";

const RSS_CHANNEL_REGEX = /<rss\b[^>]*>[\s\S]*?<channel\b[^>]*>([\s\S]*?)<\/channel\s*>/i;
const RSS_ITEM_REGEX = /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi;
const CDATA_BLOCK_REGEX = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const BOLD_TAG_REGEX = /<b\b[^>]*>([\s\S]*?)<\/b\s*>/gi;
const HEADER_PRECEDING_BOUNDARY_REGEX = /(?:^|(?:<br\s*\/?>|<\/?(?:p|div|li|tr)\b[^>]*>|\n))\s*$/i;
const XML_ENTITY_REGEX = /&(?:lt|gt|quot|apos|amp);/g;
const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&amp;": "&",
};

const RSS_ITEM_TAG_REGEXES: Readonly<Record<RssItemTagName, RegExp>> = {
  title: /<title(?:\s+(?:[^>]*[^/])?)?>([\s\S]*?)<\/title\s*>/i,
  description: /<description(?:\s+(?:[^>]*[^/])?)?>([\s\S]*?)<\/description\s*>/i,
  pubDate: /<pubDate(?:\s+(?:[^>]*[^/])?)?>([\s\S]*?)<\/pubDate\s*>/i,
  link: /<link(?:\s+(?:[^>]*[^/])?)?>([\s\S]*?)<\/link\s*>/i,
  guid: /<guid(?:\s+(?:[^>]*[^/])?)?>([\s\S]*?)<\/guid\s*>/i,
};

const CORE_FIELD_PREFIXES = [
  "grund der meldung",
  "hersteller",
  "produktbezeichnung",
  "betroffene bundesländer",
  "betroffene bundeslaender",
] as const;

const KNOWN_LABEL_PREFIXES = [
  ...CORE_FIELD_PREFIXES,
  "bildquelle",
  "verpackungseinheit",
  "haltbarkeit",
  "mindesthaltbarkeitsdatum",
  "los-kennzeichnung",
  "chargennummer",
  "weitere informationen",
  "vertrieb",
  "inverkehrbringer",
] as const;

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

interface ExtractedXmlTag {
  content: string;
  isCdata: boolean;
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(XML_ENTITY_REGEX, (entity) => XML_ENTITIES[entity] ?? entity);
}

function extractXmlTag(block: string, tagName: RssItemTagName): ExtractedXmlTag | undefined {
  const match = RSS_ITEM_TAG_REGEXES[tagName].exec(block);
  const raw = match?.[1];
  if (raw === undefined || raw.length === 0) {
    return undefined;
  }
  const isCdata = raw.includes("<![CDATA[");
  return {
    content: isCdata ? raw.replace(CDATA_BLOCK_REGEX, "$1") : raw,
    isCdata,
  };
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

interface DescriptionFieldHeader {
  normalizedLabel: string;
  matchIndex: number;
  valueStart: number;
}

function isFieldHeader(sanitized: string, matchIndex: number, rawLabelText: string): boolean {
  const trimmed = rawLabelText.trim();
  const normalized = trimmed.replace(/:+\s*$/, "").toLowerCase();
  if (
    trimmed.endsWith(":") &&
    CORE_FIELD_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    return true;
  }
  if (!HEADER_PRECEDING_BOUNDARY_REGEX.test(sanitized.slice(0, matchIndex))) {
    return false;
  }
  return (
    trimmed.endsWith(":") || KNOWN_LABEL_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

function collectDescriptionHeaders(sanitized: string): DescriptionFieldHeader[] {
  const headers: DescriptionFieldHeader[] = [];
  for (const match of sanitized.matchAll(BOLD_TAG_REGEX)) {
    if (match.index === undefined) {
      continue;
    }
    const labelText = stripSanitizedHtmlToText(match[1] ?? "", { singleLine: true });
    if (labelText === undefined || !isFieldHeader(sanitized, match.index, labelText)) {
      continue;
    }
    headers.push({
      normalizedLabel: labelText.replace(/:+\s*$/, "").toLowerCase(),
      matchIndex: match.index,
      valueStart: match.index + match[0].length,
    });
  }
  return headers;
}

function parseDescriptionFields(descriptionHtml: string | undefined): ParsedDescriptionFields {
  if (descriptionHtml === undefined || descriptionHtml.trim().length === 0) {
    return { affectedStates: [] };
  }

  const sanitized = stripNonVisibleHtml(descriptionHtml);
  const headers = collectDescriptionHeaders(sanitized);

  let reason: string | undefined;
  let manufacturer: string | undefined;
  let productDescription: string | undefined;
  let affectedStates: BundeslandCode[] = [];
  let hasRecognizedField = false;

  for (let i = 0; i < headers.length; i += 1) {
    const current = headers[i];
    if (current === undefined) {
      continue;
    }
    const valueEnd = headers[i + 1]?.matchIndex ?? sanitized.length;
    const valueHtml = sanitized.slice(current.valueStart, valueEnd);

    if (current.normalizedLabel.startsWith("grund der meldung")) {
      hasRecognizedField = true;
      const cleaned = stripSanitizedHtmlToText(valueHtml, { singleLine: true });
      if (cleaned !== undefined) {
        reason = truncatePlainText(cleaned, RECALL_MAX_REASON_CHARS).text;
      }
    } else if (current.normalizedLabel.startsWith("hersteller")) {
      hasRecognizedField = true;
      manufacturer = stripSanitizedHtmlToText(valueHtml, { singleLine: true });
    } else if (current.normalizedLabel.startsWith("produktbezeichnung")) {
      hasRecognizedField = true;
      productDescription = stripSanitizedHtmlToText(valueHtml, { singleLine: true });
    } else if (
      current.normalizedLabel.startsWith("betroffene bundesländer") ||
      current.normalizedLabel.startsWith("betroffene bundeslaender")
    ) {
      hasRecognizedField = true;
      const cleaned = stripSanitizedHtmlToText(valueHtml);
      if (cleaned !== undefined) {
        const tokens = cleaned.split(/[,;\n]/).map((token) => token.replace(/^\s*-\s+/, ""));
        affectedStates = normalizeAffectedStates(tokens);
      }
    }
  }

  if (!hasRecognizedField) {
    const plainReason = stripSanitizedHtmlToText(sanitized, { singleLine: true });
    return {
      ...(plainReason !== undefined
        ? { reason: truncatePlainText(plainReason, RECALL_MAX_REASON_CHARS).text }
        : {}),
      affectedStates: [],
    };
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
  const titleTag = extractXmlTag(itemXml, "title");
  const descriptionTag = extractXmlTag(itemXml, "description");
  const descriptionHtml =
    descriptionTag === undefined
      ? undefined
      : !descriptionTag.isCdata && /&lt;\/?[a-zA-Z]/.test(descriptionTag.content)
        ? decodeXmlEntities(descriptionTag.content)
        : descriptionTag.content;
  const fields = parseDescriptionFields(descriptionHtml);

  const title =
    stripHtmlToText(titleTag?.content, { singleLine: true }) ?? fields.productDescription;
  if (title === undefined) {
    return undefined;
  }

  const publishedDate = normalizeUnixTimestamp(extractXmlTag(itemXml, "pubDate")?.content);
  const url = firstText(
    normalizeUrlValue(extractXmlTag(itemXml, "link")?.content),
    normalizeUrlValue(extractXmlTag(itemXml, "guid")?.content),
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

export function createRecallsRssSchema(
  category: NormalizedRecallCategory,
): z.ZodType<NormalizedFoodRecall[], z.ZodTypeDef, unknown> {
  return z.string().transform((xml, ctx) => {
    const rssMatch = RSS_CHANNEL_REGEX.exec(xml);
    const channelXml = rssMatch?.[1];
    if (channelXml === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Expected RSS 2.0 <rss><channel> XML document.",
      });
      return z.NEVER;
    }

    const items: NormalizedFoodRecall[] = [];
    for (const match of channelXml.matchAll(RSS_ITEM_REGEX)) {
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
  });
}

export function parseRecallsRssFeed(
  xml: string,
  category: NormalizedRecallCategory,
): NormalizedFoodRecall[] {
  return createRecallsRssSchema(category).parse(xml);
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
