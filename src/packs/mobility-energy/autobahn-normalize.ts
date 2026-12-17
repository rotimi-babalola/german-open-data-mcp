import { z } from "zod";
import { stripHtmlToText, truncatePlainText } from "../weather-safety/index.js";

export const AUTOBAHN_SERVICES = ["roadworks", "closure", "warning"] as const;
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
}

const MAX_DESCRIPTION_CHARS = 450;
const ROAD_ID_INPUT_REGEX = /^[aA][\s_-]*([1-9]\d{0,2})(?:[\s_-]*([a-zA-Z]))?$/;
const ROAD_ID_SORT_REGEX = /^A(\d+)([a-zA-Z]*)$/;
const NUMBER_LITERAL_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const DIVIDER_LINE_REGEX = /^[-\s_=*~•]+$/;

const rawCoordinateSchema = z
  .object({
    lat: z.union([z.number(), z.string()]).nullish(),
    long: z.union([z.number(), z.string()]).nullish(),
  })
  .nullish();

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
});

export type RawAutobahnItem = z.infer<typeof rawAutobahnItemSchema>;

export const autobahnRoadsResponseSchema = z.object({
  roads: z.array(z.string()),
});

export function createAutobahnServiceResponseSchema(
  envelopeKey: string,
): z.ZodType<RawAutobahnItem[], z.ZodTypeDef, unknown> {
  const itemsArraySchema = z.array(rawAutobahnItemSchema);
  return z.record(z.string(), z.unknown()).transform((record, ctx) => {
    if (envelopeKey in record) {
      const value = record[envelopeKey];
      if (value === null || value === undefined) {
        return [];
      }
      const parsed = itemsArraySchema.safeParse(value);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({ ...issue, path: [envelopeKey, ...issue.path] });
        }
        return z.NEVER;
      }
      return parsed.data;
    }
    if (Object.keys(record).length === 0) {
      return [];
    }
    ctx.addIssue({
      code: z.ZodIssueCode.invalid_type,
      expected: "array",
      received: "undefined",
      path: [envelopeKey],
      message: `Expected service array under key '${envelopeKey}'.`,
    });
    return z.NEVER;
  });
}

export function normalizeRoadId(raw: string): string | undefined {
  const match = ROAD_ID_INPUT_REGEX.exec(raw.trim());
  if (!match) {
    return undefined;
  }
  const digits = match[1];
  const suffix = match[2];
  return digits !== undefined ? `A${digits}${suffix ? suffix.toLowerCase() : ""}` : undefined;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareRoadIds(a: string, b: string): number {
  const matchA = ROAD_ID_SORT_REGEX.exec(a);
  const matchB = ROAD_ID_SORT_REGEX.exec(b);
  if (matchA?.[1] && matchB?.[1]) {
    const numDiff = Number(matchA[1]) - Number(matchB[1]);
    if (numDiff !== 0) {
      return numDiff;
    }
    return compareCodeUnits(matchA[2] ?? "", matchB[2] ?? "");
  }
  return compareCodeUnits(a, b);
}

export function normalizeRoadList(rawRoads: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of rawRoads) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const normalized = normalizeRoadId(trimmed) ?? trimmed.replace(/\s+/g, "").toUpperCase();
    unique.add(normalized);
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

function isGermanLat(value: number): boolean {
  return value >= 45 && value <= 57;
}

function isGermanLon(value: number): boolean {
  return value >= 4 && value <= 17;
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
  if (isGermanLat(first) && isGermanLon(second)) {
    return toValidCoordinates(first, second);
  }
  if (isGermanLat(second) && isGermanLon(first)) {
    return toValidCoordinates(second, first);
  }
  if (Math.abs(second) > 90 && Math.abs(first) <= 90) {
    return toValidCoordinates(first, second);
  }
  return toValidCoordinates(second, first);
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

function trimSingleLine(raw: string | null | undefined): string | undefined {
  return stripHtmlToText(raw, { singleLine: true });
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
    const cleaned = stripHtmlToText(entry);
    if (cleaned === undefined) {
      continue;
    }
    for (const part of cleaned.split("\n")) {
      const trimmed = part.trim();
      if (trimmed.length > 0 && !DIVIDER_LINE_REGEX.test(trimmed)) {
        lines.push(trimmed);
      }
    }
  }
  return lines.length > 0
    ? truncatePlainText(lines.join("\n"), MAX_DESCRIPTION_CHARS).text
    : undefined;
}

export function normalizeAutobahnItem(
  raw: RawAutobahnItem,
  service: AutobahnService,
  index: number,
): NormalizedAutobahnItem {
  const id = trimSingleLine(raw.identifier) ?? `${service}-${index + 1}`;
  const rawTitle = trimSingleLine(raw.title);
  const rawSubtitle = trimSingleLine(raw.subtitle);
  const title = rawTitle ?? rawSubtitle ?? id;
  const subtitle = rawSubtitle !== undefined && rawSubtitle !== title ? rawSubtitle : undefined;
  const description = normalizeDescription(raw.description);
  const isBlocked = normalizeIsBlocked(raw.isBlocked);
  const startTimestamp = trimSingleLine(raw.startTimestamp);
  const displayType = trimSingleLine(raw.display_type);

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
      const haystack =
        `${item.title}\n${item.subtitle ?? ""}\n${item.description ?? ""}`.toLowerCase();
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
