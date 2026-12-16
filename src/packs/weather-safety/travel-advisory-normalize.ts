import { z } from "zod";
import { stripHtmlToText, type HtmlSection } from "./html.js";
import {
  compareCodeUnits,
  firstText,
  nullableFiniteNumber,
  nullableString,
  omitUndefined,
} from "./shared.js";

export interface NormalizedTravelAdvisory {
  contentId: string;
  countryCode: string;
  iso3CountryCode?: string;
  countryName: string;
  title: string;
  warning: boolean;
  partialWarning: boolean;
  situationWarning: boolean;
  situationPartWarning: boolean;
  lastModified: string | null;
  effective?: string | null;
  lastChanges?: string;
  sections?: HtmlSection[];
  detailsTruncated?: boolean;
}

export interface IndexedTravelEntry {
  contentId: string;
  countryCode: string;
  iso3CountryCode?: string;
  countryName: string;
  englishName?: string;
  title: string;
  warning: boolean;
  partialWarning: boolean;
  situationWarning: boolean;
  situationPartWarning: boolean;
  lastModified: string | null;
  effective?: string | null;
  lastChanges?: string;
  content?: string;
}

const travelWarningItemSchema = z.object({
  lastModified: nullableFiniteNumber,
  effective: nullableFiniteNumber,
  title: nullableString,
  countryCode: nullableString,
  CountryCode: nullableString,
  iso3CountryCode: nullableString,
  countryName: nullableString,
  CountryName: nullableString,
  warning: z.boolean().nullish(),
  partialWarning: z.boolean().nullish(),
  situationWarning: z.boolean().nullish(),
  situationPartWarning: z.boolean().nullish(),
  lastChanges: nullableString,
  content: nullableString,
});

export const travelWarningEnvelopeSchema = z.object({
  response: z.record(z.string(), z.unknown()).optional(),
  contentList: z.array(z.string()).optional(),
});

type RawTravelWarningItem = z.infer<typeof travelWarningItemSchema>;

const INFORMAL_COUNTRY_ALIASES: ReadonlyMap<string, string> = new Map([
  ["uk", "GB"],
  ["great britain", "GB"],
  ["britain", "GB"],
  ["england", "GB"],
  ["usa", "US"],
  ["u.s.", "US"],
  ["u.s.a.", "US"],
  ["united states of america", "US"],
  ["america", "US"],
  ["uae", "AE"],
  ["south korea", "KR"],
  ["north korea", "KP"],
  ["czech republic", "CZ"],
  ["ivory coast", "CI"],
  ["russia", "RU"],
  ["turkey", "TR"],
  ["turkiye", "TR"],
  ["tuerkiye", "TR"],
  ["türkiye", "TR"],
  ["holland", "NL"],
]);

const ENGLISH_REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

function resolveEnglishRegionName(countryCode: string): string | undefined {
  if (!/^[A-Z]{2}$/.test(countryCode)) {
    return undefined;
  }
  try {
    const resolved = ENGLISH_REGION_NAMES.of(countryCode);
    return resolved !== undefined && resolved.toUpperCase() !== countryCode ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function normalizeUnixTimestamp(raw: number | null | undefined): string | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) {
    return null;
  }
  const ms = Math.abs(raw) < 1e12 ? raw * 1000 : raw;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function foldLookupText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function parseEntry(contentId: string, raw: RawTravelWarningItem): IndexedTravelEntry | undefined {
  const countryCode = firstText(raw.countryCode, raw.CountryCode)?.toUpperCase();
  const countryName = firstText(raw.countryName, raw.CountryName);
  const title = firstText(raw.title) ?? countryName;
  if (countryCode === undefined || countryName === undefined || title === undefined) {
    return undefined;
  }

  const iso3 = firstText(raw.iso3CountryCode)?.toUpperCase();
  const englishName = resolveEnglishRegionName(countryCode);
  const effective = normalizeUnixTimestamp(raw.effective);
  const lastChanges = stripHtmlToText(raw.lastChanges, { singleLine: true });

  return omitUndefined<IndexedTravelEntry>({
    contentId,
    countryCode,
    ...(iso3 !== undefined ? { iso3CountryCode: iso3 } : {}),
    countryName,
    ...(englishName !== undefined ? { englishName } : {}),
    title,
    warning: Boolean(raw.warning),
    partialWarning: Boolean(raw.partialWarning),
    situationWarning: Boolean(raw.situationWarning),
    situationPartWarning: Boolean(raw.situationPartWarning),
    lastModified: normalizeUnixTimestamp(raw.lastModified),
    ...(effective !== null ? { effective } : {}),
    ...(lastChanges !== undefined ? { lastChanges } : {}),
    ...(raw.content !== null && raw.content !== undefined ? { content: raw.content } : {}),
  });
}

export function extractTravelEntries(
  responseMap: Record<string, unknown> | undefined,
): IndexedTravelEntry[] {
  if (responseMap === undefined) {
    return [];
  }
  const entries: IndexedTravelEntry[] = [];
  for (const [key, value] of Object.entries(responseMap)) {
    if (!/^\d+$/.test(key) || value === null || typeof value !== "object" || Array.isArray(value)) {
      continue;
    }
    const parsed = travelWarningItemSchema.safeParse(value);
    if (!parsed.success) {
      continue;
    }
    const entry = parseEntry(key, parsed.data);
    if (entry !== undefined) {
      entries.push(entry);
    }
  }
  return entries.sort((a, b) => compareCodeUnits(a.countryCode, b.countryCode));
}

export function resolveCountryEntry(
  entries: readonly IndexedTravelEntry[],
  query: string,
): { match?: IndexedTravelEntry; candidates: IndexedTravelEntry[] } {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const folded = foldLookupText(trimmed);
  const upper = trimmed.toUpperCase();

  // 1. Exact ISO-2 code, then informal alias mapping to ISO-2 (e.g. "UK" -> "GB", "USA" -> "US")
  if (/^[A-Z]{2}$/.test(upper)) {
    const exactIso2 = entries.find((entry) => entry.countryCode === upper);
    if (exactIso2 !== undefined) {
      return { match: exactIso2, candidates: [] };
    }
  }
  const aliasedIso2 = INFORMAL_COUNTRY_ALIASES.get(lower) ?? INFORMAL_COUNTRY_ALIASES.get(folded);
  if (aliasedIso2 !== undefined) {
    const exactAlias = entries.find((entry) => entry.countryCode === aliasedIso2);
    if (exactAlias !== undefined) {
      return { match: exactAlias, candidates: [] };
    }
  }

  // 2. Exact ISO-3 code
  if (/^[A-Z]{3}$/.test(upper)) {
    const exactIso3 = entries.find((entry) => entry.iso3CountryCode === upper);
    if (exactIso3 !== undefined) {
      return { match: exactIso3, candidates: [] };
    }
  }

  // 3. Exact German or English country name (case-insensitive, then folded)
  const exactName = entries.find(
    (entry) =>
      entry.countryName.toLowerCase() === lower ||
      entry.englishName?.toLowerCase() === lower ||
      foldLookupText(entry.countryName) === folded ||
      (entry.englishName !== undefined && foldLookupText(entry.englishName) === folded),
  );
  if (exactName !== undefined) {
    return { match: exactName, candidates: [] };
  }

  // 4. Prefix / substring match across German name, English name, or title
  const partialMatches = entries.filter((entry) => {
    const fields = [entry.countryName, entry.englishName, entry.title].filter(
      (field): field is string => field !== undefined,
    );
    return fields.some(
      (field) => field.toLowerCase().includes(lower) || foldLookupText(field).includes(folded),
    );
  });

  if (partialMatches.length === 1) {
    return { match: partialMatches[0], candidates: [] };
  }

  return { candidates: partialMatches.slice(0, 5) };
}

export function toPublicAdvisory(
  entry: IndexedTravelEntry,
  details?: { sections: HtmlSection[]; truncated: boolean; lastChanges?: string },
): NormalizedTravelAdvisory {
  const lastChanges = details?.lastChanges ?? entry.lastChanges;
  return omitUndefined<NormalizedTravelAdvisory>({
    contentId: entry.contentId,
    countryCode: entry.countryCode,
    ...(entry.iso3CountryCode !== undefined ? { iso3CountryCode: entry.iso3CountryCode } : {}),
    countryName: entry.countryName,
    title: entry.title,
    warning: entry.warning,
    partialWarning: entry.partialWarning,
    situationWarning: entry.situationWarning,
    situationPartWarning: entry.situationPartWarning,
    lastModified: entry.lastModified,
    ...(entry.effective !== undefined ? { effective: entry.effective } : {}),
    ...(lastChanges !== undefined ? { lastChanges } : {}),
    ...(details !== undefined
      ? { sections: details.sections, detailsTruncated: details.truncated }
      : {}),
  });
}
