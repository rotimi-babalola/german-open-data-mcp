import { describe, expect, it } from "vitest";
import {
  isValidCalendarDate,
  isoCalendarDateSchema,
  parseCalendarDateUtcMs,
} from "../../../src/core/dates.js";

describe("core ISO calendar date helpers", () => {
  it.each([
    ["2026-01-01", Date.UTC(2026, 0, 1)],
    ["2024-02-29", Date.UTC(2024, 1, 29)],
    ["1999-01-04", Date.UTC(1999, 0, 4)],
  ])("parses and validates valid Gregorian date %s", (value, expectedUtcMs) => {
    expect(parseCalendarDateUtcMs(value)).toBe(expectedUtcMs);
    expect(isValidCalendarDate(value)).toBe(true);
    expect(isoCalendarDateSchema.parse(`  ${value}  `)).toBe(value);
  });

  it.each([
    "",
    "2026/01/01",
    "2026-1-1",
    "2026-00-10",
    "2026-13-01",
    "2026-02-30",
    "2025-02-29",
    "2026-04-31",
    "0050-01-01",
  ])("rejects invalid calendar date %j", (value) => {
    expect(parseCalendarDateUtcMs(value)).toBeUndefined();
    expect(isValidCalendarDate(value)).toBe(false);
    expect(isoCalendarDateSchema.safeParse(value).success).toBe(false);
  });
});
