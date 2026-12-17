import { z } from "zod";
import { ToolInputError } from "../../core/errors.js";
import { formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
} from "../../core/registry.js";
import { extractHtmlSections } from "./html.js";
import { latestIsoTimestamp } from "./shared.js";
import {
  createTravelDetailResponseSchema,
  createTravelIndexResponseSchema,
  resolveCountryEntry,
  toPublicAdvisory,
  type NormalizedTravelAdvisory,
} from "./travel-advisory-normalize.js";

export type { NormalizedTravelAdvisory };

export const TRAVEL_ADVISORY_SOURCE = "auswaertiges-amt.de";
export const TRAVEL_ADVISORY_INDEX_URL = "https://www.auswaertiges-amt.de/opendata/travelwarning";
export const TRAVEL_ADVISORY_TTL_SECONDS = 3600;

const DETAIL_MAX_SECTIONS = 8;
const DETAIL_MAX_SECTION_CHARS = 1500;
const DETAIL_MAX_TOTAL_CHARS = 8000;

const travelIndexResponseSchema = createTravelIndexResponseSchema(TRAVEL_ADVISORY_INDEX_URL);

const travelAdvisoryInputShape = {
  country: z
    .string()
    .trim()
    .min(1, "country must not be empty.")
    .describe(
      "ISO-2 code (e.g. 'JP', 'FR'), ISO-3 code (e.g. 'JPN'), or German/English country name (e.g. 'Japan', 'Frankreich', 'United States')",
    ),
  includeDetails: z
    .boolean()
    .default(false)
    .describe(
      "When true, fetches the full advisory document and returns HTML-stripped plain-text section summaries (default false)",
    ),
};

type TravelAdvisoryInput = InferToolInput<typeof travelAdvisoryInputShape>;

export const travelAdvisoryTool = defineTool({
  name: "de_travel_advisory",
  pack: "weather",
  title: "German Foreign Office Travel Advisories",
  description:
    "Check official German Federal Foreign Office (Auswärtiges Amt) travel and safety advisories by ISO-2/ISO-3 code or German/English country name, with optional HTML-stripped section summaries.",
  source: TRAVEL_ADVISORY_SOURCE,
  inputSchema: travelAdvisoryInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input: TravelAdvisoryInput, ctx) {
    const indexResponse = await ctx.http.fetchJson(TRAVEL_ADVISORY_INDEX_URL, {
      schema: travelIndexResponseSchema,
      ttlSeconds: TRAVEL_ADVISORY_TTL_SECONDS,
    });

    const { match, candidates } = resolveCountryEntry(indexResponse.data, input.country);
    if (match === undefined) {
      const candidateList = candidates
        .map((c) => `${c.advisory.countryCode} (${c.advisory.countryName})`)
        .join(", ");
      const message =
        candidates.length > 1
          ? `Country query "${input.country}" matched multiple travel advisories (${candidateList}). Pass an exact ISO-2 code or full country name.`
          : `No Auswärtiges Amt travel advisory found for "${input.country}". Pass a valid ISO-2 code (e.g. 'JP', 'FR', 'US') or a German/English country name.`;

      throw new ToolInputError(message, [{ path: "country", message }]);
    }

    if (!input.includeDetails) {
      return formatToolResult({
        source: TRAVEL_ADVISORY_SOURCE,
        retrievedAt: indexResponse.retrievedAt,
        cached: indexResponse.cached,
        maxResponseChars: ctx.config.maxResponseChars,
        data: toPublicAdvisory(match),
      });
    }

    const detailUrl = `${TRAVEL_ADVISORY_INDEX_URL}/${match.advisory.contentId}`;
    const detailResponse = await ctx.http.fetchJson(detailUrl, {
      schema: createTravelDetailResponseSchema(match.advisory.contentId, detailUrl),
      ttlSeconds: TRAVEL_ADVISORY_TTL_SECONDS,
    });

    const maxTotalChars = Math.min(
      DETAIL_MAX_TOTAL_CHARS,
      Math.max(500, Math.floor(ctx.config.maxResponseChars * 0.6)),
    );
    const extracted = extractHtmlSections(detailResponse.data.content, {
      maxSections: DETAIL_MAX_SECTIONS,
      maxSectionChars: DETAIL_MAX_SECTION_CHARS,
      maxTotalChars,
      fallbackHeading: "Overview",
    });

    return formatToolResult({
      source: TRAVEL_ADVISORY_SOURCE,
      retrievedAt: latestIsoTimestamp(indexResponse.retrievedAt, detailResponse.retrievedAt),
      cached: indexResponse.cached && detailResponse.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: toPublicAdvisory(detailResponse.data, {
        sections: extracted.sections,
        truncated: extracted.truncated,
      }),
    });
  },
});
