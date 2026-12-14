import { z } from "zod";

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

const BERLIN_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

interface BerlinCalendarDate {
  readonly date: string;
  readonly year: number;
}

function parseCalendarDateUtcMs(value: string): number | undefined {
  const match = ISO_DATE_REGEX.exec(value);
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const utc = new Date(utcMs);
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() + 1 !== month ||
    utc.getUTCDate() !== day
  ) {
    return undefined;
  }
  return utcMs;
}

function isValidCalendarDate(value: string): boolean {
  return parseCalendarDateUtcMs(value) !== undefined;
}

export const isoCalendarDateSchema = z
  .string()
  .trim()
  .refine(isValidCalendarDate, "Date must be a valid calendar date in YYYY-MM-DD format.");

export function getBerlinToday(now: Date = new Date()): BerlinCalendarDate {
  const parts = BERLIN_DATE_FORMATTER.formatToParts(now);
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return {
    date: `${year}-${month}-${day}`,
    year: Number(year),
  };
}

export function computeInclusiveCalendarDays(startDate: string, endDate: string): number {
  const startMs = parseCalendarDateUtcMs(startDate);
  const endMs = parseCalendarDateUtcMs(endDate);
  if (startMs === undefined || endMs === undefined || endMs < startMs) {
    throw new RangeError(
      `Invalid calendar date range: startDate="${startDate}", endDate="${endDate}".`,
    );
  }
  return Math.round((endMs - startMs) / MS_PER_DAY) + 1;
}
