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
} from "../geo-calendar/index.js";
import {
  compareCodeUnits,
  firstText,
  latestIsoTimestamp,
  omitUndefined,
  trimNonEmpty,
} from "./shared.js";

export const UBA_SOURCE = "luftdaten.umweltbundesamt.de";
const UBA_API_BASE_URL = "https://luftdaten.umweltbundesamt.de/api/air-data/v4";
export const UBA_AIR_QUALITY_TTL_SECONDS = 900;
export const UBA_METADATA_TTL_SECONDS = 3600;
export const UBA_ATTRIBUTION = "Umweltbundesamt mit Daten der Messnetze der Länder und des Bundes";
const UBA_LOOKBACK_HOURS = 6;
const MS_PER_HOUR = 3_600_000;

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
  measuredAt: string;
  airQualityIndex: number | null;
  rating: AirQualityRating;
  pollutants: NormalizedPollutantReading[];
}

const airQualityInputShape = {
  city: z
    .string()
    .trim()
    .min(1, "city must not be empty.")
    .optional()
    .describe(
      "Optional case-insensitive German city or station name filter (e.g. 'Berlin', 'München')",
    ),
  state: BundeslandCode.optional().describe(
    "Optional 2-letter German federal state code (e.g. 'BE', 'BY', 'BW')",
  ),
  pollutant: z
    .enum(AIR_QUALITY_POLLUTANTS)
    .default("all")
    .describe("Pollutant filter ('PM2.5', 'PM10', 'NO2', 'O3', or 'all', default 'all')"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum number of monitoring stations to return (1–50, default 10)"),
};

type AirQualityInput = InferToolInput<typeof airQualityInputShape>;

const scalarCellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const rowArraySchema = z.array(scalarCellSchema);
const tabularDataSchema = z.union([z.record(z.string(), rowArraySchema), z.array(z.never())]);

const ubaTabularResponseSchema = z.object({
  indices: z.array(z.string()).optional(),
  data: tabularDataSchema,
});

const ubaComponentsResponseSchema = z
  .object({
    indices: z.array(z.string()).optional(),
    data: tabularDataSchema.optional(),
  })
  .passthrough()
  .refine((payload) => {
    if (payload.data !== undefined) {
      return true;
    }
    return Object.entries(payload).some(
      ([key, value]) => /^\d+$/.test(key) && rowArraySchema.safeParse(value).success,
    );
  }, "Expected UBA components payload to contain a 'data' field or numeric component row entries.");

const ubaComponentMeasurementSchema = z.array(scalarCellSchema);
const ubaReadingEntrySchema = z
  .tuple([z.string(), scalarCellSchema, scalarCellSchema])
  .rest(ubaComponentMeasurementSchema);

const ubaAirQualityResponseSchema = z.object({
  data: z.union([
    z.record(z.string(), z.record(z.string(), ubaReadingEntrySchema)),
    z.array(z.never()),
  ]),
});

const BERLIN_DATETIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

const BUNDESLAND_CODE_SET: ReadonlySet<string> = new Set(BUNDESLAND_CODES);

const LQI_RATINGS: readonly AirQualityRating[] = [
  "very_good",
  "good",
  "moderate",
  "poor",
  "very_poor",
];

interface BerlinDateHour {
  date: string;
  ubaHour: number;
}

function toBerlinDateHour(date: Date): BerlinDateHour {
  const parts = BERLIN_DATETIME_FORMATTER.formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  let hour = 0;
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = Number(part.value) % 24;
  }
  return {
    date: `${year}-${month}-${day}`,
    ubaHour: hour + 1,
  };
}

function computeLookbackWindow(now: Date): {
  dateFrom: string;
  dateTo: string;
  timeFrom: number;
  timeTo: number;
  todayDate: string;
} {
  const end = toBerlinDateHour(now);
  const start = toBerlinDateHour(new Date(now.getTime() - UBA_LOOKBACK_HOURS * MS_PER_HOUR));
  return {
    dateFrom: start.date,
    dateTo: end.date,
    timeFrom: start.ubaHour,
    timeTo: end.ubaHour,
    todayDate: end.date,
  };
}

type ScalarRow = readonly (string | number | boolean | null)[];

function createRowReader(indices: readonly string[] | undefined) {
  const indexMap = new Map<string, number>();
  if (indices) {
    for (const [idx, label] of indices.entries()) {
      indexMap.set(label.trim().toLowerCase(), idx);
    }
  }
  return (row: ScalarRow, label: string, fallbackIndex: number): string | undefined => {
    const idx = indexMap.get(label) ?? fallbackIndex;
    const raw = row[idx];
    if (raw === undefined || raw === null || typeof raw === "boolean") {
      return undefined;
    }
    return trimNonEmpty(String(raw));
  };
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
  const candidates = [rawCode, rawSymbol];
  for (const candidate of candidates) {
    const clean = trimNonEmpty(candidate)?.toUpperCase().replace(/\s+/g, "");
    if (!clean) {
      continue;
    }
    if (
      clean === "PM2" ||
      clean === "PM2.5" ||
      clean === "PM2,5" ||
      clean === "PM₂,₅" ||
      clean === "PM₂.₅"
    ) {
      return "PM2.5";
    }
    if (clean === "PM10" || clean === "PM₁₀") {
      return "PM10";
    }
    if (clean === "NO2" || clean === "NO₂") {
      return "NO2";
    }
    if (clean === "O3" || clean === "O₃") {
      return "O3";
    }
    if (clean === "SO2" || clean === "SO₂") {
      return "SO2";
    }
  }
  return undefined;
}

function normalizeLqiIndex(raw: unknown): { index: number | null; rating: AirQualityRating } {
  const numeric = parseFiniteNumber(raw);
  if (numeric === undefined || !Number.isInteger(numeric)) {
    return { index: null, rating: "unknown" };
  }
  if (numeric >= 0 && numeric <= 4) {
    return {
      index: numeric + 1,
      rating: LQI_RATINGS[numeric] ?? "unknown",
    };
  }
  return { index: null, rating: "unknown" };
}

interface ParsedComponent {
  pollutant: NormalizedPollutant;
  unit: string;
}

function parseComponents(
  raw: z.infer<typeof ubaComponentsResponseSchema>,
): ReadonlyMap<string, ParsedComponent> {
  const readCell = createRowReader(raw.indices);
  const rows: Record<string, (string | number | boolean | null)[]> = {};

  if (raw.data && !Array.isArray(raw.data)) {
    Object.assign(rows, raw.data);
  } else {
    for (const [key, value] of Object.entries(raw)) {
      if (!/^\d+$/.test(key)) {
        continue;
      }
      const parsed = rowArraySchema.safeParse(value);
      if (parsed.success) {
        rows[key] = parsed.data;
      }
    }
  }

  const components = new Map<string, ParsedComponent>();
  for (const [key, row] of Object.entries(rows)) {
    const id = readCell(row, "component id", 0) ?? key;
    const code = readCell(row, "component code", 1);
    const symbol = readCell(row, "component symbol", 2);
    const unit = readCell(row, "component unit", 3) ?? "µg/m³";
    const pollutant = normalizePollutantCode(code, symbol);
    if (pollutant !== undefined) {
      components.set(id, { pollutant, unit });
    }
  }
  return components;
}

interface ParsedNetwork {
  code?: string;
  name?: string;
}

function parseNetworks(
  raw: z.infer<typeof ubaTabularResponseSchema>,
): ReadonlyMap<string, ParsedNetwork> {
  const readCell = createRowReader(raw.indices);
  const networks = new Map<string, ParsedNetwork>();
  if (Array.isArray(raw.data)) {
    return networks;
  }
  for (const [key, row] of Object.entries(raw.data)) {
    const id = readCell(row, "network id", 0) ?? key;
    networks.set(id, {
      code: readCell(row, "network code", 1),
      name: readCell(row, "network name", 2),
    });
  }
  return networks;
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

interface ParsedStation {
  stationId: string;
  stationCode: string;
  stationName: string;
  city: string;
  state: BundeslandCode | null;
  stationType?: string;
  coordinates?: { lat: number; lon: number };
}

function parseActiveStations(
  raw: z.infer<typeof ubaTabularResponseSchema>,
  networks: ReadonlyMap<string, ParsedNetwork>,
  todayDate: string,
): ReadonlyMap<string, ParsedStation> {
  const readCell = createRowReader(raw.indices);
  const stations = new Map<string, ParsedStation>();
  if (Array.isArray(raw.data)) {
    return stations;
  }

  for (const [key, row] of Object.entries(raw.data)) {
    const activeTo = readCell(row, "station active to", 6);
    if (activeTo !== undefined && activeTo < todayDate) {
      continue;
    }

    const stationId = readCell(row, "station id", 0) ?? key;
    const stationCode = readCell(row, "station code", 1) ?? stationId;
    const stationName = firstText(readCell(row, "station name", 2), stationCode) ?? stationCode;
    const city = firstText(readCell(row, "station city", 3), stationName) ?? stationName;
    const networkId = readCell(row, "network id", 9);
    const inlineNetworkCode = readCell(row, "network code", 12);
    const inlineNetworkName = readCell(row, "network name", 13);
    const stationType = readCell(row, "station type name", 16);
    const lon = parseFiniteNumber(readCell(row, "station longitude", 7));
    const lat = parseFiniteNumber(readCell(row, "station latitude", 8));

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

type ReadingEntry = z.infer<typeof ubaReadingEntrySchema>;

interface LatestStationReading {
  measuredAt: string;
  airQualityIndex: number | null;
  rating: AirQualityRating;
  pollutants: NormalizedPollutantReading[];
}

function parseLatestReading(
  entries: Readonly<Record<string, ReadingEntry>>,
  components: ReadonlyMap<string, ParsedComponent>,
): LatestStationReading | undefined {
  let latestStart = "";
  let latestTuple: ReadingEntry | undefined;

  for (const [dateStart, tuple] of Object.entries(entries)) {
    if (latestTuple === undefined || dateStart > latestStart) {
      latestStart = dateStart;
      latestTuple = tuple;
    }
  }

  if (latestTuple === undefined) {
    return undefined;
  }

  const measuredAt = trimNonEmpty(latestTuple[0]) ?? latestStart;
  const overall = normalizeLqiIndex(latestTuple[1]);

  const pollutants: NormalizedPollutantReading[] = [];
  for (let i = 3; i < latestTuple.length; i += 1) {
    const item = latestTuple[i];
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

  return {
    measuredAt,
    airQualityIndex: overall.index,
    rating: overall.rating,
    pollutants,
  };
}

function compareAirStations(
  a: NormalizedAirQualityStation,
  b: NormalizedAirQualityStation,
): number {
  const rankA = a.airQualityIndex ?? -1;
  const rankB = b.airQualityIndex ?? -1;
  if (rankA !== rankB) {
    return rankB - rankA;
  }
  const cityDiff = compareCodeUnits(a.city.toLowerCase(), b.city.toLowerCase());
  if (cityDiff !== 0) {
    return cityDiff;
  }
  const nameDiff = compareCodeUnits(a.stationName.toLowerCase(), b.stationName.toLowerCase());
  if (nameDiff !== 0) {
    return nameDiff;
  }
  return compareCodeUnits(a.stationCode, b.stationCode);
}

function matchesStationFilters(station: ParsedStation, input: AirQualityInput): boolean {
  if (input.state !== undefined && station.state !== input.state) {
    return false;
  }
  if (input.city !== undefined) {
    const needle = input.city.toLowerCase();
    const cityMatches =
      station.city.toLowerCase().includes(needle) ||
      station.stationName.toLowerCase().includes(needle);
    if (!cityMatches) {
      return false;
    }
  }
  return true;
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

export const airQualityTool = defineTool({
  name: "de_air_quality",
  pack: "weather",
  title: "German Ambient Air Quality & Pollutants (UBA)",
  description:
    "Query live German air quality index (LQI) ratings and latest hourly pollutant concentrations (PM2.5, PM10, NO2, O3 in µg/m³) from Umweltbundesamt Air Data v4.",
  source: UBA_SOURCE,
  inputSchema: airQualityInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input: AirQualityInput, ctx) {
    const window = computeLookbackWindow(new Date());
    const airQualityUrl = new URL(`${UBA_API_BASE_URL}/airquality/json`);
    airQualityUrl.searchParams.set("date_from", window.dateFrom);
    airQualityUrl.searchParams.set("date_to", window.dateTo);
    airQualityUrl.searchParams.set("time_from", String(window.timeFrom));
    airQualityUrl.searchParams.set("time_to", String(window.timeTo));
    airQualityUrl.searchParams.set("lang", "en");

    const [stationsRes, componentsRes, networksRes, airQualityRes] = await Promise.all([
      ctx.http.fetchJson(`${UBA_API_BASE_URL}/stations/json?lang=en`, {
        schema: ubaTabularResponseSchema,
        ttlSeconds: UBA_AIR_QUALITY_TTL_SECONDS,
      }),
      ctx.http.fetchJson(`${UBA_API_BASE_URL}/components/json?lang=en`, {
        schema: ubaComponentsResponseSchema,
        ttlSeconds: UBA_METADATA_TTL_SECONDS,
      }),
      ctx.http.fetchJson(`${UBA_API_BASE_URL}/networks/json?lang=en`, {
        schema: ubaTabularResponseSchema,
        ttlSeconds: UBA_METADATA_TTL_SECONDS,
      }),
      ctx.http.fetchJson(airQualityUrl.toString(), {
        schema: ubaAirQualityResponseSchema,
        ttlSeconds: UBA_AIR_QUALITY_TTL_SECONDS,
      }),
    ]);

    const components = parseComponents(componentsRes.data);
    const networks = parseNetworks(networksRes.data);
    const stations = parseActiveStations(stationsRes.data, networks, window.todayDate);

    const matched: NormalizedAirQualityStation[] = [];
    const rawData = airQualityRes.data.data;
    if (!Array.isArray(rawData)) {
      for (const [stationId, entries] of Object.entries(rawData)) {
        const station = stations.get(stationId);
        if (station === undefined || !matchesStationFilters(station, input)) {
          continue;
        }
        const latest = parseLatestReading(entries, components);
        if (latest === undefined) {
          continue;
        }
        const filteredPollutants = filterPollutants(latest.pollutants, input.pollutant);
        if (filteredPollutants.length === 0) {
          continue;
        }
        matched.push({
          ...station,
          measuredAt: latest.measuredAt,
          airQualityIndex: latest.airQualityIndex,
          rating: latest.rating,
          pollutants: filteredPollutants,
        });
      }
    }

    matched.sort(compareAirStations);
    const limited = matched.slice(0, input.limit);

    const retrievedAt = latestIsoTimestamp(
      stationsRes.retrievedAt,
      componentsRes.retrievedAt,
      networksRes.retrievedAt,
      airQualityRes.retrievedAt,
    );
    const cached =
      stationsRes.cached && componentsRes.cached && networksRes.cached && airQualityRes.cached;

    return formatToolResult({
      source: UBA_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        filters: omitUndefined({
          city: input.city,
          state: input.state,
          pollutant: input.pollutant,
        }),
        attribution: UBA_ATTRIBUTION,
        count: limited.length,
        totalMatched: matched.length,
        stations: limited,
      },
    });
  },
});
