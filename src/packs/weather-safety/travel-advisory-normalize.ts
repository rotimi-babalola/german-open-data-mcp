import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import type { HtmlSection } from "./html.js";
import {
  compareCodeUnits,
  firstText,
  normalizeUnixTimestamp,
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
  effective?: string;
  sections?: HtmlSection[];
  detailsTruncated?: boolean;
}

export interface IndexedTravelEntry {
  advisory: NormalizedTravelAdvisory;
  englishName?: string;
  content?: string;
  countryNameLower: string;
  countryNameFolded: string;
  englishNameLower?: string;
  englishNameFolded?: string;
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
  content: nullableString,
});

export const travelWarningEnvelopeSchema = z.object({
  response: z.record(z.string(), z.unknown()).optional(),
});

type RawTravelWarningItem = z.infer<typeof travelWarningItemSchema>;

/** Folded everyday German & English aliases not directly matching official AA/Intl names. */
const INFORMAL_COUNTRY_ALIASES: ReadonlyMap<string, string> = new Map([
  ["uk", "GB"],
  ["great britain", "GB"],
  ["britain", "GB"],
  ["england", "GB"],
  ["grossbritannien", "GB"],
  ["usa", "US"],
  ["u.s.", "US"],
  ["u.s.a.", "US"],
  ["united states of america", "US"],
  ["america", "US"],
  ["amerika", "US"],
  ["uae", "AE"],
  ["vae", "AE"],
  ["suedkorea", "KR"],
  ["nordkorea", "KP"],
  ["czech republic", "CZ"],
  ["tschechische republik", "CZ"],
  ["ivory coast", "CI"],
  ["elfenbeinkueste", "CI"],
  ["turkey", "TR"],
  ["turkiye", "TR"],
  ["holland", "NL"],
  ["burma", "MM"],
]);

const MIN_PARTIAL_QUERY_LENGTH = 3;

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

  const iso3CountryCode = firstText(raw.iso3CountryCode)?.toUpperCase();
  const englishName = resolveEnglishRegionName(countryCode);
  const effective = normalizeUnixTimestamp(raw.effective) ?? undefined;

  const advisory = omitUndefined<NormalizedTravelAdvisory>({
    contentId,
    countryCode,
    iso3CountryCode,
    countryName,
    title,
    warning: Boolean(raw.warning),
    partialWarning: Boolean(raw.partialWarning),
    situationWarning: Boolean(raw.situationWarning),
    situationPartWarning: Boolean(raw.situationPartWarning),
    lastModified: normalizeUnixTimestamp(raw.lastModified),
    effective,
  });

  return {
    advisory,
    countryNameLower: countryName.toLowerCase(),
    countryNameFolded: foldLookupText(countryName),
    ...(englishName !== undefined
      ? {
          englishName,
          englishNameLower: englishName.toLowerCase(),
          englishNameFolded: foldLookupText(englishName),
        }
      : {}),
    ...(raw.content !== null && raw.content !== undefined ? { content: raw.content } : {}),
  };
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
  return entries.sort((a, b) => compareCodeUnits(a.advisory.countryCode, b.advisory.countryCode));
}

export function createTravelIndexResponseSchema(
  url: string,
): z.ZodType<IndexedTravelEntry[], z.ZodTypeDef, unknown> {
  return travelWarningEnvelopeSchema.transform((envelope) => {
    const entries = extractTravelEntries(envelope.response);
    if (entries.length === 0) {
      throw new UpstreamHttpError(
        503,
        "Auswärtiges Amt OpenData travel warning index returned no entries (the feed may be temporarily deactivated).",
        { url },
      );
    }
    return entries;
  });
}

export function createTravelDetailResponseSchema(
  contentId: string,
  url: string,
): z.ZodType<IndexedTravelEntry, z.ZodTypeDef, unknown> {
  return travelWarningEnvelopeSchema.transform((envelope) => {
    const entry = extractTravelEntries(envelope.response).find(
      (candidate) => candidate.advisory.contentId === contentId,
    );
    if (entry === undefined) {
      throw new UpstreamHttpError(
        503,
        `Auswärtiges Amt detail endpoint returned no content for contentId ${contentId}. Retry with includeDetails: false for summary warning flags.`,
        { url },
      );
    }
    return entry;
  });
}

function findNameMatches(
  entries: readonly IndexedTravelEntry[],
  needle: string,
  mode: "prefix-raw" | "prefix-folded" | "includes-raw" | "includes-folded",
): IndexedTravelEntry[] {
  const isPrefix = mode === "prefix-raw" || mode === "prefix-folded";
  const isFolded = mode === "prefix-folded" || mode === "includes-folded";
  const matchesText = (name: string | undefined): boolean =>
    name !== undefined && (isPrefix ? name.startsWith(needle) : name.includes(needle));

  return entries.filter((entry) =>
    isFolded
      ? matchesText(entry.countryNameFolded) || matchesText(entry.englishNameFolded)
      : matchesText(entry.countryNameLower) || matchesText(entry.englishNameLower),
  );
}

export function resolveCountryEntry(
  entries: readonly IndexedTravelEntry[],
  query: string,
): { match?: IndexedTravelEntry; candidates: IndexedTravelEntry[] } {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const folded = foldLookupText(trimmed);
  const upper = trimmed.toUpperCase();
  const aliasedIso2 = INFORMAL_COUNTRY_ALIASES.get(folded);

  const exactMatch =
    (/^[A-Z]{2}$/.test(upper)
      ? entries.find((entry) => entry.advisory.countryCode === upper)
      : undefined) ??
    (/^[A-Z]{3}$/.test(upper)
      ? entries.find((entry) => entry.advisory.iso3CountryCode === upper)
      : undefined) ??
    entries.find((entry) => entry.countryNameLower === lower) ??
    entries.find((entry) => entry.countryNameFolded === folded) ??
    entries.find((entry) => entry.englishNameLower === lower) ??
    (aliasedIso2 !== undefined
      ? entries.find((entry) => entry.advisory.countryCode === aliasedIso2)
      : undefined) ??
    entries.find((entry) => entry.englishNameFolded === folded);

  if (exactMatch !== undefined) {
    return { match: exactMatch, candidates: [] };
  }

  if (trimmed.length < MIN_PARTIAL_QUERY_LENGTH) {
    return { candidates: [] };
  }

  const partialChecks = [
    ["prefix-raw", lower],
    ["prefix-folded", folded],
    ["includes-raw", lower],
    ["includes-folded", folded],
  ] as const;

  let partials: IndexedTravelEntry[] = [];
  for (const [mode, needle] of partialChecks) {
    const found = findNameMatches(entries, needle, mode);
    if (found.length > 0) {
      partials = found;
      break;
    }
  }

  if (partials.length === 1) {
    return { match: partials[0], candidates: [] };
  }

  return { candidates: partials.slice(0, 5) };
}

export function toPublicAdvisory(
  entry: IndexedTravelEntry,
  details?: { sections: HtmlSection[]; truncated: boolean },
): NormalizedTravelAdvisory {
  return details !== undefined
    ? { ...entry.advisory, sections: details.sections, detailsTruncated: details.truncated }
    : entry.advisory;
}
