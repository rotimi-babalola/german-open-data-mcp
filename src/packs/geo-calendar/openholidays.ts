import { z } from "zod";
import type { HttpClient } from "../../core/http.js";
import type { BundeslandCode } from "./bundesland.js";
import { isoCalendarDateSchema } from "./calendar-dates.js";

/**
 * OpenHolidays API (openholidaysapi.org) — backup source for `de_school_holidays`.
 *
 * Upstream quirks:
 * - `validFrom` and `validTo` are both required, and the range may span at most 1095 days.
 * - Subdivision codes are ISO 3166-2 (`DE-BY`), so they map 1:1 onto our Bundesland codes.
 * - `name` is a list of `{ language, text }` translations; we request German and prefer `DE`.
 */
export const OPENHOLIDAYS_SOURCE = "openholidaysapi.org";
const OPENHOLIDAYS_SCHOOL_HOLIDAYS_URL = "https://openholidaysapi.org/SchoolHolidays";
export const OPENHOLIDAYS_TTL_SECONDS = 86_400;

export interface SchoolVacationPeriod {
  name: string;
  startDate: string;
  endDate: string;
}

export interface SchoolVacationFetchResult {
  periods: SchoolVacationPeriod[];
  retrievedAt: string;
  cached: boolean;
}

const openHolidaysPeriodSchema = z
  .object({
    startDate: isoCalendarDateSchema,
    endDate: isoCalendarDateSchema,
    type: z.string().nullish(),
    name: z.array(z.object({ language: z.string(), text: z.string() })).min(1),
  })
  .refine((period) => period.startDate <= period.endDate, {
    message: "startDate must be on or before endDate.",
  });

const openHolidaysResponseSchema = z.array(openHolidaysPeriodSchema);

function shiftYears(isoDate: string, years: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.toISOString().slice(0, 10);
}

/**
 * Mirrors mehr-schulferien.de defaults (start = today, end = start + 1 year). When only a past
 * `endDate` is given, look back one year from it so the window is never inverted.
 */
export function resolveOpenHolidaysRange(
  startDate: string | undefined,
  endDate: string | undefined,
  today: string,
): { validFrom: string; validTo: string } {
  const validFrom =
    startDate ?? (endDate !== undefined && endDate < today ? shiftYears(endDate, -1) : today);
  const validTo = endDate ?? shiftYears(validFrom, 1);
  return { validFrom, validTo };
}

export function buildOpenHolidaysUrl(state: BundeslandCode, validFrom: string, validTo: string) {
  const url = new URL(OPENHOLIDAYS_SCHOOL_HOLIDAYS_URL);
  url.searchParams.set("countryIsoCode", "DE");
  url.searchParams.set("subdivisionCode", `DE-${state}`);
  url.searchParams.set("languageIsoCode", "DE");
  url.searchParams.set("validFrom", validFrom);
  url.searchParams.set("validTo", validTo);
  return url.toString();
}

export async function fetchOpenHolidaysSchoolVacations(
  http: HttpClient,
  state: BundeslandCode,
  startDate: string | undefined,
  endDate: string | undefined,
  today: string,
): Promise<SchoolVacationFetchResult> {
  const { validFrom, validTo } = resolveOpenHolidaysRange(startDate, endDate, today);
  const response = await http.fetchJson(buildOpenHolidaysUrl(state, validFrom, validTo), {
    schema: openHolidaysResponseSchema,
    ttlSeconds: OPENHOLIDAYS_TTL_SECONDS,
  });

  const periods = response.data
    .filter((period) => (period.type ?? "School").trim().toLowerCase() === "school")
    .map((period) => {
      const german = period.name.find((entry) => entry.language.toUpperCase() === "DE");
      return {
        name: (german ?? period.name[0]!).text,
        startDate: period.startDate,
        endDate: period.endDate,
      };
    });

  return { periods, retrievedAt: response.retrievedAt, cached: response.cached };
}
