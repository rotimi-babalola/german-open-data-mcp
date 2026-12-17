import { z } from "zod";
import { compareCodeUnits, stripHtmlToText, truncatePlainText } from "../../core/text.js";

export const AUTOBAHN_SERVICES = [
  "roadworks",
  "closure",
  "warning",
  "webcam",
  "parking",
  "ev_charging",
] as const;
export type AutobahnService = (typeof AUTOBAHN_SERVICES)[number];

export interface AutobahnCoordinates {
  lat: number;
  lon: number;
}

export interface NormalizedAutobahnItem {
  id: string;
  service: AutobahnService;
  title: string;
  subtitle?: string;
  description?: string;
  coordinates: AutobahnCoordinates | null;
  isBlocked?: boolean;
  future?: boolean;
  startTimestamp?: string;
  displayType?: string;
  operator?: string;
  imageUrl?: string;
  linkUrl?: string;
  features?: string[];
}

const MAX_DESCRIPTION_CHARS = 450;
const ROAD_ID_INPUT_REGEX = /^[aA][\s_-]*([1-9]\d{0,2})([a-zA-Z])?$/;
const ROAD_ID_SORT_REGEX = /^A(\d+)([a-zA-Z]*)$/;
const NUMBER_LITERAL_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const DIVIDER_LINE_REGEX = /^[-\s_=*~•]+$/;

const rawCoordinateSchema = z
  .object({
    lat: z.union([z.number(), z.string()]).nullish(),
    long: z.union([z.number(), z.string()]).nullish(),
  })
  .nullish();

const rawParkingFeatureIconSchema = z.object({
  description: z.string().nullish(),
});

export const rawAutobahnItemSchema = z.object({
  identifier: z.string().nullish(),
  title: z.string().nullish(),
  subtitle: z.string().nullish(),
  description: z.union([z.array(z.string().nullish()), z.string()]).nullish(),
  coordinate: rawCoordinateSchema,
  point: z.string().nullish(),
  isBlocked: z.union([z.boolean(), z.string()]).nullish(),
  future: z.boolean().nullish(),
  startTimestamp: z.string().nullish(),
  display_type: z.string().nullish(),
  operator: z.string().nullish(),
  imageurl: z.string().nullish(),
  linkurl: z.string().nullish(),
  lorryParkingFeatureIcons: z.array(rawParkingFeatureIconSchema).nullish(),
});

export type RawAutobahnItem = z.infer<typeof rawAutobahnItemSchema>;

export const autobahnRoadsResponseSchema = z.object({
  roads: z.array(z.string()),
});

export function createAutobahnServiceResponseSchema(
  envelopeKey: string,
): z.ZodType<RawAutobahnItem[], z.ZodTypeDef, unknown> {
  const envelopeSchema = z.object({
    [envelopeKey]: z.array(rawAutobahnItemSchema).nullable(),
  });
  const emptySchema = z.object({}).strict();
  return z.union([envelopeSchema, emptySchema]).transform((record) => {
    if (envelopeKey in record) {
      return (record as Record<string, RawAutobahnItem[] | null>)[envelopeKey] ?? [];
    }
    return [];
  });
}

export function normalizeRoadId(raw: string): string | undefined {
  const match = ROAD_ID_INPUT_REGEX.exec(raw.trim());
  const digits = match?.[1];
  if (digits === undefined) {
    return undefined;
  }
  const suffix = match?.[2];
  return `A${digits}${suffix ? suffix.toLowerCase() : ""}`;
}

export function compareRoadIds(a: string, b: string): number {
  const matchA = ROAD_ID_SORT_REGEX.exec(a);
  const matchB = ROAD_ID_SORT_REGEX.exec(b);
  if (matchA?.[1] && matchB?.[1]) {
    const numDiff = Number(matchA[1]) - Number(matchB[1]);
    return numDiff !== 0 ? numDiff : compareCodeUnits(matchA[2] ?? "", matchB[2] ?? "");
  }
  if (matchA?.[1]) {
    return -1;
  }
  if (matchB?.[1]) {
    return 1;
  }
  return compareCodeUnits(a, b);
}

export function normalizeRoadList(rawRoads: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of rawRoads) {
    const normalized = normalizeRoadId(raw);
    if (normalized !== undefined) {
      unique.add(normalized);
    }
  }
  return [...unique].sort(compareRoadIds);
}

function parseCoordinateNumber(raw: number | string | null | undefined): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  const normalized = raw.trim().replace(",", ".");
  if (normalized.length === 0 || !NUMBER_LITERAL_REGEX.test(normalized)) {
    return undefined;
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : undefined;
}

function toValidCoordinates(
  lat: number | undefined,
  lon: number | undefined,
): AutobahnCoordinates | null {
  if (lat === undefined || lon === undefined) {
    return null;
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || (lat === 0 && lon === 0)) {
    return null;
  }
  return { lat, lon };
}

function isGermanCorridor(lat: number, lon: number): boolean {
  return lat >= 45 && lat <= 57 && lon >= 4 && lon <= 17;
}

export function normalizeCoordinates(
  coordinate: RawAutobahnItem["coordinate"],
  point: string | null | undefined,
): AutobahnCoordinates | null {
  const fromCoord = toValidCoordinates(
    parseCoordinateNumber(coordinate?.lat),
    parseCoordinateNumber(coordinate?.long),
  );
  if (fromCoord !== null) {
    return fromCoord;
  }
  if (typeof point !== "string") {
    return null;
  }
  const parts = point.split(",");
  if (parts.length !== 2) {
    return null;
  }
  const first = parseCoordinateNumber(parts[0]);
  const second = parseCoordinateNumber(parts[1]);
  if (first === undefined || second === undefined) {
    return null;
  }
  // Live verkehr.autobahn.de uses "lat,long" on traffic events and "lon,lat" on EV chargers.
  if (isGermanCorridor(first, second)) {
    return { lat: first, lon: second };
  }
  if (isGermanCorridor(second, first)) {
    return { lat: second, lon: first };
  }
  return null;
}

function normalizeIsBlocked(raw: boolean | string | null | undefined): boolean | undefined {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true") {
      return true;
    }
    if (lower === "false") {
      return false;
    }
  }
  return undefined;
}

function cleanSingleLine(raw: string | null | undefined): string | undefined {
  return stripHtmlToText(raw, { singleLine: true });
}

function normalizeHttpUrl(raw: string | null | undefined): string | undefined {
  const clean = cleanSingleLine(raw);
  if (clean === undefined) {
    return undefined;
  }
  try {
    const parsed = new URL(clean);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? clean : undefined;
  } catch {
    return undefined;
  }
}

function normalizeDescription(
  raw: ReadonlyArray<string | null | undefined> | string | null | undefined,
): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const entries = typeof raw === "string" ? [raw] : raw;
  const lines: string[] = [];
  for (const entry of entries) {
    const plain = stripHtmlToText(entry);
    if (plain === undefined) {
      continue;
    }
    for (const part of plain.split("\n")) {
      const clean = part.trim();
      if (clean.length > 0 && !DIVIDER_LINE_REGEX.test(clean)) {
        lines.push(clean);
      }
    }
  }
  return lines.length > 0
    ? truncatePlainText(lines.join("\n"), MAX_DESCRIPTION_CHARS).text
    : undefined;
}

function extractParkingFeatures(
  icons: RawAutobahnItem["lorryParkingFeatureIcons"],
): string[] | undefined {
  if (!icons || icons.length === 0) {
    return undefined;
  }
  const unique = new Set<string>();
  for (const icon of icons) {
    const label = cleanSingleLine(icon.description);
    if (label !== undefined) {
      unique.add(label);
    }
  }
  return unique.size > 0 ? [...unique] : undefined;
}

function extractWebcamFields(
  raw: RawAutobahnItem,
): Pick<NormalizedAutobahnItem, "operator" | "imageUrl" | "linkUrl"> {
  const operator = cleanSingleLine(raw.operator);
  const imageUrl = normalizeHttpUrl(raw.imageurl);
  const linkUrl = normalizeHttpUrl(raw.linkurl);
  return {
    ...(operator !== undefined ? { operator } : {}),
    ...(imageUrl !== undefined ? { imageUrl } : {}),
    ...(linkUrl !== undefined ? { linkUrl } : {}),
  };
}

export function normalizeAutobahnItem(
  raw: RawAutobahnItem,
  service: AutobahnService,
  index: number,
): NormalizedAutobahnItem {
  const id = cleanSingleLine(raw.identifier) ?? `${service}-${index + 1}`;
  const rawTitle = cleanSingleLine(raw.title);
  const rawSubtitle = cleanSingleLine(raw.subtitle);
  const title = rawTitle ?? rawSubtitle ?? id;
  const subtitle = rawSubtitle !== undefined && rawSubtitle !== title ? rawSubtitle : undefined;
  const description = normalizeDescription(raw.description);
  const isBlocked = normalizeIsBlocked(raw.isBlocked);
  const startTimestamp = cleanSingleLine(raw.startTimestamp);
  const displayType = cleanSingleLine(raw.display_type);
  const webcamFields = service === "webcam" ? extractWebcamFields(raw) : {};
  const features =
    service === "parking" ? extractParkingFeatures(raw.lorryParkingFeatureIcons) : undefined;

  return {
    id,
    service,
    title,
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(description !== undefined ? { description } : {}),
    coordinates: normalizeCoordinates(raw.coordinate, raw.point),
    ...(isBlocked !== undefined ? { isBlocked } : {}),
    ...(typeof raw.future === "boolean" ? { future: raw.future } : {}),
    ...(startTimestamp !== undefined ? { startTimestamp } : {}),
    ...(displayType !== undefined ? { displayType } : {}),
    ...webcamFields,
    ...(features !== undefined ? { features } : {}),
  };
}

function itemPriority(item: NormalizedAutobahnItem): number {
  if (item.future === true) {
    return 2;
  }
  return item.isBlocked === true ? 0 : 1;
}

export function filterAndRankAutobahnItems(
  items: readonly NormalizedAutobahnItem[],
  query: string | undefined,
  limitPerService: number,
): { totalCount: number; returnedCount: number; items: NormalizedAutobahnItem[] } {
  const needle = query?.toLowerCase();
  const matched = items
    .map((item, originalIndex) => ({ item, originalIndex }))
    .filter(({ item }) => {
      if (needle === undefined) {
        return true;
      }
      const featureText = item.features ? item.features.join("\n") : "";
      const haystack =
        `${item.title}\n${item.subtitle ?? ""}\n${item.description ?? ""}\n${featureText}`.toLowerCase();
      return haystack.includes(needle);
    })
    .sort(
      (a, b) => itemPriority(a.item) - itemPriority(b.item) || a.originalIndex - b.originalIndex,
    );

  const sliced = matched.slice(0, limitPerService).map(({ item }) => item);
  return {
    totalCount: matched.length,
    returnedCount: sliced.length,
    items: sliced,
  };
}

export function interleaveServiceBuckets(
  buckets: ReadonlyArray<readonly NormalizedAutobahnItem[]>,
): NormalizedAutobahnItem[] {
  const maxLength = buckets.reduce((max, bucket) => Math.max(max, bucket.length), 0);
  const interleaved: NormalizedAutobahnItem[] = [];
  for (let rank = 0; rank < maxLength; rank += 1) {
    for (const bucket of buckets) {
      const item = bucket[rank];
      if (item !== undefined) {
        interleaved.push(item);
      }
    }
  }
  return interleaved;
}
