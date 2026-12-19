import { z } from "zod";
import { normalizeHttpUrl, stripHtmlToText, truncatePlainText } from "../../core/text.js";
import {
  cleanAbgeordnetenwatchText,
  createAbgeordnetenwatchEnvelopeSchema,
  extractUniqueTopicLabels,
  labeledRefSchema,
  preprocessEmptyPhpArray,
} from "./abgeordnetenwatch-shared.js";

export const ABGEORDNETENWATCH_VOTE_VALUES = ["yes", "no", "abstain", "no_show"] as const;
export type AbgeordnetenwatchVoteValue = (typeof ABGEORDNETENWATCH_VOTE_VALUES)[number];

export const ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP = 1000;
export const MAX_POLL_LIST_INTRO_CHARS = 300;
export const MAX_POLL_DETAIL_INTRO_CHARS = 1200;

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

export const pollsListEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(
  z.array(rawPollSchema),
);
export const pollDetailEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(rawPollDetailSchema);
export const votesListEnvelopeSchema = createAbgeordnetenwatchEnvelopeSchema(
  z.array(rawVoteSchema),
);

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
    const url =
      normalizeHttpUrl(cleanAbgeordnetenwatchText(raw.abgeordnetenwatch_url)) ??
      normalizeHttpUrl(cleanAbgeordnetenwatchText(raw.poll?.abgeordnetenwatch_url));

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
