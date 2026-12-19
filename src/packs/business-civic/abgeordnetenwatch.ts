import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import {
  ABGEORDNETENWATCH_RESOURCES,
  committeesListEnvelopeSchema,
  extractTotalAvailable,
  normalizeCommitteeList,
  normalizePoliticianDetail,
  normalizePoliticianList,
  politicianDetailEnvelopeSchema,
  politiciansListEnvelopeSchema,
  type AbgeordnetenwatchMeta,
  type AbgeordnetenwatchResource,
  type CommitteesListResponseData,
  type NormalizedCommitteeSummary,
  type NormalizedMandate,
  type NormalizedPoliticianDetail,
  type NormalizedPoliticianSummary,
  type PoliticianDetailResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
  type RawCommittee,
  type RawPolitician,
} from "./abgeordnetenwatch-normalize.js";

export {
  ABGEORDNETENWATCH_RESOURCES,
  type AbgeordnetenwatchResource,
  type CommitteesListResponseData,
  type NormalizedCommitteeSummary,
  type NormalizedMandate,
  type NormalizedPoliticianDetail,
  type NormalizedPoliticianSummary,
  type PoliticianDetailResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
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
const LIMIT_TYPE_ERROR = `limit must be an integer between 1 and ${MAX_ABGEORDNETENWATCH_LIMIT}.`;
const LIMIT_RANGE_ERROR = `limit must be between 1 and ${MAX_ABGEORDNETENWATCH_LIMIT}.`;

const politiciansVotesInputShape = {
  resource: z
    .string()
    .describe("Abgeordnetenwatch resource to query: 'politicians' or 'committees'."),
  query: z
    .string()
    .optional()
    .describe(
      "Optional name search filter (1–200 chars; for list searches only, cannot be combined with politicianId).",
    ),
  politicianId: z
    .number()
    .optional()
    .describe(
      "Optional positive integer Abgeordnetenwatch politician ID for detailed profile and mandates (for resource 'politicians' only).",
    ),
  limit: z
    .number()
    .optional()
    .describe(
      `Maximum number of items or mandates to return (integer 1–${MAX_ABGEORDNETENWATCH_LIMIT}, default ${DEFAULT_ABGEORDNETENWATCH_LIMIT}).`,
    ),
};

interface PoliticianDetailInput {
  resource: "politicians";
  mode: "detail";
  politicianId: number;
  limit: number;
}

interface ListResourceInput {
  resource: AbgeordnetenwatchResource;
  mode: "list";
  query?: string;
  limit: number;
}

type ValidatedPoliticiansVotesInput = PoliticianDetailInput | ListResourceInput;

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

    if (data.resource === "committees" && data.politicianId !== undefined) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["politicianId"],
        message:
          "ID filters do not apply to resource 'committees'. Omit politicianId (and optionally pass query) to search committees, or use resource: 'politicians' to inspect a politician by ID.",
      });
    }

    if (data.query !== undefined && data.politicianId !== undefined) {
      hasError = true;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["query"],
        message:
          "query is for list searches and cannot be combined with exact politicianId lookups. Pass either query or politicianId, not both.",
      });
    }

    if (hasError) {
      return z.NEVER;
    }

    if (data.resource === "politicians" && data.politicianId !== undefined) {
      return {
        resource: "politicians",
        mode: "detail",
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
  if (query !== undefined) {
    url.searchParams.set("label[cn]", query);
  }
  return url.toString();
}

interface ListResourceSpec<TRaw, TNormalized, TResource extends AbgeordnetenwatchResource> {
  readonly resource: TResource;
  readonly schema: z.ZodType<{ meta: AbgeordnetenwatchMeta; data: TRaw[] }, z.ZodTypeDef, unknown>;
  readonly normalize: (items: readonly TRaw[]) => TNormalized[];
}

const LIST_RESOURCE_SPECS = {
  politicians: {
    resource: "politicians",
    schema: politiciansListEnvelopeSchema,
    normalize: normalizePoliticianList,
  } satisfies ListResourceSpec<RawPolitician, NormalizedPoliticianSummary, "politicians">,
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
    },
  });
}

export const politiciansVotesTool = defineTool({
  name: "de_politicians_votes",
  pack: "civic",
  title: "German Politicians & Committees (Abgeordnetenwatch)",
  description:
    "Search German politicians, inspect politician profiles with parliamentary mandates, and browse parliamentary committees via Abgeordnetenwatch API v2 (abgeordnetenwatch.de).",
  source: ABGEORDNETENWATCH_SOURCE,
  inputSchema: politiciansVotesInputShape,
  validateInput: validatedPoliticiansVotesInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    if (input.mode === "detail") {
      return executePoliticianDetail(input, ctx);
    }
    if (input.resource === "committees") {
      return executeListResource(LIST_RESOURCE_SPECS.committees, input, ctx);
    }
    return executeListResource(LIST_RESOURCE_SPECS.politicians, input, ctx);
  },
});
