import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import {
  compareCodeUnits,
  normalizeHttpUrl,
  stripHtmlToText,
  truncatePlainText,
} from "../../core/text.js";

export const ABGEORDNETENWATCH_RESOURCES = ["politicians", "polls", "committees"] as const;
export type AbgeordnetenwatchResource = (typeof ABGEORDNETENWATCH_RESOURCES)[number];

export const ABGEORDNETENWATCH_VOTE_VALUES = ["yes", "no", "abstain", "no_show"] as const;
export type AbgeordnetenwatchVoteValue = (typeof ABGEORDNETENWATCH_VOTE_VALUES)[number];

export const ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP = 1000;
export const MAX_POLL_LIST_INTRO_CHARS = 300;
export const MAX_POLL_DETAIL_INTRO_CHARS = 1200;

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

export interface NormalizedPollSummary {
  id: number;
  title: string;
  date: string | null;
  accepted: boolean | null;
  legislature?: string;
  topics: string[];
  intro?: string;
  url?: string;
}

export interface PollVoteTallies {
  yes: number;
  no: number;
  abstain: number;
  noShow: number;
  total: number;
}

export interface NormalizedPollDetail extends NormalizedPollSummary {
  tallies: PollVoteTallies;
}

export interface NormalizedVote {
  id: number;
  vote: AbgeordnetenwatchVoteValue;
  reasonNoShow?: string;
  reasonNoShowOther?: string;
  mandate?: string;
  fraction?: string;
  pollId: number;
  pollTitle?: string;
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

export interface PollsListResponseData {
  resource: "polls";
  mode: "list";
  query?: string;
  totalAvailable?: number;
  count: number;
  items: NormalizedPollSummary[];
  note: string;
}

export interface PollDetailResponseData {
  resource: "polls";
  mode: "detail";
  poll: NormalizedPollDetail;
  note?: string;
}

export interface VoteLookupResponseData {
  resource: "politicians" | "polls";
  mode: "vote_lookup";
  politicianId: number;
  pollId: number;
  found: boolean;
  count: number;
  votes: NormalizedVote[];
  note?: string;
}

export interface PoliticianVotesResponseData {
  resource: "polls";
  mode: "politician_votes";
  politicianId: number;
  totalAvailable?: number;
  count: number;
  votes: NormalizedVote[];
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
  | PoliticiansListResponseData
  | PoliticianDetailResponseData
  | PollsListResponseData
  | PollDetailResponseData
  | VoteLookupResponseData
  | PoliticianVotesResponseData
  | CommitteesListResponseData;

const SOFT_HYPHEN_REGEX = /\u00ad/g;
const BAD_PARAM_MESSAGE_REGEX =
  /\bnot\s+valid\b|\binvalid\b|\bunknown\s+param|\bno\s+related\s+data\b|\brelated\s+data\b|\bbad\s+request\b|\bparameter/i;
const NOT_FOUND_MESSAGE_REGEX =
  /\bnot\s+found\b|\bno\s+[a-z_ -]*entity(?:\s+with\s+id)?\b|\bdoes\s+not\s+exist\b|\bexistiert\s+nicht\b/i;
const FOUR_DIGIT_YEAR_REGEX = /\b(?:19|20|21)\d{2}\b/g;

export function cleanAbgeordnetenwatchText(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const cleaned = raw.replace(SOFT_HYPHEN_REGEX, "").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : undefined;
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
    if (BAD_PARAM_MESSAGE_REGEX.test(statusMessage)) {
      return 400;
    }
    if (NOT_FOUND_MESSAGE_REGEX.test(statusMessage)) {
      return 404;
    }
  }
  return 502;
}

function buildAbgeordnetenwatchApiError(
  status: string,
  rawStatusMessage: string | null | undefined,
): UpstreamHttpError {
  const statusMessage = cleanAbgeordnetenwatchText(rawStatusMessage);
  const httpStatus = mapAbgeordnetenwatchErrorStatus(statusMessage);
  const message =
    statusMessage !== undefined
      ? `Abgeordnetenwatch API error (${status}): ${statusMessage}`
      : `Abgeordnetenwatch API returned non-ok status '${status}'.`;
  return new UpstreamHttpError(httpStatus, message);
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
) {
  return z
    .object({
      meta: abgeordnetenwatchMetaSchema,
      data: z.unknown(),
    })
    .transform((envelope, ctx): { meta: AbgeordnetenwatchMeta; data: T } => {
      if (envelope.meta.status.toLowerCase() !== "ok") {
        throw buildAbgeordnetenwatchApiError(envelope.meta.status, envelope.meta.status_message);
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
});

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

export const rawPoliticianDetailSchema = rawPoliticianSchema
  .extend({
    related_data: z.preprocess(preprocessEmptyPhpArray, rawPoliticianRelatedDataSchema.nullish()),
  })
  .transform((raw, ctx) => {
    const resolvedName = resolvePoliticianName(raw);
    if (resolvedName === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["label"],
        message:
          "Politician detail payload must include a non-empty label or first_name/last_name.",
      });
      return z.NEVER;
    }
    return {
      ...raw,
      resolvedName,
    };
  });

export type RawPoliticianDetail = z.output<typeof rawPoliticianDetailSchema>;

export const rawCommitteeSchema = z.object({
  id: z.number().int().positive(),
  label: z.string().nullish(),
  abgeordnetenwatch_url: z.string().nullish(),
  field_legislature: labeledRefSchema.nullish(),
  field_topics: z.array(labeledRefSchema.nullish()).nullish(),
});

export type RawCommittee = z.infer<typeof rawCommitteeSchema>;

export const rawPollSchema = z.object({
  id: z.number().int().positive(),
  label: z.string().nullish(),
  abgeordnetenwatch_url: z.string().nullish(),
  field_poll_date: z.string().nullish(),
  field_accepted: z.boolean().nullish(),
  field_intro: z.string().nullish(),
  field_legislature: labeledRefSchema.nullish(),
  field_topics: z.array(labeledRefSchema.nullish()).nullish(),
});

export type RawPoll = z.infer<typeof rawPollSchema>;

const rawEmbeddedVoteSchema = z.object({
  id: z.number().int().positive().nullish(),
  vote: z.string().nullish(),
});

const rawPollRelatedDataSchema = z.object({
  votes: z.array(rawEmbeddedVoteSchema.nullish()).nullish(),
});

export const rawPollDetailSchema = rawPollSchema
  .extend({
    related_data: z.preprocess(preprocessEmptyPhpArray, rawPollRelatedDataSchema.nullish()),
  })
  .transform((raw, ctx) => {
    const resolvedTitle = cleanAbgeordnetenwatchText(raw.label);
    if (resolvedTitle === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["label"],
        message: "Poll detail payload must include a non-empty label.",
      });
      return z.NEVER;
    }
    return {
      ...raw,
      resolvedTitle,
    };
  });

export type RawPollDetail = z.output<typeof rawPollDetailSchema>;

const rawVotePollRefSchema = z.object({
  id: z.number().int().positive().nullish(),
  label: z.string().nullish(),
  abgeordnetenwatch_url: z.string().nullish(),
});

export const rawVoteSchema = z.object({
  id: z.number().int().positive(),
  vote: z.string().trim().toLowerCase().pipe(z.enum(ABGEORDNETENWATCH_VOTE_VALUES)),
  reason_no_show: z.string().nullish(),
  reason_no_show_other: z.string().nullish(),
  mandate: labeledRefSchema.nullish(),
  fraction: labeledRefSchema.nullish(),
  poll: rawVotePollRefSchema.nullish(),
  abgeordnetenwatch_url: z.string().nullish(),
});

export type RawVote = z.infer<typeof rawVoteSchema>;

export const politiciansListEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(
  z.array(rawPoliticianSchema),
);
export const politicianDetailEnvelopeSchema =
  createAbgeordnetenwatchEnvelopeSchema(rawPoliticianDetailSchema);
export const pollsListEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(
  z.array(rawPollSchema),
);
export const pollDetailEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(rawPollDetailSchema);
export const votesListEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(
  z.array(rawVoteSchema),
);
export const committeesListEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(
  z.array(rawCommitteeSchema),
);

function buildPoliticianFields(
  raw: RawPolitician,
  name: string,
  includeEducation: boolean,
): NormalizedPoliticianDetail {
  const party = cleanAbgeordnetenwatchText(raw.party?.label);
  const yearOfBirth =
    typeof raw.year_of_birth === "number" &&
    Number.isInteger(raw.year_of_birth) &&
    raw.year_of_birth >= 1800
      ? raw.year_of_birth
      : undefined;
  const education = includeEducation ? cleanAbgeordnetenwatchText(raw.education) : undefined;
  const occupation = cleanAbgeordnetenwatchText(raw.occupation);
  const url = normalizeHttpUrl(cleanAbgeordnetenwatchText(raw.abgeordnetenwatch_url));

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
    const name = resolvePoliticianName(raw);
    if (name !== undefined) {
      items.push(buildPoliticianFields(raw, name, false));
    }
  }
  return items;
}

interface FractionCandidate {
  label: string;
  validFrom: string;
  validUntil: string | undefined;
}

function isPreferredFraction(candidate: FractionCandidate, current: FractionCandidate): boolean {
  const candidateActive = candidate.validUntil === undefined;
  const currentActive = current.validUntil === undefined;
  if (candidateActive !== currentActive) {
    return candidateActive;
  }
  if (
    candidate.validUntil !== undefined &&
    current.validUntil !== undefined &&
    candidate.validUntil !== current.validUntil
  ) {
    return compareCodeUnits(candidate.validUntil, current.validUntil) > 0;
  }
  return compareCodeUnits(candidate.validFrom, current.validFrom) > 0;
}

function selectFractionLabel(memberships: RawMandate["fraction_membership"]): string | undefined {
  let best: FractionCandidate | undefined;
  for (const entry of memberships ?? []) {
    if (entry === null || entry === undefined) {
      continue;
    }
    const label =
      cleanAbgeordnetenwatchText(entry.label) ?? cleanAbgeordnetenwatchText(entry.fraction?.label);
    if (label === undefined) {
      continue;
    }
    const candidate: FractionCandidate = {
      label,
      validFrom: cleanAbgeordnetenwatchText(entry.valid_from) ?? "",
      validUntil: cleanAbgeordnetenwatchText(entry.valid_until),
    };
    if (best === undefined || isPreferredFraction(candidate, best)) {
      best = candidate;
    }
  }
  return best?.label;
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
  recencyYear: number;
  periodYear: number;
  periodId: number;
}

// Pure lexicographic sort key: mandates before candidacies/unknown, then by actual recency year
// (explicit endDate year before nominal parliamentPeriod end year, falling back to startDate year
// or 0 for undated periods), breaking same-year ties by periodYear (so a mandate resigned during a
// newer legislature still outranks the preceding full term), active status, dates, periodId, id.
function compareMandates(a: SortableMandate, b: SortableMandate): number {
  const aIsMandate = a.mandate.type === "mandate" ? 1 : 0;
  const bIsMandate = b.mandate.type === "mandate" ? 1 : 0;
  if (aIsMandate !== bIsMandate) {
    return bIsMandate - aIsMandate;
  }

  if (a.recencyYear !== b.recencyYear) {
    return b.recencyYear - a.recencyYear;
  }

  if (a.periodYear !== b.periodYear) {
    return b.periodYear - a.periodYear;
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
  const politician = buildPoliticianFields(raw, raw.resolvedName, true);
  const rawMandates = raw.related_data?.all_candidacies_mandates ?? [];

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
    const type = cleanAbgeordnetenwatchText(entry.type)?.toLowerCase() ?? "unknown";
    const fraction = selectFractionLabel(entry.fraction_membership);
    const startDate = cleanAbgeordnetenwatchText(entry.start_date);
    const endDate = cleanAbgeordnetenwatchText(entry.end_date);

    const periodYear = extractMaxYear(parliamentPeriod) ?? 0;
    const recencyYear =
      extractMaxYear(endDate) ?? (periodYear > 0 ? periodYear : (extractMaxYear(startDate) ?? 0));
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
      recencyYear,
      periodYear,
      periodId,
    });
  }

  sortable.sort(compareMandates);

  return {
    politician,
    mandates: sortable.map((entry) => entry.mandate),
  };
}

function extractUniqueTopicLabels(
  rawTopics: ReadonlyArray<{ label?: string | null } | null | undefined> | null | undefined,
): string[] {
  const seenTopics = new Set<string>();
  const topics: string[] = [];
  for (const topic of rawTopics ?? []) {
    const label = cleanAbgeordnetenwatchText(topic?.label);
    if (label !== undefined && !seenTopics.has(label)) {
      seenTopics.add(label);
      topics.push(label);
    }
  }
  return topics;
}

function normalizePollIntro(
  rawIntro: string | null | undefined,
  maxChars: number,
): string | undefined {
  const plainText = cleanAbgeordnetenwatchText(stripHtmlToText(rawIntro, { singleLine: true }));
  if (plainText === undefined) {
    return undefined;
  }
  return truncatePlainText(plainText, maxChars).text;
}

function buildPollSummary(
  raw: RawPoll,
  title: string,
  maxIntroChars: number,
): NormalizedPollSummary {
  const date = cleanAbgeordnetenwatchText(raw.field_poll_date) ?? null;
  const accepted = typeof raw.field_accepted === "boolean" ? raw.field_accepted : null;
  const legislature = cleanAbgeordnetenwatchText(raw.field_legislature?.label);
  const topics = extractUniqueTopicLabels(raw.field_topics);
  const intro = normalizePollIntro(raw.field_intro, maxIntroChars);
  const url = normalizeHttpUrl(cleanAbgeordnetenwatchText(raw.abgeordnetenwatch_url));

  return {
    id: raw.id,
    title,
    date,
    accepted,
    ...(legislature !== undefined ? { legislature } : {}),
    topics,
    ...(intro !== undefined ? { intro } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

export function normalizePollList(rawItems: readonly RawPoll[]): NormalizedPollSummary[] {
  const items: NormalizedPollSummary[] = [];
  for (const raw of rawItems) {
    const title = cleanAbgeordnetenwatchText(raw.label);
    if (title !== undefined) {
      items.push(buildPollSummary(raw, title, MAX_POLL_LIST_INTRO_CHARS));
    }
  }
  return items;
}

export function normalizePollDetail(raw: RawPollDetail): {
  poll: NormalizedPollDetail;
  reachedVoteCap: boolean;
} {
  const rawVotes = raw.related_data?.votes ?? [];
  const tallies: PollVoteTallies = {
    yes: 0,
    no: 0,
    abstain: 0,
    noShow: 0,
    total: 0,
  };

  for (const entry of rawVotes) {
    const normalizedVote = cleanAbgeordnetenwatchText(entry?.vote)?.toLowerCase();
    switch (normalizedVote) {
      case "yes":
        tallies.yes += 1;
        tallies.total += 1;
        break;
      case "no":
        tallies.no += 1;
        tallies.total += 1;
        break;
      case "abstain":
        tallies.abstain += 1;
        tallies.total += 1;
        break;
      case "no_show":
        tallies.noShow += 1;
        tallies.total += 1;
        break;
    }
  }

  return {
    poll: {
      ...buildPollSummary(raw, raw.resolvedTitle, MAX_POLL_DETAIL_INTRO_CHARS),
      tallies,
    },
    reachedVoteCap: rawVotes.length >= ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  };
}

export function normalizeVoteList(
  rawItems: readonly RawVote[],
  fallbackPollId?: number,
): NormalizedVote[] {
  const seenIds = new Set<number>();
  const votes: NormalizedVote[] = [];

  for (const raw of rawItems) {
    if (seenIds.has(raw.id)) {
      continue;
    }
    const pollId = raw.poll?.id ?? fallbackPollId;
    if (pollId === undefined) {
      continue;
    }

    seenIds.add(raw.id);
    const reasonNoShow = cleanAbgeordnetenwatchText(raw.reason_no_show);
    const reasonNoShowOther = cleanAbgeordnetenwatchText(raw.reason_no_show_other);
    const mandate = cleanAbgeordnetenwatchText(raw.mandate?.label);
    const fraction = cleanAbgeordnetenwatchText(raw.fraction?.label);
    const pollTitle = cleanAbgeordnetenwatchText(raw.poll?.label);
    const url = normalizeHttpUrl(
      cleanAbgeordnetenwatchText(raw.abgeordnetenwatch_url) ??
        cleanAbgeordnetenwatchText(raw.poll?.abgeordnetenwatch_url),
    );

    votes.push({
      id: raw.id,
      vote: raw.vote,
      ...(reasonNoShow !== undefined ? { reasonNoShow } : {}),
      ...(reasonNoShowOther !== undefined ? { reasonNoShowOther } : {}),
      ...(mandate !== undefined ? { mandate } : {}),
      ...(fraction !== undefined ? { fraction } : {}),
      pollId,
      ...(pollTitle !== undefined ? { pollTitle } : {}),
      ...(url !== undefined ? { url } : {}),
    });
  }

  return votes;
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
    const url = normalizeHttpUrl(cleanAbgeordnetenwatchText(raw.abgeordnetenwatch_url));
    const topics = extractUniqueTopicLabels(raw.field_topics);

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
