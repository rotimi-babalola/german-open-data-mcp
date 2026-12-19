import { z } from "zod";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../core/config.js";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import {
  LOBBYREGISTER_API_URL,
  lobbyregisterEnvelopeSchema,
  normalizeLobbyregisterSearch,
  reconcileTruncatedLobbyregisterResult,
} from "./lobbyregister-normalize.js";

export {
  LOBBYIST_IDENTITY_TYPES,
  LOBBYREGISTER_API_URL,
  LOBBYREGISTER_PROFILE_BASE_URL,
  MAX_LOBBYREGISTER_FIELDS_OF_INTEREST,
  MAX_LOBBYREGISTER_FIELD_LABEL_CHARS,
  type LobbyistIdentityType,
  type LobbyregisterResponseData,
  type NormalizedEmployeeCountRange,
  type NormalizedFinancialExpenditureRange,
  type NormalizedLobbyistEntry,
} from "./lobbyregister-normalize.js";

export const LOBBYREGISTER_SOURCE = "lobbyregister.bundestag.de";
export const LOBBYREGISTER_DOCS_URL =
  "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/api-dokumentation";
export const LOBBYREGISTER_TTL_SECONDS = 3600;

export const DEFAULT_LOBBYREGISTER_LIMIT = 10;
export const MAX_LOBBYREGISTER_LIMIT = 25;
export const MAX_LOBBYREGISTER_QUERY_LENGTH = 200;

const querySchema = z
  .string()
  .trim()
  .min(1, "query must not be blank.")
  .max(
    MAX_LOBBYREGISTER_QUERY_LENGTH,
    `query must be at most ${MAX_LOBBYREGISTER_QUERY_LENGTH} characters.`,
  );

const limitSchema = z
  .number()
  .finite()
  .int()
  .min(1)
  .max(MAX_LOBBYREGISTER_LIMIT)
  .default(DEFAULT_LOBBYREGISTER_LIMIT);

const lobbyregisterInputShape = {
  query: querySchema.describe(
    `Search query for registered Bundestag lobbyists by organization name, individual name, or topic (1–${MAX_LOBBYREGISTER_QUERY_LENGTH} characters).`,
  ),
  limit: limitSchema.describe(
    `Maximum number of lobbyist entries to return (integer 1–${MAX_LOBBYREGISTER_LIMIT}, default ${DEFAULT_LOBBYREGISTER_LIMIT}).`,
  ),
};

function buildLobbyregisterRequestUrl(query: string): string {
  const url = new URL(LOBBYREGISTER_API_URL);
  url.searchParams.set("q", query);
  return url.toString();
}

export const lobbyregisterTool = defineTool({
  name: "de_lobbyregister",
  pack: "keyed",
  title: "German Bundestag Lobbyregister Search",
  description:
    "Search registered German Bundestag lobbyists (organizations and individuals) via the official Bundestag Lobbyregister API v2 by name or topic, returning register number, identity type, legal form, fields of interest, staff and financial expenditure ranges, and public profile URL. Requires a Bundestag Lobbyregister API key.",
  source: LOBBYREGISTER_SOURCE,
  requiredKey: "lobbyregister",
  docsUrl: LOBBYREGISTER_DOCS_URL,
  inputSchema: lobbyregisterInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const resolvedKey = ctx.config.keys.lobbyregister?.trim();
    if (!resolvedKey) {
      return formatToolError(
        new UpstreamHttpError(
          401,
          `Bundestag Lobbyregister API key is required for de_lobbyregister. Provide it via HTTP header ${KEY_HEADERS.lobbyregister} or environment variable ${KEY_ENV_VARS.lobbyregister}.`,
        ),
        {
          source: LOBBYREGISTER_SOURCE,
          hint: `Obtain a Bundestag Lobbyregister API key at ${LOBBYREGISTER_DOCS_URL} and pass it via ${KEY_HEADERS.lobbyregister} (HTTP header) or ${KEY_ENV_VARS.lobbyregister} (env var).`,
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }

    const requestUrl = buildLobbyregisterRequestUrl(input.query);
    const response = await ctx.http.fetchJson(requestUrl, {
      schema: lobbyregisterEnvelopeSchema,
      headers: { Authorization: `ApiKey ${resolvedKey}` },
      ttlSeconds: LOBBYREGISTER_TTL_SECONDS,
      apiKey: resolvedKey,
      keyed: true,
    });

    const data = normalizeLobbyregisterSearch(response.data, input.query, input.limit);

    return formatToolResult({
      source: LOBBYREGISTER_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data,
      onTruncate: reconcileTruncatedLobbyregisterResult,
    });
  },
});
