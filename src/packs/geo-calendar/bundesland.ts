import { z } from "zod";

export const BUNDESLAND_CODES = [
  "BW",
  "BY",
  "BE",
  "BB",
  "HB",
  "HH",
  "HE",
  "MV",
  "NI",
  "NW",
  "RP",
  "SL",
  "SN",
  "ST",
  "SH",
  "TH",
] as const;

export const BundeslandCode = z.enum(BUNDESLAND_CODES);
export type BundeslandCode = z.infer<typeof BundeslandCode>;

export interface BundeslandInfo {
  readonly code: BundeslandCode;
  readonly nameDe: string;
  readonly nameEn: string;
  readonly agsKey: string;
  readonly schulferienSlug: string;
  readonly tagesschauRegionId: number;
}

export const BUNDESLAENDER: Readonly<Record<BundeslandCode, BundeslandInfo>> = Object.freeze({
  BW: Object.freeze({
    code: "BW",
    nameDe: "Baden-Württemberg",
    nameEn: "Baden-Württemberg",
    agsKey: "08",
    schulferienSlug: "baden-wuerttemberg",
    tagesschauRegionId: 1,
  }),
  BY: Object.freeze({
    code: "BY",
    nameDe: "Bayern",
    nameEn: "Bavaria",
    agsKey: "09",
    schulferienSlug: "bayern",
    tagesschauRegionId: 2,
  }),
  BE: Object.freeze({
    code: "BE",
    nameDe: "Berlin",
    nameEn: "Berlin",
    agsKey: "11",
    schulferienSlug: "berlin",
    tagesschauRegionId: 3,
  }),
  BB: Object.freeze({
    code: "BB",
    nameDe: "Brandenburg",
    nameEn: "Brandenburg",
    agsKey: "12",
    schulferienSlug: "brandenburg",
    tagesschauRegionId: 4,
  }),
  HB: Object.freeze({
    code: "HB",
    nameDe: "Bremen",
    nameEn: "Bremen",
    agsKey: "04",
    schulferienSlug: "bremen",
    tagesschauRegionId: 5,
  }),
  HH: Object.freeze({
    code: "HH",
    nameDe: "Hamburg",
    nameEn: "Hamburg",
    agsKey: "02",
    schulferienSlug: "hamburg",
    tagesschauRegionId: 6,
  }),
  HE: Object.freeze({
    code: "HE",
    nameDe: "Hessen",
    nameEn: "Hesse",
    agsKey: "06",
    schulferienSlug: "hessen",
    tagesschauRegionId: 7,
  }),
  MV: Object.freeze({
    code: "MV",
    nameDe: "Mecklenburg-Vorpommern",
    nameEn: "Mecklenburg-Western Pomerania",
    agsKey: "13",
    schulferienSlug: "mecklenburg-vorpommern",
    tagesschauRegionId: 8,
  }),
  NI: Object.freeze({
    code: "NI",
    nameDe: "Niedersachsen",
    nameEn: "Lower Saxony",
    agsKey: "03",
    schulferienSlug: "niedersachsen",
    tagesschauRegionId: 9,
  }),
  NW: Object.freeze({
    code: "NW",
    nameDe: "Nordrhein-Westfalen",
    nameEn: "North Rhine-Westphalia",
    agsKey: "05",
    schulferienSlug: "nordrhein-westfalen",
    tagesschauRegionId: 10,
  }),
  RP: Object.freeze({
    code: "RP",
    nameDe: "Rheinland-Pfalz",
    nameEn: "Rhineland-Palatinate",
    agsKey: "07",
    schulferienSlug: "rheinland-pfalz",
    tagesschauRegionId: 11,
  }),
  SL: Object.freeze({
    code: "SL",
    nameDe: "Saarland",
    nameEn: "Saarland",
    agsKey: "10",
    schulferienSlug: "saarland",
    tagesschauRegionId: 12,
  }),
  SN: Object.freeze({
    code: "SN",
    nameDe: "Sachsen",
    nameEn: "Saxony",
    agsKey: "14",
    schulferienSlug: "sachsen",
    tagesschauRegionId: 13,
  }),
  ST: Object.freeze({
    code: "ST",
    nameDe: "Sachsen-Anhalt",
    nameEn: "Saxony-Anhalt",
    agsKey: "15",
    schulferienSlug: "sachsen-anhalt",
    tagesschauRegionId: 14,
  }),
  SH: Object.freeze({
    code: "SH",
    nameDe: "Schleswig-Holstein",
    nameEn: "Schleswig-Holstein",
    agsKey: "01",
    schulferienSlug: "schleswig-holstein",
    tagesschauRegionId: 15,
  }),
  TH: Object.freeze({
    code: "TH",
    nameDe: "Thüringen",
    nameEn: "Thuringia",
    agsKey: "16",
    schulferienSlug: "thueringen",
    tagesschauRegionId: 16,
  }),
});

const AGS_KEY_TO_CODE: ReadonlyMap<string, BundeslandCode> = new Map(
  BUNDESLAND_CODES.map((code) => [BUNDESLAENDER[code].agsKey, code]),
);

const NAME_TO_CODE: ReadonlyMap<string, BundeslandCode> = new Map(
  BUNDESLAND_CODES.flatMap((code) => {
    const info = BUNDESLAENDER[code];
    return [[info.nameDe.toLowerCase(), code] as const, [info.nameEn.toLowerCase(), code] as const];
  }),
);

export function getBundeslandByCode(code: BundeslandCode): BundeslandInfo {
  return BUNDESLAENDER[code];
}

export function resolveBundeslandCodeFromAgsKey(agsKey: string): BundeslandCode | undefined {
  const normalized = agsKey.trim();
  if (normalized.length === 0) {
    return undefined;
  }
  return AGS_KEY_TO_CODE.get(normalized);
}

export function resolveBundeslandCodeFromName(name: string): BundeslandCode | undefined {
  const normalized = name.trim().toLowerCase();
  if (normalized.length === 0) {
    return undefined;
  }
  return NAME_TO_CODE.get(normalized);
}
