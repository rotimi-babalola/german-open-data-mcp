import { z } from "zod";
import { classifyToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";

export const NINA_SOURCE = "warnung.bund.de";
const NINA_API_BASE_URL = "https://warnung.bund.de/api31";
export const NINA_TTL_SECONDS = 180;

export const NINA_FEED_SOURCES = ["mowas", "dwd", "lhp", "police", "katwarn"] as const;
export type NinaFeedSource = (typeof NINA_FEED_SOURCES)[number];

export const NinaSourceSchema = z.enum(["all", ...NINA_FEED_SOURCES]);
export const NinaSeveritySchema = z.enum(["Extreme", "Severe", "Moderate", "Minor"]);
export type NinaSeverity = z.infer<typeof NinaSeveritySchema>;

const warningsInputShape = {
  source: NinaSourceSchema.default("all").describe(
    "NINA warning source feed ('all', 'mowas', 'dwd', 'lhp', 'police', or 'katwarn', default 'all')",
  ),
  ars: z
    .string()
    .trim()
    .regex(
      /^\d{12}$/,
      "ars must be a 12-digit German Amtlicher Regionalschlüssel (e.g. '091620000000').",
    )
    .optional()
    .describe(
      "Optional 12-digit German district/municipal ARS code for regional dashboard warnings",
    ),
  query: z
    .string()
    .trim()
    .min(1, "query must not be empty.")
    .optional()
    .describe(
      "Optional case-insensitive keyword filter matched against headline, source, and severity",
    ),
  severity: NinaSeveritySchema.optional().describe(
    "Optional CAP severity filter ('Extreme', 'Severe', 'Moderate', or 'Minor')",
  ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe("Maximum number of warnings to return (1–100, default 20)"),
};

const nullableString = z.string().nullish();
const i18nTitleSchema = z.record(z.string(), z.string().nullish()).nullish();
const transKeysSchema = z
  .object({
    event: nullableString,
  })
  .nullish();

const ninaDashboardItemSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().nullish(),
  sent: nullableString,
  startDate: nullableString,
  expiresDate: nullableString,
  severity: nullableString,
  type: nullableString,
  i18nTitle: i18nTitleSchema,
  transKeys: transKeysSchema,
  payload: z
    .object({
      version: z.number().int().nullish(),
      type: nullableString,
      id: nullableString,
      data: z
        .object({
          headline: nullableString,
          provider: nullableString,
          severity: nullableString,
          msgType: nullableString,
          transKeys: transKeysSchema,
        })
        .nullish(),
    })
    .nullish(),
});

const ninaMapDataItemSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().nullish(),
  sent: nullableString,
  startDate: nullableString,
  expiresDate: nullableString,
  severity: nullableString,
  type: nullableString,
  i18nTitle: i18nTitleSchema,
  transKeys: transKeysSchema,
});

const ninaMapDataResponseSchema = z.array(ninaMapDataItemSchema);

const ninaDashboardResponseSchema = z.array(ninaDashboardItemSchema);

export interface NormalizedOfficialWarning {
  id: string;
  source: string;
  severity: string;
  headline: string;
  sentIso: string | null;
  expiresIso: string | null;
}

interface RankedWarning {
  warning: NormalizedOfficialWarning;
  version: number;
}

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  Extreme: 4,
  Severe: 3,
  Moderate: 2,
  Minor: 1,
};

const CANONICAL_SEVERITY: Readonly<Record<string, string>> = {
  extreme: "Extreme",
  severe: "Severe",
  moderate: "Moderate",
  minor: "Minor",
};

const PROVIDER_MAP: Readonly<Record<string, string>> = {
  mowas: "mowas",
  dwd: "dwd",
  lhp: "lhp",
  police: "police",
  polizei: "police",
  katwarn: "katwarn",
  biwapp: "biwapp",
};

const ID_PREFIX_MAP: Readonly<Record<string, string>> = {
  "mow.": "mowas",
  "dwd.": "dwd",
  "lhp.": "lhp",
  "pol.": "police",
  "kat.": "katwarn",
  "biw.": "biwapp",
};

function trimNonEmpty(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeSeverity(raw: string | null | undefined): string {
  const clean = trimNonEmpty(raw);
  if (!clean) {
    return "Unknown";
  }
  return CANONICAL_SEVERITY[clean.toLowerCase()] ?? "Unknown";
}

function inferSourceFromId(id: string): string {
  const lower = id.toLowerCase();
  for (const [prefix, source] of Object.entries(ID_PREFIX_MAP)) {
    if (lower.startsWith(prefix)) {
      return source;
    }
  }
  return "unknown";
}

function normalizeProvider(provider: string | null | undefined, id: string): string {
  const clean = trimNonEmpty(provider)?.toLowerCase();
  if (clean) {
    return PROVIDER_MAP[clean] ?? clean;
  }
  return inferSourceFromId(id);
}

function extractHeadline(
  i18nTitle: Record<string, string | null | undefined> | null | undefined,
  payloadHeadline: string | null | undefined,
  eventKey: string | null | undefined,
  id: string,
): string {
  const deTitle = trimNonEmpty(i18nTitle?.de);
  if (deTitle) {
    return deTitle;
  }
  const dataHeadline = trimNonEmpty(payloadHeadline);
  if (dataHeadline) {
    return dataHeadline;
  }
  const enTitle = trimNonEmpty(i18nTitle?.en);
  if (enTitle) {
    return enTitle;
  }
  if (i18nTitle) {
    for (const value of Object.values(i18nTitle)) {
      const candidate = trimNonEmpty(value);
      if (candidate) {
        return candidate;
      }
    }
  }
  return trimNonEmpty(eventKey) ?? id;
}

function isCancelledWarning(type?: string | null, msgType?: string | null): boolean {
  return (
    trimNonEmpty(type)?.toLowerCase() === "cancel" ||
    trimNonEmpty(msgType)?.toLowerCase() === "cancel"
  );
}

function normalizeDistrictArs(ars: string): string {
  return `${ars.slice(0, 5)}0000000`;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareWarnings(a: NormalizedOfficialWarning, b: NormalizedOfficialWarning): number {
  const severityDiff = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
  if (severityDiff !== 0) {
    return severityDiff;
  }
  if (a.sentIso !== b.sentIso) {
    if (a.sentIso === null) return 1;
    if (b.sentIso === null) return -1;
    const msA = Date.parse(a.sentIso);
    const msB = Date.parse(b.sentIso);
    if (Number.isFinite(msA) && Number.isFinite(msB) && msA !== msB) {
      return msB - msA;
    }
    return compareCodeUnits(b.sentIso, a.sentIso);
  }
  return compareCodeUnits(a.id, b.id);
}

function deduplicateWarnings(items: RankedWarning[]): NormalizedOfficialWarning[] {
  const byId = new Map<string, RankedWarning>();
  for (const item of items) {
    const existing = byId.get(item.warning.id);
    if (!existing || item.version > existing.version) {
      byId.set(item.warning.id, item);
    }
  }
  return [...byId.values()].map((entry) => entry.warning);
}

function filterAndRankWarnings(
  items: RankedWarning[],
  filters: {
    source?: string;
    severity?: NinaSeverity;
    query?: string;
    limit: number;
  },
): { totalMatched: number; warnings: NormalizedOfficialWarning[] } {
  const normalizedQuery = filters.query?.toLowerCase();
  const normalizedSeverity = filters.severity?.toLowerCase();

  const filtered = deduplicateWarnings(items).filter((warning) => {
    if (filters.source !== undefined && warning.source !== filters.source) {
      return false;
    }
    if (normalizedSeverity !== undefined && warning.severity.toLowerCase() !== normalizedSeverity) {
      return false;
    }
    if (normalizedQuery !== undefined) {
      const haystack =
        `${warning.headline} ${warning.source} ${warning.severity} ${warning.id}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }
    return true;
  });

  filtered.sort(compareWarnings);
  return {
    totalMatched: filtered.length,
    warnings: filtered.slice(0, filters.limit),
  };
}

export interface FailedWarningSource {
  source: NinaFeedSource;
  code: string;
  message: string;
}

function classifyFeedFailure(source: NinaFeedSource, error: unknown): FailedWarningSource {
  const classified = classifyToolError(error);
  return {
    source,
    code: classified.code,
    message: classified.message,
  };
}

export const officialWarningsTool = defineTool({
  name: "de_official_warnings",
  pack: "weather",
  title: "German Official Civil Protection Warnings (NINA)",
  description:
    "Query live German civil protection, weather, flood, and police warnings from BBK NINA (warnung.bund.de) by 12-digit district ARS or across nationwide warning feeds.",
  source: NINA_SOURCE,
  inputSchema: warningsInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    if (input.ars !== undefined) {
      const ars = input.ars;
      const districtArs = normalizeDistrictArs(ars);
      const url = `${NINA_API_BASE_URL}/dashboard/${districtArs}.json`;
      const response = await ctx.http.fetchJson(url, {
        schema: ninaDashboardResponseSchema,
        ttlSeconds: NINA_TTL_SECONDS,
      });

      const ranked: RankedWarning[] = [];
      for (const item of response.data) {
        const payloadData = item.payload?.data;
        if (isCancelledWarning(item.type ?? item.payload?.type, payloadData?.msgType)) {
          continue;
        }
        ranked.push({
          version: item.version ?? item.payload?.version ?? 0,
          warning: {
            id: item.id,
            source: normalizeProvider(payloadData?.provider, item.id),
            severity: normalizeSeverity(payloadData?.severity ?? item.severity),
            headline: extractHeadline(
              item.i18nTitle,
              payloadData?.headline,
              payloadData?.transKeys?.event ?? item.transKeys?.event,
              item.id,
            ),
            sentIso: trimNonEmpty(item.sent) ?? trimNonEmpty(item.startDate) ?? null,
            expiresIso: trimNonEmpty(item.expiresDate) ?? null,
          },
        });
      }

      const { totalMatched, warnings } = filterAndRankWarnings(ranked, {
        ...(input.source !== "all" ? { source: input.source } : {}),
        ...(input.severity !== undefined ? { severity: input.severity } : {}),
        ...(input.query !== undefined ? { query: input.query } : {}),
        limit: input.limit,
      });

      return formatToolResult({
        source: NINA_SOURCE,
        retrievedAt: response.retrievedAt,
        cached: response.cached,
        maxResponseChars: ctx.config.maxResponseChars,
        data: {
          mode: "ars",
          ars,
          districtArs,
          count: warnings.length,
          totalMatched,
          warnings,
        },
      });
    }

    const feedSources: readonly NinaFeedSource[] =
      input.source === "all" ? NINA_FEED_SOURCES : [input.source];

    const settled = await Promise.allSettled(
      feedSources.map(async (feedSource) => {
        const url = `${NINA_API_BASE_URL}/${feedSource}/mapData.json`;
        const response = await ctx.http.fetchJson(url, {
          schema: ninaMapDataResponseSchema,
          ttlSeconds: NINA_TTL_SECONDS,
        });
        return { feedSource, response };
      }),
    );

    const ranked: RankedWarning[] = [];
    const failedSources: FailedWarningSource[] = [];
    let firstError: unknown;
    let successCount = 0;
    let allCached = true;
    let latestRetrievedAt = "";

    for (const [index, outcome] of settled.entries()) {
      const feedSource = feedSources[index]!;
      if (outcome.status === "rejected") {
        if (firstError === undefined) {
          firstError = outcome.reason;
        }
        failedSources.push(classifyFeedFailure(feedSource, outcome.reason));
        continue;
      }

      successCount += 1;
      const { response } = outcome.value;
      if (!response.cached) {
        allCached = false;
      }
      if (response.retrievedAt > latestRetrievedAt) {
        latestRetrievedAt = response.retrievedAt;
      }
      for (const item of response.data) {
        if (isCancelledWarning(item.type)) {
          continue;
        }
        ranked.push({
          version: item.version ?? 0,
          warning: {
            id: item.id,
            source: feedSource,
            severity: normalizeSeverity(item.severity),
            headline: extractHeadline(item.i18nTitle, undefined, item.transKeys?.event, item.id),
            sentIso: trimNonEmpty(item.sent) ?? trimNonEmpty(item.startDate) ?? null,
            expiresIso: trimNonEmpty(item.expiresDate) ?? null,
          },
        });
      }
    }

    if (successCount === 0) {
      throw firstError;
    }

    const { totalMatched, warnings } = filterAndRankWarnings(ranked, {
      ...(input.severity !== undefined ? { severity: input.severity } : {}),
      ...(input.query !== undefined ? { query: input.query } : {}),
      limit: input.limit,
    });

    return formatToolResult({
      source: NINA_SOURCE,
      retrievedAt: latestRetrievedAt || new Date().toISOString(),
      cached: allCached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        mode: "feeds",
        sources: [...feedSources],
        count: warnings.length,
        totalMatched,
        ...(failedSources.length > 0 ? { failedSources } : {}),
        warnings,
      },
    });
  },
});
