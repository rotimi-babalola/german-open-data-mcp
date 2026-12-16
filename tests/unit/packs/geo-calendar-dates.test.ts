import { describe, expect, it } from "vitest";
import {
  computeInclusiveCalendarDays,
  getBerlinDateHour,
  getBerlinToday,
  isoCalendarDateSchema,
} from "../../../src/packs/geo-calendar/calendar-dates.js";

describe("calendar-dates helpers", () => {
  it("validates real YYYY-MM-DD calendar dates, trims whitespace, and rejects malformed or impossible dates", () => {
    expect(isoCalendarDateSchema.parse("2026-01-01")).toBe("2026-01-01");
    expect(isoCalendarDateSchema.parse("  2024-02-29  ")).toBe("2024-02-29");
    expect(isoCalendarDateSchema.parse("2026-12-31")).toBe("2026-12-31");

    for (const invalid of [
      "",
      "2026/01/01",
      "2026-1-1",
      "2026-00-10",
      "2026-13-01",
      "2026-02-30",
      "2025-02-29",
      "2026-04-31",
      "0050-01-01",
    ]) {
      expect(isoCalendarDateSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("computes Europe/Berlin calendar dates across CET and CEST midnight rollovers", () => {
    // 23:30 UTC on Dec 31 is already 00:30 CET on Jan 1 in Berlin
    expect(getBerlinToday(new Date("2025-12-31T23:30:00.000Z"))).toEqual({
      date: "2026-01-01",
      year: 2026,
    });
    // 22:15 UTC on Aug 14 is already 00:15 CEST on Aug 15 in Berlin
    expect(getBerlinToday(new Date("2026-08-14T22:15:00.000Z"))).toEqual({
      date: "2026-08-15",
      year: 2026,
    });
    expect(getBerlinToday(new Date("2026-06-15T12:00:00.000Z"))).toEqual({
      date: "2026-06-15",
      year: 2026,
    });
    expect(getBerlinDateHour(new Date("2025-12-31T23:30:00.000Z"))).toEqual({
      date: "2026-01-01",
      year: 2026,
      hour: 0,
    });
    expect(getBerlinDateHour(new Date("2026-06-15T12:00:00.000Z"))).toEqual({
      date: "2026-06-15",
      year: 2026,
      hour: 14,
    });
  });

  it("computes inclusive calendar days accurately across leap years and DST transitions", () => {
    expect(computeInclusiveCalendarDays("2026-03-28", "2026-03-28")).toBe(1);
    expect(computeInclusiveCalendarDays("2024-02-28", "2024-03-01")).toBe(3);
    expect(computeInclusiveCalendarDays("2026-03-28", "2026-04-11")).toBe(15);
    expect(computeInclusiveCalendarDays("2026-10-24", "2026-11-01")).toBe(9);
  });

  it("throws RangeError for malformed dates or inverted ranges", () => {
    expect(() => computeInclusiveCalendarDays("bad-date", "2026-04-01")).toThrow(RangeError);
    expect(() => computeInclusiveCalendarDays("2026-04-01", "2026-02-30")).toThrow(RangeError);
    expect(() => computeInclusiveCalendarDays("2026-08-10", "2026-08-01")).toThrow(RangeError);
    expect(() => computeInclusiveCalendarDays("2026-04-02", "2026-04-01")).toThrow(RangeError);
  });
});
