import { z } from "zod";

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
const ROAD_ID_INPUT_REGEX = /^[aA][\s_-]*([1-9]\d{0,2})([aA])?$/;
const ROAD_ID_SORT_REGEX = /^A(\d+)([a-zA-Z]*)$/;
const NUMBER_LITERAL_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const DIVIDER_LINE_REGEX = /^[-\s_=*~•]+$/;
const HTML_ENTITY_REGEX = /&(#(?:[xX][0-9a-fA-F]+|[0-9]+)|[a-zA-Z][a-zA-Z0-9]+);/g;

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ndash", "–"],
  ["mdash", "—"],
  ["auml", "ä"],
  ["ouml", "ö"],
  ["uuml", "ü"],
  ["Auml", "Ä"],
  ["Ouml", "Ö"],
  ["Uuml", "Ü"],
  ["szlig", "ß"],
  ["shy", ""],
]);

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
  const digits = match?.[1];
  if (digits === undefined) {
    return undefined;
  }
  const suffix = match?.[2];
  return `A${digits}${suffix ? suffix.toLowerCase() : ""}`;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    unique.add(normalizeRoadId(trimmed) ?? trimmed.replace(/\s+/g, "").toUpperCase());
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
  if (first >= 45 && first <= 57 && second >= 4 && second <= 17) {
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

function stripInlineMarkup(raw: string): string {
  const plain = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:p|div|li)\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-zA-Z!?][^>]*>/g, "");
  return plain
    .replace(HTML_ENTITY_REGEX, (match, token: string) => {
      if (token.startsWith("#")) {
        const isHex = token[1] === "x" || token[1] === "X";
        const cp = Number.parseInt(token.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
          ? String.fromCodePoint(cp)
          : match;
      }
      return NAMED_ENTITIES.get(token) ?? match;
    })
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n");
}

function cleanSingleLine(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const clean = stripInlineMarkup(raw).replace(/\s+/g, " ").trim();
  return clean.length > 0 ? clean : undefined;
}

function boundPlainText(text: string): string {
  if (text.length <= MAX_DESCRIPTION_CHARS) {
    return text;
  }
  let end = MAX_DESCRIPTION_CHARS - 1;
  if (text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) {
    end -= 1;
  }
  const slice = text.slice(0, end);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(end * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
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
    if (entry === null || entry === undefined) {
      continue;
    }
    for (const part of stripInlineMarkup(entry).split("\n")) {
      const clean = part.replace(/[ \t\f\v]+/g, " ").trim();
      if (clean.length > 0 && !DIVIDER_LINE_REGEX.test(clean)) {
        lines.push(clean);
      }
    }
  }
  return lines.length > 0 ? boundPlainText(lines.join("\n")) : undefined;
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
  const imageUrl = cleanSingleLine(raw.imageurl);
  const linkUrl = cleanSingleLine(raw.linkurl);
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
