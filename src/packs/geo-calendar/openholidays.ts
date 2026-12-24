import { z } from "zod";
import type { BundeslandCode } from "./bundesland.js";
import { isoCalendarDateSchema } from "./calendar-dates.js";
import type { SchoolVacationSource, VacationWindow } from "./school-vacation-sources.js";

/**
 * OpenHolidays API (openholidaysapi.org) — backup source for `de_school_holidays`.
 *
 * Upstream quirks:
 * - `validFrom` and `validTo` are both required, and the range may span at most 1095 days
 *   (the tool enforces this limit before calling any source).
 * - Subdivision codes are ISO 3166-2 (`DE-BY`), so they map 1:1 onto our Bundesland codes.
 * - `name` is a list of `{ language, text }` translations; we request German and prefer `DE`.
 * - Every entry carries a `type`; we keep only `School` entries as a guard against other types.
 */
export const OPENHOLIDAYS_SOURCE = "openholidaysapi.org";
const OPENHOLIDAYS_SCHOOL_HOLIDAYS_URL = "https://openholidaysapi.org/SchoolHolidays";
export const OPENHOLIDAYS_TTL_SECONDS = 86_400;

const openHolidaysPeriodSchema = z
  .object({
    startDate: isoCalendarDateSchema,
    endDate: isoCalendarDateSchema,
    type: z.string(),
    name: z.array(z.object({ language: z.string(), text: z.string() })).nonempty(),
  })
  .refine((period) => period.startDate <= period.endDate, {
    message: "startDate must be on or before endDate.",
  });

const openHolidaysResponseSchema = z.array(openHolidaysPeriodSchema);

function buildOpenHolidaysUrl(state: BundeslandCode, window: VacationWindow): string {
  const url = new URL(OPENHOLIDAYS_SCHOOL_HOLIDAYS_URL);
  url.searchParams.set("countryIsoCode", "DE");
  url.searchParams.set("subdivisionCode", `DE-${state}`);
  url.searchParams.set("languageIsoCode", "DE");
  url.searchParams.set("validFrom", window.from);
  url.searchParams.set("validTo", window.to);
  return url.toString();
}

export const openHolidaysSource: SchoolVacationSource = {
  id: OPENHOLIDAYS_SOURCE,
  async fetch(http, state, window) {
    const response = await http.fetchJson(buildOpenHolidaysUrl(state, window), {
      schema: openHolidaysResponseSchema,
      ttlSeconds: OPENHOLIDAYS_TTL_SECONDS,
    });
    return {
      ...response,
      data: response.data
        .filter((period) => period.type.trim().toLowerCase() === "school")
        .map((period) => {
          const german = period.name.find((entry) => entry.language.toUpperCase() === "DE");
          return {
            name: (german ?? period.name[0]).text,
            startDate: period.startDate,
            endDate: period.endDate,
          };
        }),
    };
  },
};
