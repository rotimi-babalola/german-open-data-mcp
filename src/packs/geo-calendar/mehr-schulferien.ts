import { z } from "zod";
import { BUNDESLAENDER } from "./bundesland.js";
import { isoCalendarDateSchema } from "./calendar-dates.js";
import type { SchoolVacationSource, VacationWindow } from "./school-vacation-sources.js";

/** mehr-schulferien.de API v2.1 — primary source for `de_school_holidays`. */
export const MEHR_SCHULFERIEN_SOURCE = "mehr-schulferien.de";
const MEHR_SCHULFERIEN_BASE_URL = "https://www.mehr-schulferien.de/api/v2.1/federal-states";
export const MEHR_SCHULFERIEN_TTL_SECONDS = 86_400;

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
  return normalizedType !== "public_holiday" && normalizedType !== "holiday";
}

function buildMehrSchulferienUrl(slug: string, window: VacationWindow): string {
  const url = new URL(`${MEHR_SCHULFERIEN_BASE_URL}/${slug}/periods`);
  url.searchParams.set("type", "vacation");
  url.searchParams.set("start_date", window.from);
  url.searchParams.set("end_date", window.to);
  return url.toString();
}

export const mehrSchulferienSource: SchoolVacationSource = {
  id: MEHR_SCHULFERIEN_SOURCE,
  async fetch(http, state, window) {
    const url = buildMehrSchulferienUrl(BUNDESLAENDER[state].schulferienSlug, window);
    const response = await http.fetchJson(url, {
      schema: mehrSchulferienResponseSchema,
      ttlSeconds: MEHR_SCHULFERIEN_TTL_SECONDS,
    });
    return {
      ...response,
      data: response.data.data.filter(isSchoolVacationPeriod).map((period) => ({
        name: period.name,
        startDate: period.starts_on,
        endDate: period.ends_on,
      })),
    };
  },
};
