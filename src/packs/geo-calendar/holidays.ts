import { z } from "zod";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import { BundeslandCode } from "./bundesland.js";
import { getBerlinToday, isoCalendarDateSchema } from "./calendar-dates.js";

export const FEIERTAGE_SOURCE = "feiertage-api.de";
const FEIERTAGE_BASE_URL = "https://feiertage-api.de/api/";
export const FEIERTAGE_TTL_SECONDS = 86_400;
export const PUBLIC_HOLIDAY_MIN_YEAR = 2020;
export const PUBLIC_HOLIDAY_MAX_YEAR = 2035;

export const PublicHolidayState = z.union([BundeslandCode, z.literal("NATIONAL")]);
export type PublicHolidayState = z.infer<typeof PublicHolidayState>;

export interface NormalizedPublicHoliday {
  name: string;
  date: string;
  state: PublicHolidayState;
  note?: string;
}

const YEAR_RANGE_MESSAGE = `year must be between ${PUBLIC_HOLIDAY_MIN_YEAR} and ${PUBLIC_HOLIDAY_MAX_YEAR}.`;

const publicHolidaysInputShape = {
  year: z
    .number()
    .int(
      `year must be an integer between ${PUBLIC_HOLIDAY_MIN_YEAR} and ${PUBLIC_HOLIDAY_MAX_YEAR}.`,
    )
    .min(PUBLIC_HOLIDAY_MIN_YEAR, YEAR_RANGE_MESSAGE)
    .max(PUBLIC_HOLIDAY_MAX_YEAR, YEAR_RANGE_MESSAGE)
    .describe(`Calendar year to query (${PUBLIC_HOLIDAY_MIN_YEAR}–${PUBLIC_HOLIDAY_MAX_YEAR})`),
  state: PublicHolidayState.default("NATIONAL").describe(
    "German federal state code (BW–TH) or 'NATIONAL' for nationwide holidays (default 'NATIONAL')",
  ),
};

const publicHolidaysValidatedSchema = z.object(publicHolidaysInputShape);

const feiertageEntrySchema = z.object({
  datum: isoCalendarDateSchema,
  hinweis: z.string().nullish(),
});

const feiertageResponseSchema = z.record(z.string(), feiertageEntrySchema);

function buildFeiertageUrl(year: number, state: PublicHolidayState): string {
  const url = new URL(FEIERTAGE_BASE_URL);
  url.searchParams.set("jahr", String(year));
  url.searchParams.set("nur_land", state);
  return url.toString();
}

function compareHolidays(a: NormalizedPublicHoliday, b: NormalizedPublicHoliday): number {
  if (a.date !== b.date) {
    return a.date < b.date ? -1 : 1;
  }
  if (a.name === b.name) {
    return 0;
  }
  return a.name < b.name ? -1 : 1;
}

export const publicHolidaysTool = defineTool({
  name: "de_public_holidays",
  pack: "geo",
  title: "German Public Holidays",
  description:
    "Look up German nationwide or state-specific public holidays (gesetzliche Feiertage) for 2020–2035 via feiertage-api.de.",
  inputSchema: publicHolidaysInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const parsed = publicHolidaysValidatedSchema.safeParse(input);
    if (!parsed.success) {
      return formatToolError(parsed.error, {
        context: "input",
        source: FEIERTAGE_SOURCE,
        maxResponseChars: ctx.config.maxResponseChars,
      });
    }

    const { year, state } = parsed.data;
    const response = await ctx.http.fetchJson(buildFeiertageUrl(year, state), {
      schema: feiertageResponseSchema,
      ttlSeconds: FEIERTAGE_TTL_SECONDS,
    });

    const holidays: NormalizedPublicHoliday[] = Object.entries(response.data)
      .map(([rawName, entry]) => {
        const name = rawName.trim();
        const note = entry.hinweis?.trim();
        return {
          name,
          date: entry.datum,
          state,
          ...(note !== undefined && note.length > 0 ? { note } : {}),
        };
      })
      .sort(compareHolidays);

    const todayBerlin = getBerlinToday();
    const isCurrentYear = year === todayBerlin.year;

    return formatToolResult({
      source: FEIERTAGE_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        year,
        state,
        count: holidays.length,
        ...(isCurrentYear
          ? {
              isTodayHoliday: holidays.some((holiday) => holiday.date === todayBerlin.date),
              nextHoliday: holidays.find((holiday) => holiday.date > todayBerlin.date) ?? null,
            }
          : {}),
        holidays,
      },
    });
  },
});
