import { z } from "zod";
import { normalizeHttpUrl, stripHtmlToText, truncatePlainText } from "../../core/text.js";

export const DIP_ENTITIES = ["vorgang", "drucksache"] as const;
export type DipEntity = (typeof DIP_ENTITIES)[number];

export const BUNDESTAG_DIP_API_BASE_URL = "https://search.dip.bundestag.de/api/v1";
export const BUNDESTAG_DIP_WEB_BASE_URL = "https://dip.bundestag.de";

export const MAX_DIP_ABSTRACT_CHARS = 600;
export const MAX_DIP_INITIATORS = 10;
export const MAX_DIP_AUTHORS = 10;
export const MAX_DIP_RELATED_PROCEEDINGS = 5;

const dipIdSchema = z
  .union([z.string().trim().min(1), z.number().int().nonnegative()])
  .transform((value) => String(value));

const dipFundstelleSchema = z.object({
  pdf_url: z.string().nullish(),
  dokumentnummer: z.string().nullish(),
  herausgeber: z.string().nullish(),
  datum: z.string().nullish(),
});

const dipVerkuendungSchema = z.object({
  pdf_url: z.string().nullish(),
});

const dipVorgangDocumentSchema = z.object({
  id: dipIdSchema,
  titel: z.string().nullish(),
  vorgangstyp: z.string().nullish(),
  beratungsstand: z.string().nullish(),
  wahlperiode: z.number().int().positive().nullish(),
  datum: z.string().nullish(),
  aktualisiert: z.string().nullish(),
  initiative: z.array(z.string()).nullish(),
  abstract: z.string().nullish(),
  url: z.string().nullish(),
  fundstelle: dipFundstelleSchema.nullish(),
  verkuendung: z.array(dipVerkuendungSchema).nullish(),
});

export const dipVorgangEnvelopeSchema = z.object({
  numFound: z.number().int().nonnegative(),
  cursor: z.string().nullish(),
  documents: z.array(dipVorgangDocumentSchema),
});

const dipAutorAnzeigeSchema = z.object({
  titel: z.string().nullish(),
  autor_titel: z.string().nullish(),
});

const dipUrheberSchema = z.object({
  titel: z.string().nullish(),
  bezeichnung: z.string().nullish(),
});

const dipVorgangsbezugSchema = z.object({
  id: dipIdSchema,
  titel: z.string().nullish(),
  vorgangstyp: z.string().nullish(),
});

const dipDrucksacheDocumentSchema = z.object({
  id: dipIdSchema,
  dokumentnummer: z.string().nullish(),
  titel: z.string().nullish(),
  drucksachetyp: z.string().nullish(),
  herausgeber: z.string().nullish(),
  wahlperiode: z.number().int().positive().nullish(),
  datum: z.string().nullish(),
  aktualisiert: z.string().nullish(),
  autoren_anzeige: z.array(dipAutorAnzeigeSchema).nullish(),
  urheber: z.array(dipUrheberSchema).nullish(),
  abstract: z.string().nullish(),
  fundstelle: dipFundstelleSchema.nullish(),
  vorgangsbezug: z.array(dipVorgangsbezugSchema).nullish(),
});

export const dipDrucksacheEnvelopeSchema = z.object({
  numFound: z.number().int().nonnegative(),
  cursor: z.string().nullish(),
  documents: z.array(dipDrucksacheDocumentSchema),
});

export type RawDipVorgangEnvelope = z.infer<typeof dipVorgangEnvelopeSchema>;
export type RawDipVorgangDocument = z.infer<typeof dipVorgangDocumentSchema>;
export type RawDipDrucksacheEnvelope = z.infer<typeof dipDrucksacheEnvelopeSchema>;
export type RawDipDrucksacheDocument = z.infer<typeof dipDrucksacheDocumentSchema>;

export interface NormalizedVorgangItem {
  id: string;
  entity: "vorgang";
  title: string;
  type?: string;
  status?: string;
  wahlperiode?: number;
  date?: string;
  updatedAt?: string;
  initiators: string[];
  abstract?: string;
  url: string;
}

export interface NormalizedRelatedProceeding {
  id: string;
  title?: string;
  type?: string;
}

export interface NormalizedDrucksacheItem {
  id: string;
  entity: "drucksache";
  documentNumber?: string;
  title: string;
  type?: string;
  publisher?: string;
  wahlperiode?: number;
  date?: string;
  updatedAt?: string;
  authors: string[];
  abstract?: string;
  pdfUrl?: string;
  relatedProceedings: NormalizedRelatedProceeding[];
}

export type NormalizedDipItem = NormalizedVorgangItem | NormalizedDrucksacheItem;

export type BundestagBillsResponseData =
  | {
      entity: "vorgang";
      totalFound: number;
      count: number;
      hasMore: boolean;
      items: NormalizedVorgangItem[];
    }
  | {
      entity: "drucksache";
      totalFound: number;
      count: number;
      hasMore: boolean;
      items: NormalizedDrucksacheItem[];
    };

function normalizeText(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : undefined;
}

function normalizeAbstract(raw: string | null | undefined): string | undefined {
  const plain = stripHtmlToText(raw, { singleLine: true });
  if (plain === undefined) {
    return undefined;
  }
  return truncatePlainText(plain, MAX_DIP_ABSTRACT_CHARS).text;
}

function dedupeCappedStrings(
  values: ReadonlyArray<string | null | undefined>,
  maxItems: number,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const clean = normalizeText(raw);
    if (clean === undefined || seen.has(clean)) {
      continue;
    }
    seen.add(clean);
    result.push(clean);
    if (result.length >= maxItems) {
      break;
    }
  }
  return result;
}

function resolveVorgangUrl(doc: RawDipVorgangDocument): string {
  const fromFundstelle = normalizeHttpUrl(doc.fundstelle?.pdf_url);
  if (fromFundstelle !== undefined) {
    return fromFundstelle;
  }
  for (const item of doc.verkuendung ?? []) {
    const fromVerkuendung = normalizeHttpUrl(item.pdf_url);
    if (fromVerkuendung !== undefined) {
      return fromVerkuendung;
    }
  }
  const fromUrl = normalizeHttpUrl(doc.url);
  if (fromUrl !== undefined) {
    return fromUrl;
  }
  return `${BUNDESTAG_DIP_WEB_BASE_URL}/vorgang/${encodeURIComponent(doc.id)}`;
}

function normalizeVorgangDocument(doc: RawDipVorgangDocument): NormalizedVorgangItem {
  const title = stripHtmlToText(doc.titel, { singleLine: true }) ?? `Vorgang ${doc.id}`;
  const type = normalizeText(doc.vorgangstyp);
  const status = normalizeText(doc.beratungsstand);
  const date = normalizeText(doc.datum) ?? normalizeText(doc.fundstelle?.datum);
  const updatedAt = normalizeText(doc.aktualisiert);
  const abstract = normalizeAbstract(doc.abstract);
  const initiators = dedupeCappedStrings(doc.initiative ?? [], MAX_DIP_INITIATORS);

  return {
    id: doc.id,
    entity: "vorgang",
    title,
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(doc.wahlperiode !== null && doc.wahlperiode !== undefined
      ? { wahlperiode: doc.wahlperiode }
      : {}),
    ...(date !== undefined ? { date } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    initiators,
    ...(abstract !== undefined ? { abstract } : {}),
    url: resolveVorgangUrl(doc),
  };
}

function extractDrucksacheAuthors(doc: RawDipDrucksacheDocument): string[] {
  const fromDisplay = dedupeCappedStrings(
    (doc.autoren_anzeige ?? []).map(
      (author) => normalizeText(author.autor_titel) ?? normalizeText(author.titel),
    ),
    MAX_DIP_AUTHORS,
  );
  if (fromDisplay.length > 0) {
    return fromDisplay;
  }
  return dedupeCappedStrings(
    (doc.urheber ?? []).map(
      (origin) => normalizeText(origin.titel) ?? normalizeText(origin.bezeichnung),
    ),
    MAX_DIP_AUTHORS,
  );
}

function normalizeRelatedProceedings(
  rawRefs: RawDipDrucksacheDocument["vorgangsbezug"],
): NormalizedRelatedProceeding[] {
  const seen = new Set<string>();
  const result: NormalizedRelatedProceeding[] = [];
  for (const ref of rawRefs ?? []) {
    if (seen.has(ref.id)) {
      continue;
    }
    seen.add(ref.id);
    const title = stripHtmlToText(ref.titel, { singleLine: true });
    const type = normalizeText(ref.vorgangstyp);
    result.push({
      id: ref.id,
      ...(title !== undefined ? { title } : {}),
      ...(type !== undefined ? { type } : {}),
    });
    if (result.length >= MAX_DIP_RELATED_PROCEEDINGS) {
      break;
    }
  }
  return result;
}

function normalizeDrucksacheDocument(doc: RawDipDrucksacheDocument): NormalizedDrucksacheItem {
  const documentNumber =
    normalizeText(doc.dokumentnummer) ?? normalizeText(doc.fundstelle?.dokumentnummer);
  const title =
    stripHtmlToText(doc.titel, { singleLine: true }) ??
    (documentNumber !== undefined ? `Drucksache ${documentNumber}` : `Drucksache ${doc.id}`);
  const type = normalizeText(doc.drucksachetyp);
  const publisher = normalizeText(doc.herausgeber) ?? normalizeText(doc.fundstelle?.herausgeber);
  const date = normalizeText(doc.datum) ?? normalizeText(doc.fundstelle?.datum);
  const updatedAt = normalizeText(doc.aktualisiert);
  const abstract = normalizeAbstract(doc.abstract);
  const pdfUrl = normalizeHttpUrl(doc.fundstelle?.pdf_url);

  return {
    id: doc.id,
    entity: "drucksache",
    ...(documentNumber !== undefined ? { documentNumber } : {}),
    title,
    ...(type !== undefined ? { type } : {}),
    ...(publisher !== undefined ? { publisher } : {}),
    ...(doc.wahlperiode !== null && doc.wahlperiode !== undefined
      ? { wahlperiode: doc.wahlperiode }
      : {}),
    ...(date !== undefined ? { date } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    authors: extractDrucksacheAuthors(doc),
    ...(abstract !== undefined ? { abstract } : {}),
    ...(pdfUrl !== undefined ? { pdfUrl } : {}),
    relatedProceedings: normalizeRelatedProceedings(doc.vorgangsbezug),
  };
}

export function normalizeVorgangList(
  envelope: RawDipVorgangEnvelope,
  limit: number,
): Extract<BundestagBillsResponseData, { entity: "vorgang" }> {
  const totalFound = Math.max(envelope.numFound, envelope.documents.length);
  const items = envelope.documents.slice(0, limit).map(normalizeVorgangDocument);
  return {
    entity: "vorgang",
    totalFound,
    count: items.length,
    hasMore: totalFound > items.length,
    items,
  };
}

export function normalizeDrucksacheList(
  envelope: RawDipDrucksacheEnvelope,
  limit: number,
): Extract<BundestagBillsResponseData, { entity: "drucksache" }> {
  const totalFound = Math.max(envelope.numFound, envelope.documents.length);
  const items = envelope.documents.slice(0, limit).map(normalizeDrucksacheDocument);
  return {
    entity: "drucksache",
    totalFound,
    count: items.length,
    hasMore: totalFound > items.length,
    items,
  };
}

export function reconcileTruncatedDipResult(data: unknown): void {
  if (data === null || typeof data !== "object") {
    return;
  }
  const record = data as Record<string, unknown>;
  if (Array.isArray(record["items"]) && typeof record["totalFound"] === "number") {
    record["count"] = record["items"].length;
    record["hasMore"] = record["totalFound"] > record["items"].length;
  }
}
