import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import {
  committeesListEnvelopeSchema,
  normalizeCommitteeList,
  normalizePoliticianDetail,
  normalizePoliticianList,
  politicianDetailEnvelopeSchema,
  politiciansListEnvelopeSchema,
  type CommitteesListResponseData,
  type PoliticianDetailResponseData,
  type PoliticiansListResponseData,
} from "./abgeordnetenwatch-normalize.js";
import {
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  normalizePollDetail,
  normalizePollList,
  normalizeVoteList,
  pollDetailEnvelopeSchema,
  pollsListEnvelopeSchema,
  votesListEnvelopeSchema,
  type PollDetailResponseData,
  type PoliticianVotesResponseData,
  type PollsListResponseData,
  type VoteLookupResponseData,
} from "./abgeordnetenwatch-polls-normalize.js";
import {
  ABGEORDNETENWATCH_RESOURCES,
  extractTotalAvailable,
  type AbgeordnetenwatchMeta,
  type AbgeordnetenwatchResource,
} from "./abgeordnetenwatch-shared.js";

export type PoliticiansVotesResponseData =
  | PoliticiansListResponseData
  | PoliticianDetailResponseData
  | PollsListResponseData
  | PollDetailResponseData
  | VoteLookupResponseData
  | PoliticianVotesResponseData
  | CommitteesListResponseData;

export {
  ABGEORDNETENWATCH_RESOURCES,
  type AbgeordnetenwatchResource,
} from "./abgeordnetenwatch-shared.js";
export {
  type CommitteesListResponseData,
  type NormalizedCommitteeSummary,
  type NormalizedMandate,
  type NormalizedPoliticianDetail,
  type NormalizedPoliticianSummary,
  type PoliticianDetailResponseData,
  type PoliticiansListResponseData,
} from "./abgeordnetenwatch-normalize.js";
export {
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_VOTE_VALUES,
  MAX_POLL_DETAIL_INTRO_CHARS,
  MAX_POLL_LIST_INTRO_CHARS,
  type AbgeordnetenwatchVoteValue,
  type NormalizedPollDetail,
  type NormalizedPollSummary,
  type NormalizedVote,
  type PollDetailResponseData,
  type PollVoteTallies,
  type PoliticianVotesResponseData,
  type PollsListResponseData,
  type VoteLookupResponseData,
} from "./abgeordnetenwatch-polls-normalize.js";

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

const LIMIT_TYPE_ERROR = `limit must be an integer between 1 and ${MAX_ABGEORDNETENWATCH_LIMIT}.`;
const LIMIT_RANGE_ERROR = `limit must be between 1 and ${MAX_ABGEORDNETENWATCH_LIMIT}.`;

const POLLS_LIST_NOTE =
  "Pass pollId with resource: 'polls' to view aggregated yes/no/abstain/noShow vote tallies, or pass both pollId and politicianId to look up an individual politician's vote.";
const POLL_VOTE_CAP_NOTE = `Abgeordnetenwatch embeds at most ${ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP.toLocaleString("en-US")} votes in related_data; tallies reflect the first ${ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP.toLocaleString("en-US")} embedded votes and may be incomplete for this poll. Pass both pollId and politicianId to look up an individual politician's vote.`;

const positiveIntIdSchema = (fieldName: string) => {
  const message = `${fieldName} must be a positive integer (>= 1).`;
  return z.number({ invalid_type_error: message }).finite(message).int(message).min(1, message);
};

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

interface ListOperationInput {
  operation: "list";
  resource: AbgeordnetenwatchResource;
  query?: string;
  limit: number;
}

type ValidatedPoliticiansVotesInput =
  | { operation: "politician_detail"; politicianId: number; limit: number }
  | { operation: "poll_detail"; pollId: number }
  | {
      operation: "vote_lookup";
      resource: "politicians" | "polls";
      politicianId: number;
      pollId: number;
      limit: number;
    }
  | { operation: "politician_votes"; politicianId: number; limit: number }
  | ListOperationInput;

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
    politicianId: positiveIntIdSchema("politicianId").optional(),
    pollId: positiveIntIdSchema("pollId").optional(),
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
    const addValidationIssue = (path: [string], message: string) => {
      hasError = true;
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    };

    if (data.resource === "committees") {
      if (data.politicianId !== undefined) {
        addValidationIssue(
          ["politicianId"],
          "ID filters do not apply to resource 'committees'. Omit politicianId (and optionally pass query) to search committees, or use resource: 'politicians' or 'polls' for ID lookups.",
        );
      }
      if (data.pollId !== undefined) {
        addValidationIssue(
          ["pollId"],
          "ID filters do not apply to resource 'committees'. Omit pollId (and optionally pass query) to search committees, or use resource: 'polls' to inspect a poll by ID.",
        );
      }
    }

    if (
      data.resource === "politicians" &&
      data.pollId !== undefined &&
      data.politicianId === undefined
    ) {
      addValidationIssue(
        ["pollId"],
        "pollId cannot be used alone with resource 'politicians'. Either set resource: 'polls' to inspect that poll's tallies, or pass both politicianId and pollId to look up an individual politician's vote.",
      );
    }

    if (
      data.query !== undefined &&
      (data.politicianId !== undefined || data.pollId !== undefined)
    ) {
      addValidationIssue(
        ["query"],
        "query is for list searches and cannot be combined with exact ID lookups (politicianId or pollId). Pass either query or ID filters, not both.",
      );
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
        operation: "vote_lookup",
        resource: data.resource,
        politicianId: data.politicianId,
        pollId: data.pollId,
        limit: data.limit,
      };
    }

    if (data.resource === "politicians" && data.politicianId !== undefined) {
      return { operation: "politician_detail", politicianId: data.politicianId, limit: data.limit };
    }
    if (data.resource === "polls" && data.pollId !== undefined) {
      return { operation: "poll_detail", pollId: data.pollId };
    }
    if (data.resource === "polls" && data.politicianId !== undefined) {
      return { operation: "politician_votes", politicianId: data.politicianId, limit: data.limit };
    }

    return {
      operation: "list",
      resource: data.resource,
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

async function fetchAbgeordnetenwatch<TData>(
  params: {
    url: string;
    schema: z.ZodType<TData, z.ZodTypeDef, unknown>;
    notFoundHint?: string;
    toData: (data: TData) => PoliticiansVotesResponseData;
  },
  ctx: ToolContext,
) {
  try {
    const response = await ctx.http.fetchJson(params.url, {
      schema: params.schema,
      ttlSeconds: ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
    });
    return formatToolResult({
      source: ABGEORDNETENWATCH_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: params.toData(response.data),
    });
  } catch (error: unknown) {
    if (
      params.notFoundHint !== undefined &&
      error instanceof UpstreamHttpError &&
      error.status === 404
    ) {
      return formatToolError(error, {
        source: ABGEORDNETENWATCH_SOURCE,
        hint: params.notFoundHint,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }
    throw error;
  }
}

interface ListBase {
  mode: "list";
  query?: string;
  totalAvailable?: number;
  count: number;
}

type ListExecutor = (
  input: ListOperationInput,
  ctx: ToolContext,
) => ReturnType<typeof fetchAbgeordnetenwatch>;

function createListExecutor<TRaw, TNormalized, TRes extends PoliticiansVotesResponseData>(
  resource: AbgeordnetenwatchResource,
  schema: z.ZodType<{ meta: AbgeordnetenwatchMeta; data: TRaw[] }, z.ZodTypeDef, unknown>,
  normalize: (items: readonly TRaw[]) => TNormalized[],
  wrap: (base: ListBase, items: TNormalized[]) => TRes,
): ListExecutor {
  return (input, ctx) =>
    fetchAbgeordnetenwatch(
      {
        url: buildCollectionUrl(resource, input.query),
        schema,
        toData: (envelope) => {
          const items = normalize(envelope.data).slice(0, input.limit);
          const totalAvailable = extractTotalAvailable(envelope.meta);
          return wrap(
            {
              mode: "list",
              ...(input.query !== undefined ? { query: input.query } : {}),
              ...(totalAvailable !== undefined ? { totalAvailable } : {}),
              count: items.length,
            },
            items,
          );
        },
      },
      ctx,
    );
}

const LIST_EXECUTORS: Record<AbgeordnetenwatchResource, ListExecutor> = {
  politicians: createListExecutor(
    "politicians",
    politiciansListEnvelopeSchema,
    normalizePoliticianList,
    (base, items) => ({ ...base, resource: "politicians", items }),
  ),
  polls: createListExecutor("polls", pollsListEnvelopeSchema, normalizePollList, (base, items) => ({
    ...base,
    resource: "polls",
    items,
    note: POLLS_LIST_NOTE,
  })),
  committees: createListExecutor(
    "committees",
    committeesListEnvelopeSchema,
    normalizeCommitteeList,
    (base, items) => ({ ...base, resource: "committees", items }),
  ),
};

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
    switch (input.operation) {
      case "list":
        return LIST_EXECUTORS[input.resource](input, ctx);
      case "politician_detail":
        return fetchAbgeordnetenwatch(
          {
            url: `${ABGEORDNETENWATCH_API_BASE_URL}/politicians/${input.politicianId}?related_data=${POLITICIAN_DETAIL_RELATED_DATA}`,
            schema: politicianDetailEnvelopeSchema,
            notFoundHint: `No politician found with politicianId ${input.politicianId}. Search by name first using resource: "politicians" with query.`,
            toData: (envelope) => {
              const { politician, mandates } = normalizePoliticianDetail(envelope.data);
              return {
                resource: "politicians",
                mode: "detail",
                politician,
                mandateCount: mandates.length,
                mandates: mandates.slice(0, input.limit),
              };
            },
          },
          ctx,
        );
      case "poll_detail":
        return fetchAbgeordnetenwatch(
          {
            url: `${ABGEORDNETENWATCH_API_BASE_URL}/polls/${input.pollId}?related_data=votes`,
            schema: pollDetailEnvelopeSchema,
            notFoundHint: `No poll found with pollId ${input.pollId}. Search polls first using resource: "polls" with query.`,
            toData: (envelope) => {
              const { poll, reachedVoteCap } = normalizePollDetail(envelope.data);
              return {
                resource: "polls",
                mode: "detail",
                poll,
                ...(reachedVoteCap ? { note: POLL_VOTE_CAP_NOTE } : {}),
              };
            },
          },
          ctx,
        );
      case "vote_lookup":
        return fetchAbgeordnetenwatch(
          {
            url: buildVotesUrl(input.politicianId, input.pollId),
            schema: votesListEnvelopeSchema,
            toData: (envelope) => {
              const votes = normalizeVoteList(envelope.data, input.pollId).slice(0, input.limit);
              const found = votes.length > 0;
              return {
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
              };
            },
          },
          ctx,
        );
      case "politician_votes":
        return fetchAbgeordnetenwatch(
          {
            url: buildVotesUrl(input.politicianId),
            schema: votesListEnvelopeSchema,
            toData: (envelope) => {
              const votes = normalizeVoteList(envelope.data).slice(0, input.limit);
              const totalAvailable = extractTotalAvailable(envelope.meta);
              return {
                resource: "polls",
                mode: "politician_votes",
                politicianId: input.politicianId,
                ...(totalAvailable !== undefined ? { totalAvailable } : {}),
                count: votes.length,
                votes,
              };
            },
          },
          ctx,
        );
    }
  },
});
