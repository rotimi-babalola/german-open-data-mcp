import { z } from "zod";
import { truncatePlainText } from "../../core/text.js";

export const LOBBYREGISTER_API_URL =
  "https://api.lobbyregister.bundestag.de/rest/v2/registerentries";
export const LOBBYREGISTER_PROFILE_BASE_URL = "https://www.lobbyregister.bundestag.de/suche";

export const LOBBYIST_IDENTITY_TYPES = ["ORGANIZATION", "NATURAL"] as const;
export type LobbyistIdentityType = (typeof LOBBYIST_IDENTITY_TYPES)[number];

export const MAX_LOBBYREGISTER_FIELDS_OF_INTEREST = 10;
export const MAX_LOBBYREGISTER_FIELD_LABEL_CHARS = 120;

const nonNegativeIntSchema = z.number().finite().int().nonnegative();
const nonNegativeNumberSchema = z.number().finite().nonnegative();

const lobbyregisterNumericRangeSchema = z.object({
  from: nonNegativeIntSchema.nullish(),
  to: nonNegativeIntSchema.nullish(),
});

const lobbyregisterLegalFormSchema = z.object({
  code: z.string().nullish(),
  de: z.string().nullish(),
  en: z.string().nullish(),
  legalFormText: z.string().nullish(),
});

const lobbyregisterIdentitySchema = z.object({
  identity: z.enum(LOBBYIST_IDENTITY_TYPES),
  name: z.string().nullish(),
  companyName: z.string().nullish(),
  academicDegreeBefore: z.string().nullish(),
  academicDegreeAfter: z.string().nullish(),
  firstName: z.string().nullish(),
  commonFirstName: z.string().nullish(),
  lastName: z.string().nullish(),
  artistName: z.string().nullish(),
  legalForm: lobbyregisterLegalFormSchema.nullish(),
});

const lobbyregisterFieldOfInterestSchema = z.object({
  code: z.string().nullish(),
  de: z.string().nullish(),
  en: z.string().nullish(),
  fieldOfInterestText: z.string().nullish(),
});

const lobbyregisterActivitiesSchema = z.object({
  fieldsOfInterest: z.array(lobbyregisterFieldOfInterestSchema).nullish(),
});

const lobbyregisterEmployeesSchema = z.object({
  relatedFiscalYearFinished: z.boolean().nullish(),
  relatedFiscalYearStart: z.string().nullish(),
  relatedFiscalYearEnd: z.string().nullish(),
  employeesCount: lobbyregisterNumericRangeSchema.nullish(),
  employeeFTE: nonNegativeNumberSchema.nullish(),
});

const lobbyregisterFinancialExpensesSchema = z.object({
  refuseFinancialExpensesInformation: z.boolean().nullish(),
  refuseFinancialExpensesInformationReason: z.string().nullish(),
  relatedFiscalYearFinished: z.boolean().nullish(),
  relatedFiscalYearStart: z.string().nullish(),
  relatedFiscalYearEnd: z.string().nullish(),
  fiscalYearCompleted: z.boolean().nullish(),
  fiscalYearStart: z.string().nullish(),
  fiscalYearEnd: z.string().nullish(),
  financialExpensesEuro: lobbyregisterNumericRangeSchema.nullish(),
});

const lobbyregisterEntrySchema = z.object({
  registerNumber: z.string().trim().min(1),
  lobbyistIdentity: lobbyregisterIdentitySchema,
  activitiesAndInterests: lobbyregisterActivitiesSchema.nullish(),
  employeesInvolvedInLobbying: lobbyregisterEmployeesSchema.nullish(),
  financialExpenses: lobbyregisterFinancialExpensesSchema.nullish(),
});

export const lobbyregisterEnvelopeSchema = z.object({
  totalResultCount: nonNegativeIntSchema.nullish(),
  resultCount: nonNegativeIntSchema.nullish(),
  results: z.array(lobbyregisterEntrySchema),
});

export type RawLobbyregisterEnvelope = z.infer<typeof lobbyregisterEnvelopeSchema>;
export type RawLobbyregisterEntry = z.infer<typeof lobbyregisterEntrySchema>;

export interface NormalizedEmployeeCountRange {
  min?: number;
  max?: number;
  fte?: number;
  fiscalYear?: string;
}

export interface NormalizedFinancialExpenditureRange {
  currency: "EUR";
  minEur?: number;
  maxEur?: number;
  fiscalYear?: string;
  refusedDisclosure: boolean;
}

export interface NormalizedLobbyistEntry {
  registerNumber: string;
  name: string;
  identityType: LobbyistIdentityType;
  legalForm?: string;
  fieldsOfInterest: string[];
  employeeCountRange?: NormalizedEmployeeCountRange;
  financialExpenditureRange?: NormalizedFinancialExpenditureRange;
  profileUrl: string;
}

export interface LobbyregisterResponseData {
  query: string;
  totalFound: number;
  count: number;
  entries: NormalizedLobbyistEntry[];
}

function normalizeText(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : undefined;
}

function formatFiscalYear(
  rawStart: string | null | undefined,
  rawEnd: string | null | undefined,
): string | undefined {
  const start = normalizeText(rawStart);
  const end = normalizeText(rawEnd);
  if (start === undefined && end === undefined) {
    return undefined;
  }
  if (start !== undefined && end !== undefined) {
    const startYearMatch = /^(\d{4})-01(?:-01)?$/.exec(start);
    const endYearMatch = /^(\d{4})-12(?:-31)?$/.exec(end);
    if (
      startYearMatch?.[1] !== undefined &&
      endYearMatch?.[1] !== undefined &&
      startYearMatch[1] === endYearMatch[1]
    ) {
      return startYearMatch[1];
    }
    return start === end ? start : `${start}/${end}`;
  }
  return start ?? end;
}

function normalizeNaturalPersonName(
  registerNumber: string,
  identity: RawLobbyregisterEntry["lobbyistIdentity"],
): string {
  const before = normalizeText(identity.academicDegreeBefore);
  const first = normalizeText(identity.firstName) ?? normalizeText(identity.commonFirstName);
  const last = normalizeText(identity.lastName);
  const after = normalizeText(identity.academicDegreeAfter);

  const primaryParts = [before, first, last].filter((part): part is string => part !== undefined);
  if (primaryParts.length > 0) {
    const baseName = primaryParts.join(" ");
    return after !== undefined ? `${baseName}, ${after}` : baseName;
  }

  return (
    normalizeText(identity.artistName) ??
    normalizeText(identity.companyName) ??
    normalizeText(identity.name) ??
    registerNumber
  );
}

function normalizeEntryName(entry: RawLobbyregisterEntry): string {
  const { identity } = entry.lobbyistIdentity;
  if (identity === "NATURAL") {
    return normalizeNaturalPersonName(entry.registerNumber, entry.lobbyistIdentity);
  }
  return (
    normalizeText(entry.lobbyistIdentity.name) ??
    normalizeText(entry.lobbyistIdentity.companyName) ??
    entry.registerNumber
  );
}

function normalizeLegalForm(
  legalForm: RawLobbyregisterEntry["lobbyistIdentity"]["legalForm"],
): string | undefined {
  if (legalForm === null || legalForm === undefined) {
    return undefined;
  }
  const base = normalizeText(legalForm.de) ?? normalizeText(legalForm.en);
  const detail = normalizeText(legalForm.legalFormText);

  if (base !== undefined && detail !== undefined) {
    const combined = base.toLowerCase() === detail.toLowerCase() ? base : `${base} (${detail})`;
    return truncatePlainText(combined, MAX_LOBBYREGISTER_FIELD_LABEL_CHARS).text;
  }

  const fallback = base ?? detail ?? normalizeText(legalForm.code);
  return fallback !== undefined
    ? truncatePlainText(fallback, MAX_LOBBYREGISTER_FIELD_LABEL_CHARS).text
    : undefined;
}

function normalizeFieldsOfInterest(
  activities: RawLobbyregisterEntry["activitiesAndInterests"],
): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];

  for (const field of activities?.fieldsOfInterest ?? []) {
    const base = normalizeText(field.de) ?? normalizeText(field.en);
    const detail = normalizeText(field.fieldOfInterestText);
    const rawLabel =
      base !== undefined && detail !== undefined
        ? `${base}: ${detail}`
        : (base ?? detail ?? normalizeText(field.code));

    if (rawLabel === undefined) {
      continue;
    }

    const capped = truncatePlainText(rawLabel, MAX_LOBBYREGISTER_FIELD_LABEL_CHARS).text;
    if (seen.has(capped)) {
      continue;
    }
    seen.add(capped);
    labels.push(capped);
    if (labels.length >= MAX_LOBBYREGISTER_FIELDS_OF_INTEREST) {
      break;
    }
  }

  return labels;
}

function normalizeEmployeeCountRange(
  employees: RawLobbyregisterEntry["employeesInvolvedInLobbying"],
): NormalizedEmployeeCountRange | undefined {
  if (employees === null || employees === undefined) {
    return undefined;
  }
  const min = employees.employeesCount?.from ?? undefined;
  const max = employees.employeesCount?.to ?? undefined;
  const fte = employees.employeeFTE ?? undefined;

  if (min === undefined && max === undefined && fte === undefined) {
    return undefined;
  }

  const fiscalYear = formatFiscalYear(
    employees.relatedFiscalYearStart,
    employees.relatedFiscalYearEnd,
  );

  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(fte !== undefined ? { fte } : {}),
    ...(fiscalYear !== undefined ? { fiscalYear } : {}),
  };
}

function normalizeFinancialExpenditureRange(
  expenses: RawLobbyregisterEntry["financialExpenses"],
): NormalizedFinancialExpenditureRange | undefined {
  if (expenses === null || expenses === undefined) {
    return undefined;
  }

  const fiscalYear = formatFiscalYear(
    expenses.relatedFiscalYearStart ?? expenses.fiscalYearStart,
    expenses.relatedFiscalYearEnd ?? expenses.fiscalYearEnd,
  );

  if (expenses.refuseFinancialExpensesInformation === true) {
    return {
      currency: "EUR",
      ...(fiscalYear !== undefined ? { fiscalYear } : {}),
      refusedDisclosure: true,
    };
  }

  const minEur = expenses.financialExpensesEuro?.from ?? undefined;
  const maxEur = expenses.financialExpensesEuro?.to ?? undefined;

  if (minEur === undefined && maxEur === undefined) {
    return undefined;
  }

  return {
    currency: "EUR",
    ...(minEur !== undefined ? { minEur } : {}),
    ...(maxEur !== undefined ? { maxEur } : {}),
    ...(fiscalYear !== undefined ? { fiscalYear } : {}),
    refusedDisclosure: false,
  };
}

function normalizeLobbyregisterEntry(entry: RawLobbyregisterEntry): NormalizedLobbyistEntry {
  const legalForm = normalizeLegalForm(entry.lobbyistIdentity.legalForm);
  const employeeCountRange = normalizeEmployeeCountRange(entry.employeesInvolvedInLobbying);
  const financialExpenditureRange = normalizeFinancialExpenditureRange(entry.financialExpenses);

  return {
    registerNumber: entry.registerNumber,
    name: normalizeEntryName(entry),
    identityType: entry.lobbyistIdentity.identity,
    ...(legalForm !== undefined ? { legalForm } : {}),
    fieldsOfInterest: normalizeFieldsOfInterest(entry.activitiesAndInterests),
    ...(employeeCountRange !== undefined ? { employeeCountRange } : {}),
    ...(financialExpenditureRange !== undefined ? { financialExpenditureRange } : {}),
    profileUrl: `${LOBBYREGISTER_PROFILE_BASE_URL}/${encodeURIComponent(entry.registerNumber)}`,
  };
}

export function normalizeLobbyregisterSearch(
  envelope: RawLobbyregisterEnvelope,
  query: string,
  limit: number,
): LobbyregisterResponseData {
  const reportedTotal =
    envelope.totalResultCount ?? envelope.resultCount ?? envelope.results.length;
  const totalFound = Math.max(reportedTotal, envelope.results.length);
  const entries = envelope.results.slice(0, limit).map(normalizeLobbyregisterEntry);

  return {
    query,
    totalFound,
    count: entries.length,
    entries,
  };
}

export function reconcileTruncatedLobbyregisterResult(data: unknown): void {
  if (data === null || typeof data !== "object") {
    return;
  }
  const record = data as Record<string, unknown>;
  if (Array.isArray(record["entries"])) {
    record["count"] = record["entries"].length;
  }
}
