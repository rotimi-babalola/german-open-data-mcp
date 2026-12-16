import { z } from "zod";
import {
  BUNDESLAND_CODES,
  type BundeslandCode,
  resolveBundeslandCodeFromName,
} from "../geo-calendar/index.js";
import { compareCodeUnits, firstText, omitUndefined, trimNonEmpty } from "./shared.js";

export const AIR_QUALITY_POLLUTANTS = ["PM2.5", "PM10", "NO2", "O3", "all"] as const;
export type AirQualityPollutantFilter = (typeof AIR_QUALITY_POLLUTANTS)[number];
export type NormalizedPollutant = "PM2.5" | "PM10" | "NO2" | "O3" | "SO2";
export type AirQualityRating = "very_good" | "good" | "moderate" | "poor" | "very_poor" | "unknown";

export interface NormalizedPollutantReading {
  pollutant: NormalizedPollutant;
  value: number;
  unit: string;
  index?: number;
  rating?: AirQualityRating;
}

export interface NormalizedAirQualityStation {
  stationId: string;
  stationCode: string;
  stationName: string;
  city: string;
  state: BundeslandCode | null;
  stationType?: string;
  coordinates?: {
    lat: number;
    lon: number;
  };
  /** End timestamp of the measurement hour in Europe/Berlin local time (YYYY-MM-DD HH:MM:SS). */
  measuredAt: string;
  airQualityIndex: number | null;
  rating: AirQualityRating;
  pollutants: NormalizedPollutantReading[];
}

export interface ParsedComponent {
  pollutant: NormalizedPollutant;
  unit: string;
}

export interface ParsedNetwork {
  code?: string;
  name?: string;
}

export interface ParsedStation {
  stationId: string;
  stationCode: string;
  stationName: string;
  city: string;
  state: BundeslandCode | null;
  stationType?: string;
  coordinates?: { lat: number; lon: number };
}

export interface LatestStationReading {
  measuredAt: string;
  airQualityIndex: number | null;
  rating: AirQualityRating;
  pollutants: NormalizedPollutantReading[];
}

const scalarCellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const rowArraySchema = z.array(scalarCellSchema);
const tabularDataSchema = z.union([z.record(z.string(), rowArraySchema), z.array(z.never())]);

type ScalarRow = readonly (string | number | boolean | null)[];

export const ubaTabularResponseSchema = z.object({
  indices: z.array(z.string()).optional(),
  data: tabularDataSchema,
});

export interface NormalizedUbaComponentsResponse {
  indices?: string[];
  rows: ReadonlyArray<readonly [string, ScalarRow]>;
}

const NUMERIC_KEY_REGEX = /^\d+$/;
const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}/;

export const ubaComponentsResponseSchema = z
  .object({
    indices: z.array(z.string()).optional(),
    data: tabularDataSchema.optional(),
  })
  .passthrough()
  .transform((payload, ctx): NormalizedUbaComponentsResponse => {
    if (payload.data !== undefined) {
      return {
        ...(payload.indices !== undefined ? { indices: payload.indices } : {}),
        rows: Array.isArray(payload.data) ? [] : Object.entries(payload.data),
      };
    }

    const rows: Array<[string, ScalarRow]> = [];
    for (const [key, value] of Object.entries(payload)) {
      if (!NUMERIC_KEY_REGEX.test(key)) {
        continue;
      }
      const parsed = rowArraySchema.safeParse(value);
      if (!parsed.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `Invalid UBA component row for key "${key}".`,
        });
        return z.NEVER;
      }
      rows.push([key, parsed.data]);
    }

    if (rows.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Expected UBA components payload to contain a 'data' field or numeric component row entries.",
      });
      return z.NEVER;
    }

    return {
      ...(payload.indices !== undefined ? { indices: payload.indices } : {}),
      rows,
    };
  });

const ubaComponentMeasurementSchema = z.array(scalarCellSchema);
const ubaReadingEntrySchema = z
  .tuple([z.string(), scalarCellSchema, scalarCellSchema])
  .rest(ubaComponentMeasurementSchema);

export type UbaReadingEntry = z.infer<typeof ubaReadingEntrySchema>;

export const ubaAirQualityResponseSchema = z.object({
  data: z.union([
    z.record(z.string(), z.record(z.string(), ubaReadingEntrySchema)),
    z.array(z.never()),
  ]),
});

const BUNDESLAND_CODE_SET: ReadonlySet<string> = new Set(BUNDESLAND_CODES);

const LQI_RATINGS: readonly AirQualityRating[] = [
  "very_good",
  "good",
  "moderate",
  "poor",
  "very_poor",
];

const POLLUTANT_ALIASES: Readonly<Record<string, NormalizedPollutant>> = {
  PM2: "PM2.5",
  "PM2.5": "PM2.5",
  "PM2,5": "PM2.5",
  "PM₂,₅": "PM2.5",
  "PM₂.₅": "PM2.5",
  PM10: "PM10",
  "PM₁₀": "PM10",
  NO2: "NO2",
  "NO₂": "NO2",
  O3: "O3",
  "O₃": "O3",
  SO2: "SO2",
  "SO₂": "SO2",
};

function createColumnResolver(indices: readonly string[] | undefined) {
  const hasIndices = indices !== undefined && indices.length > 0;
  const indexMap = new Map<string, number>();
  if (hasIndices) {
    for (const [idx, label] of indices.entries()) {
      indexMap.set(label.trim().toLowerCase(), idx);
    }
  }
  return (label: string, fallbackIndex: number): number | undefined =>
    hasIndices ? indexMap.get(label) : fallbackIndex;
}

function readTextCell(row: ScalarRow, columnIndex: number | undefined): string | undefined {
  if (columnIndex === undefined) {
    return undefined;
  }
  const raw = row[columnIndex];
  if (raw === undefined || raw === null || typeof raw === "boolean") {
    return undefined;
  }
  return trimNonEmpty(String(raw));
}

function parseFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === "string") {
    const clean = raw.trim();
    if (clean.length === 0) {
      return undefined;
    }
    const parsed = Number(clean);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function normalizePollutantCode(
  rawCode: string | undefined,
  rawSymbol: string | undefined,
): NormalizedPollutant | undefined {
  for (const candidate of [rawCode, rawSymbol]) {
    const clean = trimNonEmpty(candidate)?.toUpperCase().replace(/\s+/g, "");
    if (clean !== undefined && clean in POLLUTANT_ALIASES) {
      return POLLUTANT_ALIASES[clean];
    }
  }
  return undefined;
}

function normalizeLqiIndex(raw: unknown): { index: number | null; rating: AirQualityRating } {
  const numeric = parseFiniteNumber(raw);
  if (numeric === undefined || !Number.isInteger(numeric) || numeric < 0 || numeric > 4) {
    return { index: null, rating: "unknown" };
  }
  return {
    index: numeric + 1,
    rating: LQI_RATINGS[numeric] ?? "unknown",
  };
}

function asBundeslandCode(value: string | undefined): BundeslandCode | undefined {
  const upper = trimNonEmpty(value)?.toUpperCase();
  if (upper !== undefined && BUNDESLAND_CODE_SET.has(upper)) {
    return upper as BundeslandCode;
  }
  return undefined;
}

function resolveStationState(
  stationCode: string,
  inlineNetworkCode: string | undefined,
  inlineNetworkName: string | undefined,
  network: ParsedNetwork | undefined,
): BundeslandCode | null {
  const byInlineCode = asBundeslandCode(inlineNetworkCode);
  if (byInlineCode !== undefined) {
    return byInlineCode;
  }
  const byNetworkCode = asBundeslandCode(network?.code);
  if (byNetworkCode !== undefined) {
    return byNetworkCode;
  }
  const prefixMatch = /^DE([A-Z]{2})/i.exec(stationCode);
  const byPrefix = asBundeslandCode(prefixMatch?.[1]);
  if (byPrefix !== undefined) {
    return byPrefix;
  }
  const byName =
    (inlineNetworkName ? resolveBundeslandCodeFromName(inlineNetworkName) : undefined) ??
    (network?.name ? resolveBundeslandCodeFromName(network.name) : undefined);
  return byName ?? null;
}

function isDecommissionedStation(activeTo: string | undefined, todayDate: string): boolean {
  if (activeTo === undefined || !ISO_DATE_PREFIX_REGEX.test(activeTo)) {
    return false;
  }
  const activeToDate = activeTo.slice(0, 10);
  return activeToDate !== "0000-00-00" && activeToDate < todayDate;
}

export function parseComponents(
  raw: NormalizedUbaComponentsResponse,
): ReadonlyMap<string, ParsedComponent> {
  const col = createColumnResolver(raw.indices);
  const idCol = col("component id", 0);
  const codeCol = col("component code", 1);
  const symbolCol = col("component symbol", 2);
  const unitCol = col("component unit", 3);

  const components = new Map<string, ParsedComponent>();
  for (const [key, row] of raw.rows) {
    const id = readTextCell(row, idCol) ?? key;
    const code = readTextCell(row, codeCol);
    const symbol = readTextCell(row, symbolCol);
    const unit = readTextCell(row, unitCol) ?? "µg/m³";
    const pollutant = normalizePollutantCode(code, symbol);
    if (pollutant !== undefined) {
      components.set(id, { pollutant, unit });
    }
  }
  return components;
}

export function parseNetworks(
  raw: z.infer<typeof ubaTabularResponseSchema>,
): ReadonlyMap<string, ParsedNetwork> {
  const networks = new Map<string, ParsedNetwork>();
  if (Array.isArray(raw.data)) {
    return networks;
  }
  const col = createColumnResolver(raw.indices);
  const idCol = col("network id", 0);
  const codeCol = col("network code", 1);
  const nameCol = col("network name", 2);

  for (const [key, row] of Object.entries(raw.data)) {
    const id = readTextCell(row, idCol) ?? key;
    networks.set(id, {
      code: readTextCell(row, codeCol),
      name: readTextCell(row, nameCol),
    });
  }
  return networks;
}

export function parseActiveStations(
  raw: z.infer<typeof ubaTabularResponseSchema>,
  networks: ReadonlyMap<string, ParsedNetwork>,
  todayDate: string,
): ReadonlyMap<string, ParsedStation> {
  const stations = new Map<string, ParsedStation>();
  if (Array.isArray(raw.data)) {
    return stations;
  }
  const col = createColumnResolver(raw.indices);
  const idCol = col("station id", 0);
  const codeCol = col("station code", 1);
  const nameCol = col("station name", 2);
  const cityCol = col("station city", 3);
  const activeToCol = col("station active to", 6);
  const lonCol = col("station longitude", 7);
  const latCol = col("station latitude", 8);
  const networkIdCol = col("network id", 9);
  const inlineNetworkCodeCol = col("network code", 12);
  const inlineNetworkNameCol = col("network name", 13);
  const stationTypeCol = col("station type name", 16);

  for (const [key, row] of Object.entries(raw.data)) {
    if (isDecommissionedStation(readTextCell(row, activeToCol), todayDate)) {
      continue;
    }

    const stationId = readTextCell(row, idCol) ?? key;
    const stationCode = readTextCell(row, codeCol) ?? stationId;
    const stationName = firstText(readTextCell(row, nameCol), stationCode) ?? stationCode;
    const city = firstText(readTextCell(row, cityCol), stationName) ?? stationName;
    const networkId = readTextCell(row, networkIdCol);
    const inlineNetworkCode = readTextCell(row, inlineNetworkCodeCol);
    const inlineNetworkName = readTextCell(row, inlineNetworkNameCol);
    const stationType = readTextCell(row, stationTypeCol);
    const lon = parseFiniteNumber(readTextCell(row, lonCol));
    const lat = parseFiniteNumber(readTextCell(row, latCol));

    const network = networkId !== undefined ? networks.get(networkId) : undefined;
    const state = resolveStationState(stationCode, inlineNetworkCode, inlineNetworkName, network);

    stations.set(
      stationId,
      omitUndefined<ParsedStation>({
        stationId,
        stationCode,
        stationName,
        city,
        state,
        stationType,
        coordinates: lat !== undefined && lon !== undefined ? { lat, lon } : undefined,
      }),
    );
  }
  return stations;
}

function extractPollutants(
  tuple: UbaReadingEntry,
  components: ReadonlyMap<string, ParsedComponent>,
): NormalizedPollutantReading[] {
  const pollutants: NormalizedPollutantReading[] = [];
  for (let i = 3; i < tuple.length; i += 1) {
    const item = tuple[i];
    if (!Array.isArray(item) || item.length < 2) {
      continue;
    }
    const compId = item[0] !== undefined && item[0] !== null ? String(item[0]).trim() : "";
    const component = components.get(compId);
    const value = parseFiniteNumber(item[1]);
    if (component === undefined || value === undefined) {
      continue;
    }
    const compLqi = normalizeLqiIndex(item[2]);
    pollutants.push(
      omitUndefined<NormalizedPollutantReading>({
        pollutant: component.pollutant,
        value,
        unit: component.unit,
        index: compLqi.index ?? undefined,
        rating: compLqi.index !== null ? compLqi.rating : undefined,
      }),
    );
  }
  return pollutants;
}

function filterPollutants(
  pollutants: readonly NormalizedPollutantReading[],
  pollutant: AirQualityPollutantFilter,
): NormalizedPollutantReading[] {
  if (pollutant === "all") {
    return [...pollutants];
  }
  return pollutants.filter((reading) => reading.pollutant === pollutant);
}

export function parseLatestMatchingReading(
  entries: Readonly<Record<string, UbaReadingEntry>>,
  components: ReadonlyMap<string, ParsedComponent>,
  pollutantFilter: AirQualityPollutantFilter,
): LatestStationReading | undefined {
  const sortedEntries = Object.entries(entries).sort(([a], [b]) => compareCodeUnits(b, a));
  for (const [dateStart, tuple] of sortedEntries) {
    const pollutants = filterPollutants(extractPollutants(tuple, components), pollutantFilter);
    if (pollutants.length === 0) {
      continue;
    }
    const measuredAt = trimNonEmpty(tuple[0]) ?? dateStart;
    const overall = normalizeLqiIndex(tuple[1]);
    return {
      measuredAt,
      airQualityIndex: overall.index,
      rating: overall.rating,
      pollutants,
    };
  }
  return undefined;
}
