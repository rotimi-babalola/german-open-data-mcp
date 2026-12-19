import { z } from "zod";

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseCalendarDateUtcMs(value: string): number | undefined {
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

export function isValidCalendarDate(value: string): boolean {
  return parseCalendarDateUtcMs(value) !== undefined;
}

export const isoCalendarDateSchema = z
  .string()
  .trim()
  .refine(isValidCalendarDate, "Date must be a valid calendar date in YYYY-MM-DD format.");
