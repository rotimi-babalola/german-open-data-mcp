import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import {
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_RESOURCES,
  ABGEORDNETENWATCH_VOTE_VALUES,
  MAX_POLL_DETAIL_INTRO_CHARS,
  MAX_POLL_LIST_INTRO_CHARS,
  committeesListEnvelopeSchema,
  extractTotalAvailable,
  normalizeCommitteeList,
  normalizePollDetail,
  normalizePollList,
  normalizePoliticianDetail,
  normalizePoliticianList,
  normalizeVoteList,
  pollDetailEnvelopeSchema,
  politicianDetailEnvelopeSchema,
  politiciansListEnvelopeSchema,
  pollsListEnvelopeSchema,
  votesListEnvelopeSchema,
  type AbgeordnetenwatchMeta,
  type AbgeordnetenwatchResource,
  type AbgeordnetenwatchVoteValue,
  type CommitteesListResponseData,
  type NormalizedCommitteeSummary,
  type NormalizedMandate,
  type NormalizedPollDetail,
  type NormalizedPollSummary,
  type NormalizedPoliticianDetail,
  type NormalizedPoliticianSummary,
  type NormalizedVote,
  type PollDetailResponseData,
  type PollVoteTallies,
  type PoliticianDetailResponseData,
  type PoliticianVotesResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
  type PollsListResponseData,
  type RawCommittee,
  type RawPoll,
  type RawPolitician,
  type VoteLookupResponseData,
} from "./abgeordnetenwatch-normalize.js";

export {
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_RESOURCES,
  ABGEORDNETENWATCH_VOTE_VALUES,
  MAX_POLL_DETAIL_INTRO_CHARS,
  MAX_POLL_LIST_INTRO_CHARS,
  type AbgeordnetenwatchResource,
  type AbgeordnetenwatchVoteValue,
  type CommitteesListResponseData,
  type NormalizedCommitteeSummary,
  type NormalizedMandate,
  type NormalizedPollDetail,
  type NormalizedPollSummary,
  type NormalizedPoliticianDetail,
  type NormalizedPoliticianSummary,
  type NormalizedVote,
  type PollDetailResponseData,
  type PollVoteTallies,
  type PoliticianDetailResponseData,
  type PoliticianVotesResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
  type PollsListResponseData,
  type VoteLookupResponseData,
};

export const ABGEORDNETENWATCH_SOURCE = "abgeordnetenwatch.de";
export const ABGEORDNETENWATCH_API_BASE_URL = "https://www.abgeordnetenwatch.de/api/v2";
export const ABGEORDNETENWATCH_CACHE_TTL_SECONDS = 1800;
export const DEFAULT_ABGEORDNETENWATCH_LIMIT = 10;
export const MAX_ABGEORDNETENWATCH_LIMIT = 25;
export const MAX_ABGEORDNETENWATCH_QUERY_LENGTH = 200;
export const ABGEORDNETENWATCH_RANGE_END = 25;

// Live verification against Abgeordnetenwatch API v2.11.0 (?related_data=show_information)
// confirms `all_candidacies_mandates` is the supported key (while `candidacies_mandates` is
// rejected by upstream with meta.status: "error").
const POLITICIAN_DETAIL_RELATED_DATA = "all_candidacies_mandates";

const POLITICIAN_ID_ERROR = "politicianId must be a positive integer (>= 1).";
const POLL_ID_ERROR = "pollId must be a positive integer (>= 1).";
const LIMIT_TYPE_ERROR = `limit must be an integer between 1 and ${MAX_ABGEORDNETENWATCH_LIMIT}.`;
const LIMIT_RANGE_ERROR = `limit must be between 1 and ${MAX_ABGEORDNETENWATCH_LIMIT}.`;

const POLLS_LIST_NOTE =
  "Pass pollId with resource: 'polls' to view aggregated yes/no/abstain/noShow vote tallies, or pass both pollId and politicianId to look up an individual politician's vote.";
const POLL_VOTE_CAP_NOTE = `Abgeordnetenwatch embeds at most ${ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP.toLocaleString("en-US")} votes in related_data; tallies reflect the first ${ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP.toLocaleString("en-US")} embedded votes and may be incomplete for this poll. Pass both pollId and politicianId to look up an individual politician's vote.`;

const politiciansVotesInputShape = {
  resource: z
    .string()
    .describe("Abgeordnetenwatch resource to query: 'politicians', 'polls', or 'committees'."),
  query: z
    .string()
    .optional()
    .describe(
      "Optional name/title search filter (1–200 chars; for list searches only, cannot be combined with politicianId or pollId).",
    ),
  politicianId: z
    .number()
    .optional()
    .describe(
      "Optional positive integer Abgeordnetenwatch politician ID. Use with resource 'politicians' for profile/mandates, resource 'polls' for recent votes, or combined with pollId for an individual vote lookup.",
    ),
  pollId: z
    .number()
    .optional()
    .describe(
      "Optional positive integer Abgeordnetenwatch poll ID. Use with resource 'polls' for vote tallies, or combined with politicianId (under 'polls' or 'politicians') for an individual politician's vote.",
    ),
  limit: z
    .number()
    .optional()
    .describe(
      `Maximum number of items, mandates, or votes to return (integer 1–${MAX_ABGEORDNETENWATCH_LIMIT}, default ${DEFAULT_ABGEORDNETENWATCH_LIMIT}).`,
    ),
};

interface PoliticianDetailInput {
  resource: "politicians";
  mode: "detail";
  politicianId: number;
  limit: number;
}

interface PollDetailInput {
  resource: "polls";
  mode: "detail";
  pollId: number;
  limit: number;
}

interface VoteLookupInput {
  resource: "politicians" | "polls";
  mode: "vote_lookup";
  politicianId: number;
  pollId: number;
  limit: number;
}

interface PoliticianVotesInput {
  resource: "polls";
  mode: "politician_votes";
  politicianId: number;
  limit: number;
}

interface ListResourceInput {
  resource: AbgeordnetenwatchResource;
  mode: "list";
  query?: string;
  limit: number;
}

type ValidatedPoliticiansVotesInput =
  | PoliticianDetailInput
  | PollDetailInput
  | VoteLookupInput
  | PoliticianVotesInput
  | ListResourceInput;

const validatedPoliticiansVotesInputSchema = z
  .object({
    resource: z.enum(ABGEORDNETENWATCH_RESOURCES, {
      errorMap: () => ({
        message: `resource must be one of ${ABGEORDNETENWATCH_RESOURCES.map((r) => `'${r}'`).join(", ")}.`,
      }),
    }),
    query: z
      .string({ invalid_type_error: "query must be a non-empty string." })
      .trim()
      .min(1, "query must not be blank.")
      .max(
        MAX_ABGEORDNETENWATCH_QUERY_LENGTH,
        `query must be at most ${MAX_ABGEORDNETENWATCH_QUERY_LENGTH} characters.`,
      )
      .optional(),
    politicianId: z
      .number({ invalid_type_error: POLITICIAN_ID_ERROR })
      .finite(POLITICIAN_ID_ERROR)
      .int(POLITICIAN_ID_ERROR)
      .min(1, POLITICIAN_ID_ERROR)
      .optional(),
    pollId: z
      .number({ invalid_type_error: POLL_ID_ERROR })
      .finite(POLL_ID_ERROR)
      .int(POLL_ID_ERROR)
      .min(1, POLL_ID_ERROR)
      .optional(),
    limit: z
      .number({ invalid_type_error: LIMIT_TYPE_ERROR })
      .finite(LIMIT_TYPE_ERROR)
      .int(LIMIT_TYPE_ERROR)
      .min(1, LIMIT_RANGE_ERROR)
      .max(MAX_ABGEORDNETENWATCH_LIMIT, LIMIT_RANGE_ERROR)
      .optional()
      .default(DEFAULT_ABGEORDNETENWATCH_LIMIT),
  })
  .transform((data, ctx): ValidatedPoliticiansVotesInput => {
    let hasError = false;

    if (data.resource === "committees") {
      if (data.politicianId !== undefined) {
        hasError = true;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["politicianId"],
          message:
            "ID filters do not apply to resource 'committees'. Omit politicianId (and optionally pass query) to search committees, or use resource: 'politicians' or 'polls' for ID lookups.",
        });
      }
      if (data.pollId !== undefined) {
        hasError = true;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pollId"],
          message:
            "ID filters do not apply to resource 'committees'. Omit pollId (and optionally pass query) to search committees, or use resource: 'polls' to inspect a poll by ID.",
        });
      }
    }

    if (
      data.resource === "politicians" &&
      data.pollId !== undefined &&
      data.politicianId === undefined
    ) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pollId"],
        message:
          "pollId cannot be used alone with resource 'politicians'. Either set resource: 'polls' to inspect that poll's tallies, or pass both politicianId and pollId to look up an individual politician's vote.",
      });
    }

    if (
      data.query !== undefined &&
      (data.politicianId !== undefined || data.pollId !== undefined)
    ) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["query"],
        message:
          "query is for list searches and cannot be combined with exact ID lookups (politicianId or pollId). Pass either query or ID filters, not both.",
      });
    }

    if (hasError) {
      return z.NEVER;
    }

    if (
      (data.resource === "politicians" || data.resource === "polls") &&
      data.politicianId !== undefined &&
      data.pollId !== undefined
    ) {
      return {
        resource: data.resource,
        mode: "vote_lookup",
        politicianId: data.politicianId,
        pollId: data.pollId,
        limit: data.limit,
      };
    }

    if (data.resource === "politicians" && data.politicianId !== undefined) {
      return {
        resource: "politicians",
        mode: "detail",
        politicianId: data.politicianId,
        limit: data.limit,
      };
    }

    if (data.resource === "polls" && data.pollId !== undefined) {
      return {
        resource: "polls",
        mode: "detail",
        pollId: data.pollId,
        limit: data.limit,
      };
    }

    if (data.resource === "polls" && data.politicianId !== undefined) {
      return {
        resource: "polls",
        mode: "politician_votes",
        politicianId: data.politicianId,
        limit: data.limit,
      };
    }

    return {
      resource: data.resource,
      mode: "list",
      ...(data.query !== undefined ? { query: data.query } : {}),
      limit: data.limit,
    };
  });

function buildCollectionUrl(endpoint: AbgeordnetenwatchResource, query?: string): string {
  const url = new URL(`${ABGEORDNETENWATCH_API_BASE_URL}/${endpoint}`);
  url.searchParams.set("range_start", "0");
  url.searchParams.set("range_end", String(ABGEORDNETENWATCH_RANGE_END));
  if (endpoint === "polls") {
    url.searchParams.set("sort_by", "field_poll_date");
    url.searchParams.set("sort_direction", "desc");
  }
  if (query !== undefined) {
    url.searchParams.set("label[cn]", query);
  }
  return url.toString();
}

function buildVotesUrl(politicianId: number, pollId?: number): string {
  const url = new URL(`${ABGEORDNETENWATCH_API_BASE_URL}/votes`);
  if (pollId !== undefined) {
    url.searchParams.set("poll", String(pollId));
  }
  url.searchParams.set("mandate[entity.politician.entity.id]", String(politicianId));
  url.searchParams.set("range_start", "0");
  url.searchParams.set("range_end", String(ABGEORDNETENWATCH_RANGE_END));
  return url.toString();
}

interface ListResourceSpec<TRaw, TNormalized, TResource extends AbgeordnetenwatchResource> {
  readonly resource: TResource;
  readonly schema: z.ZodType<{ meta: AbgeordnetenwatchMeta; data: TRaw[] }, z.ZodTypeDef, unknown>;
  readonly normalize: (items: readonly TRaw[]) => TNormalized[];
  readonly note?: string;
}

const LIST_RESOURCE_SPECS = {
  politicians: {
    resource: "politicians",
    schema: politiciansListEnvelopeSchema,
    normalize: normalizePoliticianList,
  } satisfies ListResourceSpec<RawPolitician, NormalizedPoliticianSummary, "politicians">,
  polls: {
    resource: "polls",
    schema: pollsListEnvelopeSchema,
    normalize: normalizePollList,
    note: POLLS_LIST_NOTE,
  } satisfies ListResourceSpec<RawPoll, NormalizedPollSummary, "polls">,
  committees: {
    resource: "committees",
    schema: committeesListEnvelopeSchema,
    normalize: normalizeCommitteeList,
  } satisfies ListResourceSpec<RawCommittee, NormalizedCommitteeSummary, "committees">,
} as const;

async function executePoliticianDetail(input: PoliticianDetailInput, ctx: ToolContext) {
  const url = `${ABGEORDNETENWATCH_API_BASE_URL}/politicians/${input.politicianId}?related_data=${POLITICIAN_DETAIL_RELATED_DATA}`;
  try {
    const response = await ctx.http.fetchJson(url, {
      schema: politicianDetailEnvelopeSchema,
      ttlSeconds: ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
    });
    const { politician, mandates: allMandates } = normalizePoliticianDetail(response.data.data);
    const mandates = allMandates.slice(0, input.limit);

    return formatToolResult({
      source: ABGEORDNETENWATCH_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        resource: "politicians",
        mode: "detail",
        politician,
        mandateCount: allMandates.length,
        mandates,
      } satisfies PoliticianDetailResponseData,
    });
  } catch (error: unknown) {
    if (error instanceof UpstreamHttpError && error.status === 404) {
      return formatToolError(error, {
        source: ABGEORDNETENWATCH_SOURCE,
        hint: `No politician found with politicianId ${input.politicianId}. Search by name first using resource: "politicians" with query.`,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }
    throw error;
  }
}

async function executePollDetail(input: PollDetailInput, ctx: ToolContext) {
  const url = `${ABGEORDNETENWATCH_API_BASE_URL}/polls/${input.pollId}?related_data=votes`;
  try {
    const response = await ctx.http.fetchJson(url, {
      schema: pollDetailEnvelopeSchema,
      ttlSeconds: ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
    });
    const { poll, reachedVoteCap } = normalizePollDetail(response.data.data);

    return formatToolResult({
      source: ABGEORDNETENWATCH_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        resource: "polls",
        mode: "detail",
        poll,
        ...(reachedVoteCap ? { note: POLL_VOTE_CAP_NOTE } : {}),
      } satisfies PollDetailResponseData,
    });
  } catch (error: unknown) {
    if (error instanceof UpstreamHttpError && error.status === 404) {
      return formatToolError(error, {
        source: ABGEORDNETENWATCH_SOURCE,
        hint: `No poll found with pollId ${input.pollId}. Search polls first using resource: "polls" with query.`,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }
    throw error;
  }
}

async function executeVoteLookup(input: VoteLookupInput, ctx: ToolContext) {
  const url = buildVotesUrl(input.politicianId, input.pollId);
  const response = await ctx.http.fetchJson(url, {
    schema: votesListEnvelopeSchema,
    ttlSeconds: ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
  });
  const votes = normalizeVoteList(response.data.data, input.pollId).slice(0, input.limit);
  const found = votes.length > 0;

  return formatToolResult({
    source: ABGEORDNETENWATCH_SOURCE,
    retrievedAt: response.retrievedAt,
    cached: response.cached,
    maxResponseChars: ctx.config.maxResponseChars,
    data: {
      resource: input.resource,
      mode: "vote_lookup",
      politicianId: input.politicianId,
      pollId: input.pollId,
      found,
      count: votes.length,
      votes,
      ...(!found
        ? {
            note: `No recorded vote found for politicianId ${input.politicianId} on pollId ${input.pollId}. The politician may not have held a voting mandate in that parliament period, or the IDs may not match.`,
          }
        : {}),
    } satisfies VoteLookupResponseData,
  });
}

async function executePoliticianVotes(input: PoliticianVotesInput, ctx: ToolContext) {
  const url = buildVotesUrl(input.politicianId);
  const response = await ctx.http.fetchJson(url, {
    schema: votesListEnvelopeSchema,
    ttlSeconds: ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
  });
  const votes = normalizeVoteList(response.data.data).slice(0, input.limit);
  const totalAvailable = extractTotalAvailable(response.data.meta);

  return formatToolResult({
    source: ABGEORDNETENWATCH_SOURCE,
    retrievedAt: response.retrievedAt,
    cached: response.cached,
    maxResponseChars: ctx.config.maxResponseChars,
    data: {
      resource: "polls",
      mode: "politician_votes",
      politicianId: input.politicianId,
      ...(totalAvailable !== undefined ? { totalAvailable } : {}),
      count: votes.length,
      votes,
    } satisfies PoliticianVotesResponseData,
  });
}

async function executeListResource<TRaw, TNormalized, TResource extends AbgeordnetenwatchResource>(
  spec: ListResourceSpec<TRaw, TNormalized, TResource>,
  input: ListResourceInput,
  ctx: ToolContext,
) {
  const url = buildCollectionUrl(spec.resource, input.query);
  const response = await ctx.http.fetchJson(url, {
    schema: spec.schema,
    ttlSeconds: ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
  });
  const items = spec.normalize(response.data.data).slice(0, input.limit);
  const totalAvailable = extractTotalAvailable(response.data.meta);

  return formatToolResult({
    source: ABGEORDNETENWATCH_SOURCE,
    retrievedAt: response.retrievedAt,
    cached: response.cached,
    maxResponseChars: ctx.config.maxResponseChars,
    data: {
      resource: spec.resource,
      mode: "list" as const,
      ...(input.query !== undefined ? { query: input.query } : {}),
      ...(totalAvailable !== undefined ? { totalAvailable } : {}),
      count: items.length,
      items,
      ...(spec.note !== undefined ? { note: spec.note } : {}),
    },
  });
}

export const politiciansVotesTool = defineTool({
  name: "de_politicians_votes",
  pack: "civic",
  title: "German Politicians, Roll-Call Polls, Votes & Committees (Abgeordnetenwatch)",
  description:
    "Search German politicians, inspect politician profiles with parliamentary mandates, browse roll-call polls and aggregated vote tallies, look up individual politician votes or voting history, and list parliamentary committees via Abgeordnetenwatch API v2 (abgeordnetenwatch.de).",
  source: ABGEORDNETENWATCH_SOURCE,
  inputSchema: politiciansVotesInputShape,
  validateInput: validatedPoliticiansVotesInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    switch (input.mode) {
      case "vote_lookup":
        return executeVoteLookup(input, ctx);
      case "politician_votes":
        return executePoliticianVotes(input, ctx);
      case "detail":
        return input.resource === "polls"
          ? executePollDetail(input, ctx)
          : executePoliticianDetail(input, ctx);
      case "list":
        switch (input.resource) {
          case "polls":
            return executeListResource(LIST_RESOURCE_SPECS.polls, input, ctx);
          case "committees":
            return executeListResource(LIST_RESOURCE_SPECS.committees, input, ctx);
          case "politicians":
            return executeListResource(LIST_RESOURCE_SPECS.politicians, input, ctx);
        }
    }
  },
});
