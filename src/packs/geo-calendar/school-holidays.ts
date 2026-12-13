import { z } from "zod";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import { BUNDESLAENDER, BundeslandCode } from "./bundesland.js";
import {
  computeInclusiveCalendarDays,
  getBerlinToday,
  isoCalendarDateSchema,
} from "./calendar-dates.js";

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
    .describe("Optional range start date in YYYY-MM-DD format"),
  endDate: isoCalendarDateSchema
    .optional()
    .describe("Optional range end date in YYYY-MM-DD format"),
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
  })
  .refine((period) => period.starts_on <= period.ends_on, {
    message: "starts_on must be on or before ends_on.",
  });

const mehrSchulferienResponseSchema = z.object({
  data: z.array(mehrSchulferienPeriodSchema),
});

type MehrSchulferienPeriod = z.infer<typeof mehrSchulferienPeriodSchema>;

function isSchoolVacationPeriod(period: MehrSchulferienPeriod): boolean {
  if (period.is_school_vacation === false) {
    return false;
  }
  const normalizedType = period.type?.trim().toLowerCase();
  if (normalizedType === "public_holiday" || normalizedType === "holiday") {
    return false;
  }
  return true;
}

function overlapsRequestedRange(
  period: MehrSchulferienPeriod,
  startDate: string | undefined,
  endDate: string | undefined,
): boolean {
  if (startDate !== undefined && period.ends_on < startDate) {
    return false;
  }
  if (endDate !== undefined && period.starts_on > endDate) {
    return false;
  }
  return true;
}

function compareSchoolHolidays(a: NormalizedSchoolHoliday, b: NormalizedSchoolHoliday): number {
  if (a.startDate !== b.startDate) {
    return a.startDate < b.startDate ? -1 : 1;
  }
  if (a.endDate !== b.endDate) {
    return a.endDate < b.endDate ? -1 : 1;
  }
  if (a.name === b.name) {
    return 0;
  }
  return a.name < b.name ? -1 : 1;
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

export const schoolHolidaysTool = defineTool({
  name: "de_school_holidays",
  pack: "geo",
  title: "German School Holidays",
  description:
    "Look up German state-specific school vacation periods (Schulferien) via mehr-schulferien.de API v2.1.",
  inputSchema: schoolHolidaysInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const parsed = schoolHolidaysValidatedSchema.safeParse(input);
    if (!parsed.success) {
      return formatToolError(parsed.error, {
        context: "input",
        source: MEHR_SCHULFERIEN_SOURCE,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }

    const { state, startDate, endDate } = parsed.data;
    const stateInfo = BUNDESLAENDER[state];
    const url = buildMehrSchulferienUrl(stateInfo.schulferienSlug, startDate, endDate);

    const response = await ctx.http.fetchJson(url, {
      schema: mehrSchulferienResponseSchema,
      ttlSeconds: MEHR_SCHULFERIEN_TTL_SECONDS,
    });

    const todayBerlin = getBerlinToday().date;
    const periods: NormalizedSchoolHoliday[] = response.data.data
      .filter(
        (period) =>
          isSchoolVacationPeriod(period) && overlapsRequestedRange(period, startDate, endDate),
      )
      .map((period) => ({
        name: period.name.trim(),
        startDate: period.starts_on,
        endDate: period.ends_on,
        durationDays: computeInclusiveCalendarDays(period.starts_on, period.ends_on),
        isActiveToday: period.starts_on <= todayBerlin && todayBerlin <= period.ends_on,
      }))
      .sort(compareSchoolHolidays);

    return formatToolResult({
      source: MEHR_SCHULFERIEN_SOURCE,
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
      },
    });
  },
});
