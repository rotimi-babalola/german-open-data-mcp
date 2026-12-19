import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import { compareCodeUnits } from "../../core/text.js";

export const ABGEORDNETENWATCH_RESOURCES = ["politicians", "committees"] as const;
export type AbgeordnetenwatchResource = (typeof ABGEORDNETENWATCH_RESOURCES)[number];

export interface NormalizedPoliticianSummary {
  id: number;
  name: string;
  party?: string;
  yearOfBirth?: number;
  occupation?: string;
  questionsAsked: number;
  questionsAnswered: number;
  url?: string;
}

export interface NormalizedPoliticianDetail extends NormalizedPoliticianSummary {
  education?: string;
}

export interface NormalizedMandate {
  id: number;
  type: string;
  parliamentPeriod: string;
  fraction?: string;
  startDate?: string;
  endDate?: string;
}

export interface NormalizedCommitteeSummary {
  id: number;
  name: string;
  legislature?: string;
  topics: string[];
  url?: string;
}

export interface PoliticiansListResponseData {
  resource: "politicians";
  mode: "list";
  query?: string;
  totalAvailable?: number;
  count: number;
  items: NormalizedPoliticianSummary[];
}

export interface PoliticianDetailResponseData {
  resource: "politicians";
  mode: "detail";
  politician: NormalizedPoliticianDetail;
  mandateCount: number;
  mandates: NormalizedMandate[];
}

export interface CommitteesListResponseData {
  resource: "committees";
  mode: "list";
  query?: string;
  totalAvailable?: number;
  count: number;
  items: NormalizedCommitteeSummary[];
}

export type PoliticiansVotesResponseData =
  PoliticiansListResponseData | PoliticianDetailResponseData | CommitteesListResponseData;

const SOFT_HYPHEN_REGEX = /\u00ad/g;
const NOT_FOUND_MESSAGE_REGEX =
  /\bnot\s+found\b|\bno\s+[a-z_ -]*entity(?:\s+with\s+id)?\b|\bdoes\s+not\s+exist\b|\bexistiert\s+nicht\b/i;
const BAD_PARAM_MESSAGE_REGEX =
  /\bnot\s+valid\b|\binvalid\b|\bunknown\s+param|\bno\s+related\s+data\b|\bbad\s+request\b|\bparameter/i;
const FOUR_DIGIT_YEAR_REGEX = /\b(?:19|20|21)\d{2}\b/g;

export function cleanAbgeordnetenwatchText(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const cleaned = raw.replace(SOFT_HYPHEN_REGEX, "").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeHttpUrl(raw: string | null | undefined): string | undefined {
  const cleaned = cleanAbgeordnetenwatchText(raw);
  if (cleaned === undefined) {
    return undefined;
  }
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeNonNegativeCount(raw: number | string | null | undefined): number {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 0 ? raw : 0;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
    }
  }
  return 0;
}

function mapAbgeordnetenwatchErrorStatus(statusMessage: string | undefined): number {
  if (statusMessage !== undefined) {
    if (NOT_FOUND_MESSAGE_REGEX.test(statusMessage)) {
      return 404;
    }
    if (BAD_PARAM_MESSAGE_REGEX.test(statusMessage)) {
      return 400;
    }
  }
  return 502;
}

function buildAbgeordnetenwatchApiError(
  status: string,
  rawStatusMessage: string | null | undefined,
  url: string,
): UpstreamHttpError {
  const statusMessage = cleanAbgeordnetenwatchText(rawStatusMessage);
  const httpStatus = mapAbgeordnetenwatchErrorStatus(statusMessage);
  const message =
    statusMessage !== undefined
      ? `Abgeordnetenwatch API error (${status}): ${statusMessage}`
      : `Abgeordnetenwatch API returned non-ok status '${status}'.`;
  return new UpstreamHttpError(httpStatus, message, { url });
}

const metaResultSchema = z.object({
  count: z.number().int().nonnegative().nullish(),
  total: z.number().int().nonnegative().nullish(),
  range_start: z.number().int().nonnegative().nullish(),
  range_end: z.number().int().nonnegative().nullish(),
  entity_id: z.union([z.string(), z.number()]).nullish(),
  entity_type: z.string().nullish(),
});

const preprocessEmptyPhpArray = (value: unknown): unknown =>
  Array.isArray(value) && value.length === 0 ? {} : value;

const abgeordnetenwatchMetaSchema = z.object({
  status: z.string().trim().min(1),
  status_message: z.string().nullish(),
  result: z.preprocess(preprocessEmptyPhpArray, metaResultSchema.nullish()),
});

export type AbgeordnetenwatchMeta = z.infer<typeof abgeordnetenwatchMetaSchema>;

export function createAbgeordnetenwatchEnvelopeSchema<T>(
  dataSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
  url: string,
) {
  return z
    .object({
      meta: abgeordnetenwatchMetaSchema,
      data: z.unknown(),
    })
    .transform((envelope, ctx): { meta: AbgeordnetenwatchMeta; data: T } => {
      if (envelope.meta.status.toLowerCase() !== "ok") {
        throw buildAbgeordnetenwatchApiError(
          envelope.meta.status,
          envelope.meta.status_message,
          url,
        );
      }

      const parsedData = dataSchema.safeParse(envelope.data);
      if (!parsedData.success) {
        for (const issue of parsedData.error.issues) {
          ctx.addIssue({
            ...issue,
            path: ["data", ...issue.path],
          });
        }
        return z.NEVER;
      }

      return {
        meta: envelope.meta,
        data: parsedData.data,
      };
    });
}

const labeledRefSchema = z.object({
  id: z.number().int().nullish(),
  label: z.string().nullish(),
});

const numericCountSchema = z.union([z.number(), z.string()]).nullish();

export const rawPoliticianSchema = z.object({
  id: z.number().int().positive(),
  label: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  year_of_birth: z.number().int().nullish(),
  party: labeledRefSchema.nullish(),
  education: z.string().nullish(),
  occupation: z.string().nullish(),
  statistic_questions: numericCountSchema,
  statistic_questions_answered: numericCountSchema,
  abgeordnetenwatch_url: z.string().nullish(),
});

export type RawPolitician = z.infer<typeof rawPoliticianSchema>;

const rawFractionMembershipSchema = z.object({
  label: z.string().nullish(),
  fraction: labeledRefSchema.nullish(),
  valid_from: z.string().nullish(),
  valid_until: z.string().nullish(),
});

const rawMandateSchema = z.object({
  id: z.number().int().positive(),
  type: z.string().nullish(),
  parliament_period: labeledRefSchema.nullish(),
  fraction_membership: z.array(rawFractionMembershipSchema.nullish()).nullish(),
  start_date: z.string().nullish(),
  end_date: z.string().nullish(),
});

type RawMandate = z.infer<typeof rawMandateSchema>;

const rawPoliticianRelatedDataSchema = z.object({
  all_candidacies_mandates: z.array(rawMandateSchema.nullish()).nullish(),
  candidacies_mandates: z.array(rawMandateSchema.nullish()).nullish(),
  mandates: z.array(rawMandateSchema.nullish()).nullish(),
});

export const rawPoliticianDetailSchema = rawPoliticianSchema
  .extend({
    related_data: z.preprocess(preprocessEmptyPhpArray, rawPoliticianRelatedDataSchema.nullish()),
  })
  .refine(
    (raw) => resolvePoliticianName(raw) !== undefined,
    "Politician detail payload must include a non-empty label or first_name/last_name.",
  );

export type RawPoliticianDetail = z.infer<typeof rawPoliticianDetailSchema>;

export const rawCommitteeSchema = z.object({
  id: z.number().int().positive(),
  label: z.string().nullish(),
  abgeordnetenwatch_url: z.string().nullish(),
  field_legislature: labeledRefSchema.nullish(),
  field_topics: z.array(labeledRefSchema.nullish()).nullish(),
});

export type RawCommittee = z.infer<typeof rawCommitteeSchema>;

function resolvePoliticianName(raw: RawPolitician): string | undefined {
  const fromLabel = cleanAbgeordnetenwatchText(raw.label);
  if (fromLabel !== undefined) {
    return fromLabel;
  }
  const parts = [
    cleanAbgeordnetenwatchText(raw.first_name),
    cleanAbgeordnetenwatchText(raw.last_name),
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function normalizePoliticianBase(
  raw: RawPolitician,
  includeEducation: boolean,
): NormalizedPoliticianDetail | undefined {
  const name = resolvePoliticianName(raw);
  if (name === undefined) {
    return undefined;
  }
  const party = cleanAbgeordnetenwatchText(raw.party?.label);
  const yearOfBirth =
    typeof raw.year_of_birth === "number" &&
    Number.isInteger(raw.year_of_birth) &&
    raw.year_of_birth >= 1800
      ? raw.year_of_birth
      : undefined;
  const education = includeEducation ? cleanAbgeordnetenwatchText(raw.education) : undefined;
  const occupation = cleanAbgeordnetenwatchText(raw.occupation);
  const url = normalizeHttpUrl(raw.abgeordnetenwatch_url);

  return {
    id: raw.id,
    name,
    ...(party !== undefined ? { party } : {}),
    ...(yearOfBirth !== undefined ? { yearOfBirth } : {}),
    ...(education !== undefined ? { education } : {}),
    ...(occupation !== undefined ? { occupation } : {}),
    questionsAsked: normalizeNonNegativeCount(raw.statistic_questions),
    questionsAnswered: normalizeNonNegativeCount(raw.statistic_questions_answered),
    ...(url !== undefined ? { url } : {}),
  };
}

export function normalizePoliticianList(
  rawItems: readonly RawPolitician[],
): NormalizedPoliticianSummary[] {
  const items: NormalizedPoliticianSummary[] = [];
  for (const raw of rawItems) {
    const normalized = normalizePoliticianBase(raw, false);
    if (normalized !== undefined) {
      items.push(normalized);
    }
  }
  return items;
}

function selectFractionLabel(memberships: RawMandate["fraction_membership"]): string | undefined {
  if (!Array.isArray(memberships) || memberships.length === 0) {
    return undefined;
  }
  const candidates = memberships
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null && entry !== undefined)
    .map((entry) => ({
      label:
        cleanAbgeordnetenwatchText(entry.label) ??
        cleanAbgeordnetenwatchText(entry.fraction?.label),
      validFrom: cleanAbgeordnetenwatchText(entry.valid_from),
      validUntil: cleanAbgeordnetenwatchText(entry.valid_until),
    }))
    .filter(
      (
        entry,
      ): entry is {
        label: string;
        validFrom: string | undefined;
        validUntil: string | undefined;
      } => entry.label !== undefined,
    );

  if (candidates.length === 0) {
    return undefined;
  }

  candidates.sort((a, b) => {
    const aActive = a.validUntil === undefined ? 1 : 0;
    const bActive = b.validUntil === undefined ? 1 : 0;
    if (aActive !== bActive) {
      return bActive - aActive;
    }
    if (a.validUntil !== undefined && b.validUntil !== undefined && a.validUntil !== b.validUntil) {
      return compareCodeUnits(b.validUntil, a.validUntil);
    }
    const aFrom = a.validFrom ?? "";
    const bFrom = b.validFrom ?? "";
    if (aFrom !== bFrom) {
      return compareCodeUnits(bFrom, aFrom);
    }
    return 0;
  });

  return candidates[0]?.label;
}

function extractMaxYear(text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  const matches = text.match(FOUR_DIGIT_YEAR_REGEX);
  if (matches === null || matches.length === 0) {
    return undefined;
  }
  let max = 0;
  for (const token of matches) {
    const year = Number.parseInt(token, 10);
    if (year > max) {
      max = year;
    }
  }
  return max > 0 ? max : undefined;
}

interface SortableMandate {
  mandate: NormalizedMandate;
  periodId: number;
  effectiveYear: number;
}

function compareMandates(a: SortableMandate, b: SortableMandate): number {
  const aIsMandate = a.mandate.type === "mandate" ? 1 : 0;
  const bIsMandate = b.mandate.type === "mandate" ? 1 : 0;
  if (aIsMandate !== bIsMandate) {
    return bIsMandate - aIsMandate;
  }

  if (a.effectiveYear !== b.effectiveYear) {
    return b.effectiveYear - a.effectiveYear;
  }

  const aActive = a.mandate.endDate === undefined ? 1 : 0;
  const bActive = b.mandate.endDate === undefined ? 1 : 0;
  if (aActive !== bActive) {
    return bActive - aActive;
  }

  const aEnd = a.mandate.endDate ?? "";
  const bEnd = b.mandate.endDate ?? "";
  if (aEnd !== bEnd) {
    return compareCodeUnits(bEnd, aEnd);
  }

  const aStart = a.mandate.startDate ?? "";
  const bStart = b.mandate.startDate ?? "";
  if (aStart !== bStart) {
    return compareCodeUnits(bStart, aStart);
  }

  if (a.periodId !== b.periodId) {
    return b.periodId - a.periodId;
  }

  return b.mandate.id - a.mandate.id;
}

export function normalizePoliticianDetail(raw: RawPoliticianDetail): {
  politician: NormalizedPoliticianDetail;
  mandates: NormalizedMandate[];
} {
  const politician = normalizePoliticianBase(raw, true);
  if (politician === undefined) {
    throw new Error("Politician detail payload lacked a valid name after schema validation.");
  }

  const rawMandates =
    raw.related_data?.all_candidacies_mandates ??
    raw.related_data?.candidacies_mandates ??
    raw.related_data?.mandates ??
    [];

  const seenIds = new Set<number>();
  const sortable: SortableMandate[] = [];

  for (const entry of rawMandates) {
    if (entry === null || entry === undefined || seenIds.has(entry.id)) {
      continue;
    }
    const parliamentPeriod = cleanAbgeordnetenwatchText(entry.parliament_period?.label);
    if (parliamentPeriod === undefined) {
      continue;
    }

    seenIds.add(entry.id);
    const type = cleanAbgeordnetenwatchText(entry.type)?.toLowerCase() ?? "mandate";
    const fraction = selectFractionLabel(entry.fraction_membership);
    const startDate = cleanAbgeordnetenwatchText(entry.start_date);
    const endDate = cleanAbgeordnetenwatchText(entry.end_date);

    const periodYear = extractMaxYear(parliamentPeriod);
    const effectiveYear =
      periodYear ??
      (endDate === undefined ? 9999 : (extractMaxYear(endDate) ?? extractMaxYear(startDate) ?? 0));
    const periodId =
      typeof entry.parliament_period?.id === "number" &&
      Number.isInteger(entry.parliament_period.id)
        ? entry.parliament_period.id
        : 0;

    sortable.push({
      mandate: {
        id: entry.id,
        type,
        parliamentPeriod,
        ...(fraction !== undefined ? { fraction } : {}),
        ...(startDate !== undefined ? { startDate } : {}),
        ...(endDate !== undefined ? { endDate } : {}),
      },
      periodId,
      effectiveYear,
    });
  }

  sortable.sort(compareMandates);

  return {
    politician,
    mandates: sortable.map((entry) => entry.mandate),
  };
}

export function normalizeCommitteeList(
  rawItems: readonly RawCommittee[],
): NormalizedCommitteeSummary[] {
  const items: NormalizedCommitteeSummary[] = [];

  for (const raw of rawItems) {
    const name = cleanAbgeordnetenwatchText(raw.label);
    if (name === undefined) {
      continue;
    }
    const legislature = cleanAbgeordnetenwatchText(raw.field_legislature?.label);
    const url = normalizeHttpUrl(raw.abgeordnetenwatch_url);

    const seenTopics = new Set<string>();
    const topics: string[] = [];
    for (const topic of raw.field_topics ?? []) {
      const label = cleanAbgeordnetenwatchText(topic?.label);
      if (label !== undefined && !seenTopics.has(label)) {
        seenTopics.add(label);
        topics.push(label);
      }
    }

    items.push({
      id: raw.id,
      name,
      ...(legislature !== undefined ? { legislature } : {}),
      topics,
      ...(url !== undefined ? { url } : {}),
    });
  }

  return items;
}

export function extractTotalAvailable(meta: AbgeordnetenwatchMeta): number | undefined {
  const total = meta.result?.total;
  return typeof total === "number" && Number.isInteger(total) && total >= 0 ? total : undefined;
}
