import { z } from "zod";
import { UpstreamHttpError, isTimeoutError } from "../../core/errors.js";
import { formatToolResult } from "../../core/format.js";
import type { HttpClient } from "../../core/http.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import { BUNDESLAENDER, BundeslandCode } from "./bundesland.js";
import {
  computeInclusiveCalendarDays,
  getBerlinToday,
  isoCalendarDateSchema,
} from "./calendar-dates.js";
import {
  OPENHOLIDAYS_SOURCE,
  fetchOpenHolidaysSchoolVacations,
  type SchoolVacationFetchResult,
  type SchoolVacationPeriod,
} from "./openholidays.js";

export const MEHR_SCHULFERIEN_SOURCE = "mehr-schulferien.de";
const MEHR_SCHULFERIEN_BASE_URL = "https://www.mehr-schulferien.de/api/v2.1/federal-states";
export const MEHR_SCHULFERIEN_TTL_SECONDS = 86_400;

export interface NormalizedSchoolHoliday {
  name: string;
  startDate: string;
  endDate: string;
  durationDays: number;
  isActiveToday: boolean;
}

const schoolHolidaysInputShape = {
  state: BundeslandCode.describe("German federal state code (BW–TH), e.g. 'BY' or 'NW'"),
  startDate: isoCalendarDateSchema
    .optional()
    .describe(
      "Optional range start date in YYYY-MM-DD format (upstream defaults to today; required when querying an endDate in the past)",
    ),
  endDate: isoCalendarDateSchema
    .optional()
    .describe(
      "Optional range end date in YYYY-MM-DD format (upstream defaults to 1 year after startDate)",
    ),
};

const schoolHolidaysValidatedSchema = z
  .object(schoolHolidaysInputShape)
  .refine(
    (input) =>
      input.startDate === undefined ||
      input.endDate === undefined ||
      input.startDate <= input.endDate,
    {
      message: "startDate must be on or before endDate.",
      path: ["endDate"],
    },
  );

const mehrSchulferienPeriodSchema = z
  .object({
    name: z.string(),
    starts_on: isoCalendarDateSchema,
    ends_on: isoCalendarDateSchema,
    type: z.string().nullish(),
    is_school_vacation: z.boolean().nullish(),
    is_public_holiday: z.boolean().nullish(),
  })
  .refine((period) => period.starts_on <= period.ends_on, {
    message: "starts_on must be on or before ends_on.",
  });

const mehrSchulferienResponseSchema = z.object({
  data: z.array(mehrSchulferienPeriodSchema),
});

type MehrSchulferienPeriod = z.infer<typeof mehrSchulferienPeriodSchema>;

function isSchoolVacationPeriod(period: MehrSchulferienPeriod): boolean {
  if (period.is_school_vacation === false || period.is_public_holiday === true) {
    return false;
  }
  const normalizedType = period.type?.trim().toLowerCase();
  if (normalizedType === "public_holiday" || normalizedType === "holiday") {
    return false;
  }
  return true;
}

function overlapsRequestedRange(
  period: SchoolVacationPeriod,
  startDate: string | undefined,
  endDate: string | undefined,
): boolean {
  if (startDate !== undefined && period.endDate < startDate) {
    return false;
  }
  if (endDate !== undefined && period.startDate > endDate) {
    return false;
  }
  return true;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSchoolHolidays(a: NormalizedSchoolHoliday, b: NormalizedSchoolHoliday): number {
  return (
    compareCodeUnits(a.startDate, b.startDate) ||
    compareCodeUnits(a.endDate, b.endDate) ||
    compareCodeUnits(a.name, b.name)
  );
}

function buildMehrSchulferienUrl(
  slug: string,
  startDate: string | undefined,
  endDate: string | undefined,
): string {
  const url = new URL(`${MEHR_SCHULFERIEN_BASE_URL}/${slug}/periods`);
  url.searchParams.set("type", "vacation");
  if (startDate !== undefined) {
    url.searchParams.set("start_date", startDate);
  }
  if (endDate !== undefined) {
    url.searchParams.set("end_date", endDate);
  }
  return url.toString();
}

async function fetchMehrSchulferienVacations(
  http: HttpClient,
  slug: string,
  startDate: string | undefined,
  endDate: string | undefined,
): Promise<SchoolVacationFetchResult> {
  const response = await http.fetchJson(buildMehrSchulferienUrl(slug, startDate, endDate), {
    schema: mehrSchulferienResponseSchema,
    ttlSeconds: MEHR_SCHULFERIEN_TTL_SECONDS,
  });
  return {
    periods: response.data.data.filter(isSchoolVacationPeriod).map((period) => ({
      name: period.name,
      startDate: period.starts_on,
      endDate: period.ends_on,
    })),
    retrievedAt: response.retrievedAt,
    cached: response.cached,
  };
}

/** A 4xx (other than 429) means the request itself is wrong, so a second source won't help. */
function shouldUseFallback(error: unknown): boolean {
  return !(
    error instanceof UpstreamHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 429
  );
}

function describeFailure(error: unknown): string {
  if (error instanceof UpstreamHttpError) return `HTTP ${error.status}`;
  if (isTimeoutError(error)) return "timeout";
  if (error instanceof z.ZodError) return "unexpected response format";
  return error instanceof Error ? error.name : "unknown error";
}

export const schoolHolidaysTool = defineTool({
  name: "de_school_holidays",
  pack: "geo",
  title: "German School Holidays",
  description:
    "Look up German state-specific school vacation periods (Schulferien) via mehr-schulferien.de API v2.1, falling back to openholidaysapi.org when it is unreachable.",
  source: MEHR_SCHULFERIEN_SOURCE,
  inputSchema: schoolHolidaysInputShape,
  validateInput: schoolHolidaysValidatedSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const { state, startDate, endDate } = input;
    const stateInfo = BUNDESLAENDER[state];
    const todayBerlin = getBerlinToday().date;

    let source = MEHR_SCHULFERIEN_SOURCE;
    let fallbackReason: string | undefined;
    let response: SchoolVacationFetchResult;
    try {
      response = await fetchMehrSchulferienVacations(
        ctx.http,
        stateInfo.schulferienSlug,
        startDate,
        endDate,
      );
    } catch (primaryError: unknown) {
      if (!shouldUseFallback(primaryError)) {
        throw primaryError;
      }
      fallbackReason = describeFailure(primaryError);
      ctx.logger.warn("mehr-schulferien.de failed; trying openholidaysapi.org", {
        state,
        reason: fallbackReason,
      });
      try {
        response = await fetchOpenHolidaysSchoolVacations(
          ctx.http,
          state,
          startDate,
          endDate,
          todayBerlin,
        );
      } catch (fallbackError: unknown) {
        ctx.logger.warn("openholidaysapi.org fallback also failed", {
          state,
          reason: describeFailure(fallbackError),
        });
        // Report the primary failure: it is the documented source for this tool.
        throw primaryError;
      }
      source = OPENHOLIDAYS_SOURCE;
    }

    const periods: NormalizedSchoolHoliday[] = response.periods
      .filter((period) => overlapsRequestedRange(period, startDate, endDate))
      .map((period) => ({
        name: period.name.trim(),
        startDate: period.startDate,
        endDate: period.endDate,
        durationDays: computeInclusiveCalendarDays(period.startDate, period.endDate),
        isActiveToday: period.startDate <= todayBerlin && todayBerlin <= period.endDate,
      }))
      .sort(compareSchoolHolidays);

    return formatToolResult({
      source,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        state,
        stateName: stateInfo.nameDe,
        ...(startDate !== undefined ? { startDate } : {}),
        ...(endDate !== undefined ? { endDate } : {}),
        count: periods.length,
        periods,
        ...(fallbackReason !== undefined
          ? { fallback: { primarySource: MEHR_SCHULFERIEN_SOURCE, reason: fallbackReason } }
          : {}),
      },
    });
  },
});
