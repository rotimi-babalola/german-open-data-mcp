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
}

export const BUNDESLAENDER: Readonly<Record<BundeslandCode, BundeslandInfo>> = Object.freeze({
  BW: Object.freeze({
    code: "BW",
    nameDe: "Baden-Württemberg",
    nameEn: "Baden-Württemberg",
    agsKey: "08",
    schulferienSlug: "baden-wuerttemberg",
  }),
  BY: Object.freeze({
    code: "BY",
    nameDe: "Bayern",
    nameEn: "Bavaria",
    agsKey: "09",
    schulferienSlug: "bayern",
  }),
  BE: Object.freeze({
    code: "BE",
    nameDe: "Berlin",
    nameEn: "Berlin",
    agsKey: "11",
    schulferienSlug: "berlin",
  }),
  BB: Object.freeze({
    code: "BB",
    nameDe: "Brandenburg",
    nameEn: "Brandenburg",
    agsKey: "12",
    schulferienSlug: "brandenburg",
  }),
  HB: Object.freeze({
    code: "HB",
    nameDe: "Bremen",
    nameEn: "Bremen",
    agsKey: "04",
    schulferienSlug: "bremen",
  }),
  HH: Object.freeze({
    code: "HH",
    nameDe: "Hamburg",
    nameEn: "Hamburg",
    agsKey: "02",
    schulferienSlug: "hamburg",
  }),
  HE: Object.freeze({
    code: "HE",
    nameDe: "Hessen",
    nameEn: "Hesse",
    agsKey: "06",
    schulferienSlug: "hessen",
  }),
  MV: Object.freeze({
    code: "MV",
    nameDe: "Mecklenburg-Vorpommern",
    nameEn: "Mecklenburg-Western Pomerania",
    agsKey: "13",
    schulferienSlug: "mecklenburg-vorpommern",
  }),
  NI: Object.freeze({
    code: "NI",
    nameDe: "Niedersachsen",
    nameEn: "Lower Saxony",
    agsKey: "03",
    schulferienSlug: "niedersachsen",
  }),
  NW: Object.freeze({
    code: "NW",
    nameDe: "Nordrhein-Westfalen",
    nameEn: "North Rhine-Westphalia",
    agsKey: "05",
    schulferienSlug: "nordrhein-westfalen",
  }),
  RP: Object.freeze({
    code: "RP",
    nameDe: "Rheinland-Pfalz",
    nameEn: "Rhineland-Palatinate",
    agsKey: "07",
    schulferienSlug: "rheinland-pfalz",
  }),
  SL: Object.freeze({
    code: "SL",
    nameDe: "Saarland",
    nameEn: "Saarland",
    agsKey: "10",
    schulferienSlug: "saarland",
  }),
  SN: Object.freeze({
    code: "SN",
    nameDe: "Sachsen",
    nameEn: "Saxony",
    agsKey: "14",
    schulferienSlug: "sachsen",
  }),
  ST: Object.freeze({
    code: "ST",
    nameDe: "Sachsen-Anhalt",
    nameEn: "Saxony-Anhalt",
    agsKey: "15",
    schulferienSlug: "sachsen-anhalt",
  }),
  SH: Object.freeze({
    code: "SH",
    nameDe: "Schleswig-Holstein",
    nameEn: "Schleswig-Holstein",
    agsKey: "01",
    schulferienSlug: "schleswig-holstein",
  }),
  TH: Object.freeze({
    code: "TH",
    nameDe: "Thüringen",
    nameEn: "Thuringia",
    agsKey: "16",
    schulferienSlug: "thueringen",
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

const CODE_OR_NAME_TO_CODE: ReadonlyMap<string, BundeslandCode> = new Map(
  BUNDESLAND_CODES.flatMap((code) => {
    const info = BUNDESLAENDER[code];
    return [
      [code.toLowerCase(), code] as const,
      [info.nameDe.toLowerCase(), code] as const,
      [info.nameEn.toLowerCase(), code] as const,
    ];
  }),
);

export function resolveBundeslandCodeFromAgsKey(agsKey: string): BundeslandCode | undefined {
  return AGS_KEY_TO_CODE.get(agsKey.trim());
}

export function resolveBundeslandCodeFromName(name: string): BundeslandCode | undefined {
  return NAME_TO_CODE.get(name.trim().toLowerCase());
}

export function resolveBundeslandCode(input: string): BundeslandCode | undefined {
  return CODE_OR_NAME_TO_CODE.get(input.trim().toLowerCase());
}
