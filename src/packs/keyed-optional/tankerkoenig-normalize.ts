import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import { redactSecrets } from "../../core/redact.js";
import { compareCodeUnits } from "../../core/text.js";

export const TANKERKOENIG_LIST_URL = "https://creativecommons.tankerkoenig.de/json/list.php";

const DEFAULT_LICENSE_ATTRIBUTION = "CC BY 4.0 - https://creativecommons.tankerkoenig.de";
const DEFAULT_DATA_ATTRIBUTION = "MTS-K";

export const FUEL_TYPES = ["e10", "e5", "diesel", "all"] as const;
export type FuelType = (typeof FUEL_TYPES)[number];

const rawFuelPriceSchema = z.union([z.number().finite(), z.literal(false), z.null()]);

const tankerkoenigStationSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().nullish(),
  brand: z.string().nullish(),
  street: z.string().nullish(),
  houseNumber: z.union([z.string(), z.number().finite()]).nullish(),
  postCode: z.union([z.number().finite(), z.string()]).nullish(),
  place: z.string().nullish(),
  lat: z.number().finite(),
  lng: z.number().finite(),
  dist: z.number().finite(),
  isOpen: z.boolean(),
  price: rawFuelPriceSchema.optional(),
  e10: rawFuelPriceSchema.optional(),
  e5: rawFuelPriceSchema.optional(),
  diesel: rawFuelPriceSchema.optional(),
});

export type RawTankerkoenigStation = z.infer<typeof tankerkoenigStationSchema>;

const tankerkoenigEnvelopeSchema = z.object({
  ok: z.boolean(),
  license: z.string().nullish(),
  data: z.string().nullish(),
  status: z.string().nullish(),
  message: z.string().nullish(),
  stations: z.array(tankerkoenigStationSchema).nullish(),
});

const EXPLICIT_AUTH_PATTERN = /\b(?:api[\s_-]?key|apikey)\b|unauthoriz|forbidden/i;
const KEY_WORD_PATTERN = /\bkey\b/i;
const KEY_FAILURE_CUE_PATTERN =
  /\b(?:invalid|missing|blocked|expired|denied|wrong|unknown)\b|existiert\s+nicht|ung[üu]ltig|gesperrt|fehlt|kein(?:e[rn]?)?\b/i;

const PARAM_FAILURE_PATTERN =
  /\b(?:sort|type|rad|radius|lat|lng|lon|not allowed|invalid|missing|out of range|bad request)\b|\bparam(?:eter)?|ung[üu]ltig|fehlt|erlaubt/i;

function normalizeText(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : undefined;
}

function classifyTankerkoenigFailureStatus(message: string): 401 | 400 | 502 {
  if (
    EXPLICIT_AUTH_PATTERN.test(message) ||
    (KEY_WORD_PATTERN.test(message) && KEY_FAILURE_CUE_PATTERN.test(message))
  ) {
    return 401;
  }
  if (PARAM_FAILURE_PATTERN.test(message)) {
    return 400;
  }
  return 502;
}

export function createTankerkoenigResponseSchema(apiKey: string) {
  return tankerkoenigEnvelopeSchema.transform((payload, ctx) => {
    if (!payload.ok) {
      const rawMessage = normalizeText(payload.message) ?? "Tankerkönig API returned ok=false";
      const safeMessage = redactSecrets(rawMessage, [apiKey]);
      const status = classifyTankerkoenigFailureStatus(safeMessage);
      throw new UpstreamHttpError(status, `Tankerkönig error: ${safeMessage}`, {
        url: TANKERKOENIG_LIST_URL,
      });
    }
    if (!Array.isArray(payload.stations)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stations"],
        message: "Expected 'stations' array in Tankerkönig response when ok is true.",
      });
      return z.NEVER;
    }
    return {
      license: normalizeText(payload.license) ?? DEFAULT_LICENSE_ATTRIBUTION,
      data: normalizeText(payload.data) ?? DEFAULT_DATA_ATTRIBUTION,
      stations: payload.stations,
    };
  });
}

export interface NormalizedFuelPricesMap {
  e10?: number;
  e5?: number;
  diesel?: number;
}

interface NormalizedFuelStationBase {
  id: string;
  name: string;
  brand?: string;
  address?: string;
  distanceKm: number;
  isOpen: boolean;
  lat: number;
  lon: number;
}

export interface NormalizedSingleFuelStation extends NormalizedFuelStationBase {
  priceEur: number | null;
  pricesEur?: never;
}

export interface NormalizedAllFuelStation extends NormalizedFuelStationBase {
  pricesEur: NormalizedFuelPricesMap;
  priceEur?: never;
}

export type NormalizedFuelStation = NormalizedSingleFuelStation | NormalizedAllFuelStation;

export interface SelectTankerkoenigStationsOptions {
  fuelType: FuelType;
  openOnly: boolean;
  limit: number;
}

export interface SelectedTankerkoenigStations {
  totalMatched: number;
  stations: NormalizedFuelStation[];
}

export function roundCoord2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeNumericPostCode(value: number): string | undefined {
  if (!Number.isInteger(value) || value <= 0 || value > 99999) {
    return undefined;
  }
  return String(value).padStart(5, "0");
}

function normalizePostCode(raw: number | string | null | undefined): string | undefined {
  if (typeof raw === "number") {
    return normalizeNumericPostCode(raw);
  }
  const clean = normalizeText(raw);
  if (clean === undefined) {
    return undefined;
  }
  if (/^\d{1,5}$/.test(clean)) {
    return normalizeNumericPostCode(Number(clean));
  }
  return clean;
}

function formatGermanAddress(station: RawTankerkoenigStation): string | undefined {
  const street = normalizeText(station.street);
  const houseNumber =
    typeof station.houseNumber === "number"
      ? String(station.houseNumber)
      : normalizeText(station.houseNumber);
  const streetPart =
    street !== undefined && houseNumber !== undefined ? `${street} ${houseNumber}` : street;

  const postCode = normalizePostCode(station.postCode);
  const place = normalizeText(station.place);
  const cityPart =
    postCode !== undefined && place !== undefined ? `${postCode} ${place}` : (postCode ?? place);

  const segments = [streetPart, cityPart].filter((part): part is string => part !== undefined);
  return segments.length > 0 ? segments.join(", ") : undefined;
}

function normalizeFuelPrice(raw: number | false | null | undefined): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

function normalizeStationBase(station: RawTankerkoenigStation): NormalizedFuelStationBase {
  const brand = normalizeText(station.brand);
  const name = normalizeText(station.name) ?? brand ?? station.id;
  const address = formatGermanAddress(station);

  return {
    id: station.id,
    name,
    ...(brand !== undefined ? { brand } : {}),
    ...(address !== undefined ? { address } : {}),
    distanceKm: station.dist,
    isOpen: station.isOpen,
    lat: station.lat,
    lon: station.lng,
  };
}

function compareByDistanceThenId(
  a: NormalizedFuelStationBase,
  b: NormalizedFuelStationBase,
): number {
  if (a.distanceKm !== b.distanceKm) {
    return a.distanceKm - b.distanceKm;
  }
  return compareCodeUnits(a.id, b.id);
}

function compareSingleFuelStations(
  a: NormalizedSingleFuelStation,
  b: NormalizedSingleFuelStation,
): number {
  if (a.priceEur !== null && b.priceEur === null) {
    return -1;
  }
  if (a.priceEur === null && b.priceEur !== null) {
    return 1;
  }
  if (a.priceEur !== null && b.priceEur !== null && a.priceEur !== b.priceEur) {
    return a.priceEur - b.priceEur;
  }
  return compareByDistanceThenId(a, b);
}

export function selectTankerkoenigStations(
  rawStations: readonly RawTankerkoenigStation[],
  options: SelectTankerkoenigStationsOptions,
): SelectedTankerkoenigStations {
  const filtered = options.openOnly ? rawStations.filter((station) => station.isOpen) : rawStations;

  if (options.fuelType === "all") {
    const sorted = filtered
      .map((station): NormalizedAllFuelStation => {
        const pricesEur: NormalizedFuelPricesMap = {};
        const e10 = normalizeFuelPrice(station.e10);
        const e5 = normalizeFuelPrice(station.e5);
        const diesel = normalizeFuelPrice(station.diesel);
        if (e10 !== null) {
          pricesEur.e10 = e10;
        }
        if (e5 !== null) {
          pricesEur.e5 = e5;
        }
        if (diesel !== null) {
          pricesEur.diesel = diesel;
        }
        return { ...normalizeStationBase(station), pricesEur };
      })
      .sort(compareByDistanceThenId);

    return {
      totalMatched: sorted.length,
      stations: sorted.slice(0, options.limit),
    };
  }

  const fuelKey = options.fuelType;
  const sorted = filtered
    .map((station): NormalizedSingleFuelStation => {
      const rawPrice = station.price !== undefined ? station.price : station[fuelKey];
      return {
        ...normalizeStationBase(station),
        priceEur: normalizeFuelPrice(rawPrice),
      };
    })
    .sort(compareSingleFuelStations);

  return {
    totalMatched: sorted.length,
    stations: sorted.slice(0, options.limit),
  };
}
