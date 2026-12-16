import { z } from "zod";
import { ToolInputError, UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
} from "../../core/registry.js";
import { extractHtmlSections } from "./html.js";
import { latestIsoTimestamp } from "./shared.js";
import {
  extractTravelEntries,
  resolveCountryEntry,
  toPublicAdvisory,
  travelWarningEnvelopeSchema,
  type NormalizedTravelAdvisory,
} from "./travel-advisory-normalize.js";

export type { NormalizedTravelAdvisory };

export const TRAVEL_ADVISORY_SOURCE = "auswaertiges-amt.de";
export const TRAVEL_ADVISORY_INDEX_URL = "https://www.auswaertiges-amt.de/opendata/travelwarning";
export const TRAVEL_ADVISORY_TTL_SECONDS = 3600;

const DETAIL_MAX_SECTIONS = 8;
const DETAIL_MAX_SECTION_CHARS = 1500;
const DETAIL_MAX_TOTAL_CHARS = 8000;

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
      schema: travelWarningEnvelopeSchema,
      ttlSeconds: TRAVEL_ADVISORY_TTL_SECONDS,
    });

    const entries = extractTravelEntries(indexResponse.data.response);
    if (entries.length === 0) {
      return formatToolError(
        new UpstreamHttpError(
          503,
          "Auswärtiges Amt OpenData travel warning index returned no entries (the feed may be temporarily deactivated).",
          { url: TRAVEL_ADVISORY_INDEX_URL },
        ),
        {
          source: TRAVEL_ADVISORY_SOURCE,
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }

    const { match, candidates } = resolveCountryEntry(entries, input.country);
    if (match === undefined) {
      const candidateList = candidates.map((c) => `${c.countryCode} (${c.countryName})`).join(", ");
      const message =
        candidates.length > 1
          ? `Country query "${input.country}" matched multiple travel advisories (${candidateList}). Pass an exact ISO-2 code or full country name.`
          : `No Auswärtiges Amt travel advisory found for "${input.country}". Pass a valid ISO-2 code (e.g. 'JP', 'FR', 'US') or a German/English country name.`;

      return formatToolError(new ToolInputError(message, [{ path: "country", message }]), {
        source: TRAVEL_ADVISORY_SOURCE,
        maxResponseChars: ctx.config.maxResponseChars,
      });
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

    const detailUrl = `${TRAVEL_ADVISORY_INDEX_URL}/${match.contentId}`;
    const detailResponse = await ctx.http.fetchJson(detailUrl, {
      schema: travelWarningEnvelopeSchema,
      ttlSeconds: TRAVEL_ADVISORY_TTL_SECONDS,
    });

    const detailEntries = extractTravelEntries(detailResponse.data.response);
    const detailEntry =
      detailEntries.find((entry) => entry.contentId === match.contentId) ?? detailEntries[0];
    if (detailEntry === undefined) {
      return formatToolError(
        new UpstreamHttpError(
          503,
          `Auswärtiges Amt detail endpoint returned no content for contentId ${match.contentId}. Retry with includeDetails: false for summary warning flags.`,
          { url: detailUrl },
        ),
        {
          source: TRAVEL_ADVISORY_SOURCE,
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }

    const maxTotalChars = Math.min(
      DETAIL_MAX_TOTAL_CHARS,
      Math.max(500, Math.floor(ctx.config.maxResponseChars * 0.6)),
    );
    const extracted = extractHtmlSections(detailEntry.content, {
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
      data: toPublicAdvisory(detailEntry, {
        sections: extracted.sections,
        truncated: extracted.truncated,
      }),
    });
  },
});
