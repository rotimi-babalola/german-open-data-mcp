import { z } from "zod";
import { ToolInputError } from "../../core/errors.js";
import { formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type AnyToolDefinition,
} from "../../core/registry.js";
import { BUNDESLAENDER, BundeslandCode } from "./bundesland.js";
import {
  computeInclusiveCalendarDays,
  getBerlinToday,
  isoCalendarDateSchema,
} from "./calendar-dates.js";
import { MEHR_SCHULFERIEN_SOURCE, mehrSchulferienSource } from "./mehr-schulferien.js";
import { openHolidaysSource } from "./openholidays.js";
import {
  SourceCooldown,
  fetchWithFallback,
  type SchoolVacationPeriod,
  type VacationWindow,
} from "./school-vacation-sources.js";

export { MEHR_SCHULFERIEN_SOURCE };

/** OpenHolidays rejects longer windows, so every source gets the same limit. */
export const MAX_WINDOW_DAYS = 1095;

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
      "Optional range start date in YYYY-MM-DD format (defaults to today, or to one year before endDate when only a past endDate is given)",
    ),
  endDate: isoCalendarDateSchema
    .optional()
    .describe(
      `Optional range end date in YYYY-MM-DD format (defaults to 1 year after startDate; the range may span at most ${MAX_WINDOW_DAYS} days)`,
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

function shiftYears(isoDate: string, years: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.toISOString().slice(0, 10);
}

/**
 * Turns optional user bounds into one explicit window shared by every source: start defaults to
 * today, end to start + 1 year. When only a past `endDate` is given, look back one year from it
 * so the window is never inverted.
 */
export function resolveVacationWindow(
  startDate: string | undefined,
  endDate: string | undefined,
  today: string,
): VacationWindow {
  const from =
    startDate ?? (endDate !== undefined && endDate < today ? shiftYears(endDate, -1) : today);
  const to = endDate ?? shiftYears(from, 1);
  if (computeInclusiveCalendarDays(from, to) > MAX_WINDOW_DAYS) {
    const message = `The date range ${from}..${to} spans more than ${MAX_WINDOW_DAYS} days.`;
    throw new ToolInputError(message, [{ path: "endDate", message }]);
  }
  return { from, to };
}

function overlapsWindow(period: SchoolVacationPeriod, window: VacationWindow): boolean {
  return period.endDate >= window.from && period.startDate <= window.to;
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

export function createSchoolHolidaysTool(
  cooldown: SourceCooldown = new SourceCooldown(),
): AnyToolDefinition {
  return defineTool({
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
      const todayBerlin = getBerlinToday().date;
      const window = resolveVacationWindow(startDate, endDate, todayBerlin);

      const { result, source, fallback } = await fetchWithFallback(
        mehrSchulferienSource,
        openHolidaysSource,
        { http: ctx.http, logger: ctx.logger, cooldown, state, window },
      );

      const periods: NormalizedSchoolHoliday[] = result.data
        .filter((period) => overlapsWindow(period, window))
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
        retrievedAt: result.retrievedAt,
        cached: result.cached,
        maxResponseChars: ctx.config.maxResponseChars,
        data: {
          state,
          stateName: BUNDESLAENDER[state].nameDe,
          ...(startDate !== undefined ? { startDate } : {}),
          ...(endDate !== undefined ? { endDate } : {}),
          count: periods.length,
          periods,
          ...(fallback !== undefined ? { fallback } : {}),
        },
      });
    },
  });
}

/** Shared instance: its source cooldown lasts as long as the process or Worker isolate. */
export const schoolHolidaysTool = createSchoolHolidaysTool();
