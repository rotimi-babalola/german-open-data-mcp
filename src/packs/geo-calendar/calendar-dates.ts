import { isoCalendarDateSchema, parseCalendarDateUtcMs } from "../../core/dates.js";

export { isoCalendarDateSchema };

const MS_PER_DAY = 86_400_000;

const BERLIN_DATETIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

export interface BerlinCalendarDate {
  readonly date: string;
  readonly year: number;
}

export interface BerlinDateHour extends BerlinCalendarDate {
  readonly hour: number;
}

export function getBerlinDateHour(now: Date = new Date()): BerlinDateHour {
  const parts = BERLIN_DATETIME_FORMATTER.formatToParts(now);
  let year = "";
  let month = "";
  let day = "";
  let hour = 0;
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = Number(part.value) % 24;
  }
  return {
    date: `${year}-${month}-${day}`,
    year: Number(year),
    hour,
  };
}

export function getBerlinToday(now: Date = new Date()): BerlinCalendarDate {
  const { date, year } = getBerlinDateHour(now);
  return { date, year };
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
