import { describe, expect, it } from "vitest";
import {
  SMARD_GENERATION_FILTERS,
  alignSmardTimestamps,
  computeSmardAnalytics,
  normalizeIndexTimestamps,
  normalizeSmardSeries,
  smardChunkResponseSchema,
  type ActiveGenerationSeries,
  type SmardGenerationFilterDescriptor,
} from "../../../src/packs/mobility-energy/smard-normalize.js";

const HOUR_MS = 3_600_000;

function getGenerationFilter(key: SmardGenerationFilterDescriptor["key"]) {
  const filter = SMARD_GENERATION_FILTERS.find((entry) => entry.key === key);
  if (filter === undefined) {
    throw new Error(`Missing SMARD generation filter: ${key}`);
  }
  return filter;
}

describe("smard-normalize helpers", () => {
  it("deduplicates and sorts index timestamps in ascending order", () => {
    expect(
      normalizeIndexTimestamps([1797202800000, 1795993200000, 1797202800000, 1796598000000]),
    ).toEqual([1795993200000, 1796598000000, 1797202800000]);
    expect(normalizeIndexTimestamps([])).toEqual([]);
  });

  it("validates chunk series values and rejects non-finite numbers and out-of-range timestamps", () => {
    expect(
      smardChunkResponseSchema.safeParse({
        meta_data: { version: 1 },
        series: [[1797202800000, Number.POSITIVE_INFINITY]],
      }).success,
    ).toBe(false);
    expect(
      smardChunkResponseSchema.safeParse({
        meta_data: { version: 1 },
        series: [[9_000_000_000_000_000, 1000]],
      }).success,
    ).toBe(false);
  });

  it("merges chunks newest-first with newer-over-older, later-intra-chunk, and finite-over-null precedence", () => {
    const t1 = 1796598000000;
    const t2 = t1 + HOUR_MS;
    const t3 = t2 + HOUR_MS;
    const t4 = t3 + HOUR_MS;
    const t5 = t4 + HOUR_MS;

    const newerChunk: Array<[number, number | null]> = [
      [t2, null], // older chunk finite beats newer chunk null
      [t3, 3200], // newer chunk finite beats older chunk finite
      [t4, 4100],
      [t4, 4200], // later intra-chunk finite beats earlier finite
      [t4, null], // finite beats trailing intra-chunk null
      [t5, Number.NaN], // non-finite treated as missing
    ];
    const olderChunk: Array<[number, number | null]> = [
      [t1, 1000],
      [t2, 2000],
      [t3, 3000],
      [t5, 5000],
    ];

    const points = normalizeSmardSeries([newerChunk, olderChunk], "hour", true);
    expect([...points.entries()]).toEqual([
      [t1, 1000],
      [t2, 2000],
      [t3, 3200],
      [t4, 4200],
      [t5, 5000],
    ]);
  });

  it("clamps negative generation values to 0 without -0 while preserving negative values when unclamped", () => {
    const t1 = 1797202800000;
    const t2 = t1 + HOUR_MS;
    const series: Array<[number, number | null]> = [
      [t1, -5.2],
      [t2, -0],
    ];

    const clamped = normalizeSmardSeries([series], "hour", true);
    expect(clamped.get(t1)).toBe(0);
    expect(Object.is(clamped.get(t1), -0)).toBe(false);
    expect(clamped.get(t2)).toBe(0);
    expect(Object.is(clamped.get(t2), -0)).toBe(false);

    const unclamped = normalizeSmardSeries([series], "hour", false);
    expect(unclamped.get(t1)).toBe(-5.2);
    expect(Object.is(unclamped.get(t2), -0)).toBe(false);
  });

  it("normalizes daily MWh values using DST-bounded 23h/24h/25h intervals and nominal 24h fallbacks", () => {
    const tShortGap = Date.UTC(2026, 2, 26, 23); // next timestamp is +22h (< 23h -> 24h fallback)
    const tNormal = tShortGap + 22 * HOUR_MS; // next is +24h -> 24h
    const tSpring = tNormal + 24 * HOUR_MS; // next is +23h -> 23h
    const tLargeGap = tSpring + 23 * HOUR_MS; // next is +72h (> 25h -> 24h fallback)
    const tFallBack = tLargeGap + 72 * HOUR_MS; // next trailing null is +25h -> 25h
    const tTrailingNull = tFallBack + 25 * HOUR_MS;

    const points = normalizeSmardSeries(
      [
        [
          [tShortGap, 24 * 40_000],
          [tNormal, 24 * 50_000],
          [tSpring, 23 * 51_000],
          [tLargeGap, 24 * 60_000],
          [tFallBack, 25 * 52_000],
          [tTrailingNull, null],
        ],
      ],
      "day",
      false,
    );

    expect([...points.entries()]).toEqual([
      [tShortGap, 40_000],
      [tNormal, 50_000],
      [tSpring, 51_000],
      [tLargeGap, 60_000],
      [tFallBack, 52_000],
    ]);

    // Final point with no following timestamp uses nominal 24h fallback
    const singlePoint = normalizeSmardSeries([[[tNormal, 24 * 48_000]]], "day", false);
    expect(singlePoint.get(tNormal)).toBe(48_000);
  });

  it("normalizes weekly MWh values using DST-bounded 167h/168h/169h intervals and nominal 168h fallbacks", () => {
    const tShortGap = Date.UTC(2026, 2, 2, 23); // next is +166h (< 167h -> 168h fallback)
    const tNormal = tShortGap + 166 * HOUR_MS; // next is +168h -> 168h
    const tSpring = tNormal + 168 * HOUR_MS; // next is +167h -> 167h
    const tLargeGap = tSpring + 167 * HOUR_MS; // next is +336h (> 169h -> 168h fallback)
    const tFallBack = tLargeGap + 336 * HOUR_MS; // next trailing null is +169h -> 169h
    const tTrailingNull = tFallBack + 169 * HOUR_MS;

    const points = normalizeSmardSeries(
      [
        [
          [tShortGap, 168 * 45_000],
          [tNormal, 168 * 50_000],
          [tSpring, 167 * 51_000],
          [tLargeGap, 168 * 55_000],
          [tFallBack, 169 * 60_000],
          [tTrailingNull, null],
        ],
      ],
      "week",
      false,
    );

    expect([...points.entries()]).toEqual([
      [tShortGap, 45_000],
      [tNormal, 50_000],
      [tSpring, 51_000],
      [tLargeGap, 55_000],
      [tFallBack, 60_000],
    ]);

    // Final point with no following timestamp uses nominal 168h fallback
    const singlePoint = normalizeSmardSeries([[[tNormal, 168 * 50_000]]], "week", false);
    expect(singlePoint.get(tNormal)).toBe(50_000);
  });

  it("guards alignSmardTimestamps against empty generation and non-positive or non-finite lookbackPoints", () => {
    const solar = getGenerationFilter("solar");
    const active: ActiveGenerationSeries[] = [
      { filter: solar, points: new Map([[1797202800000, 100]]) },
    ];
    expect(alignSmardTimestamps(undefined, [], 5)).toEqual([]);
    expect(alignSmardTimestamps(undefined, active, 0)).toEqual([]);
    expect(alignSmardTimestamps(undefined, active, -3)).toEqual([]);
    expect(alignSmardTimestamps(undefined, active, Number.NaN)).toEqual([]);
  });

  it("falls back to generation timestamp union when strict intersection is empty", () => {
    const t1 = 1797202800000;
    const t2 = t1 + HOUR_MS;
    const solar = getGenerationFilter("solar");
    const wind = getGenerationFilter("wind_onshore");
    const activeGeneration: ActiveGenerationSeries[] = [
      { filter: solar, points: new Map([[t1, 500]]) },
      { filter: wind, points: new Map([[t2, 1000]]) },
    ];

    const aligned = alignSmardTimestamps(undefined, activeGeneration, 5);
    expect(aligned).toEqual([t1, t2]);

    const { latestSnapshot, periodSummary } = computeSmardAnalytics(
      [t1, t2],
      undefined,
      activeGeneration,
    );
    expect(latestSnapshot).toEqual({
      timestamp: new Date(t2).toISOString(),
      demandMw: null,
      totalGenerationMw: 1000,
      renewableGenerationMw: 1000,
      conventionalGenerationMw: 0,
      renewableSharePct: 100,
      breakdown: [
        { key: "solar", label: "Solar", category: "renewable", mw: null, sharePct: null },
        {
          key: "wind_onshore",
          label: "Wind Onshore",
          category: "renewable",
          mw: 1000,
          sharePct: 100,
        },
      ],
    });
    expect(periodSummary.avgDemandMw).toBeNull();
    expect(periodSummary.minDemandMw).toBeNull();
    expect(periodSummary.maxDemandMw).toBeNull();
    expect(periodSummary.pointCount).toBe(2);
  });

  it("computes energy-weighted periodSummary renewableSharePct, demand stats, and breakdown accurately", () => {
    const t1 = 1797202800000;
    const t2 = t1 + HOUR_MS;
    const demand = new Map([
      [t1, 300],
      [t2, 700],
    ]);
    // Hour 1: solar=0, wind=100, gas=100 -> gen=200, ren=100 (50.0%)
    // Hour 2: solar=200, wind=200, gas=100 -> gen=500, ren=400 (80.0%)
    // Energy-weighted renewableSharePct = (100 + 400) / (200 + 500) * 100 = 71.4% (NOT 65.0%)
    const activeGeneration: ActiveGenerationSeries[] = [
      {
        filter: getGenerationFilter("solar"),
        points: new Map([
          [t1, 0],
          [t2, 200],
        ]),
      },
      {
        filter: getGenerationFilter("wind_onshore"),
        points: new Map([
          [t1, 100],
          [t2, 200],
        ]),
      },
      {
        filter: getGenerationFilter("gas"),
        points: new Map([
          [t1, 100],
          [t2, 100],
        ]),
      },
    ];

    const { periodSummary } = computeSmardAnalytics([t1, t2], demand, activeGeneration);
    expect(periodSummary).toEqual({
      startTimestamp: new Date(t1).toISOString(),
      endTimestamp: new Date(t2).toISOString(),
      pointCount: 2,
      avgDemandMw: 500,
      minDemandMw: 300,
      maxDemandMw: 700,
      avgGenerationMw: 350,
      avgRenewableMw: 250,
      avgConventionalMw: 100,
      renewableSharePct: 71.4,
      minRenewableSharePct: 50,
      maxRenewableSharePct: 80,
      breakdown: [
        { key: "solar", label: "Solar", category: "renewable", mw: 100, sharePct: 28.6 },
        {
          key: "wind_onshore",
          label: "Wind Onshore",
          category: "renewable",
          mw: 150,
          sharePct: 42.9,
        },
        { key: "gas", label: "Natural Gas", category: "conventional", mw: 100, sharePct: 28.6 },
      ],
    });
  });

  it("returns null percentages when total generation is zero and null breakdown metrics when a source is absent in the window", () => {
    const t1 = 1797202800000;
    const t2 = t1 + HOUR_MS;
    const demand = new Map([
      [t1, 1200],
      [t2, 1000],
    ]);
    const activeGeneration: ActiveGenerationSeries[] = [
      { filter: getGenerationFilter("solar"), points: new Map([[t1, 0]]) },
      {
        filter: getGenerationFilter("wind_onshore"),
        points: new Map([
          [t1, 600],
          [t2, 0],
        ]),
      },
      {
        filter: getGenerationFilter("gas"),
        points: new Map([
          [t1, 400],
          [t2, 0],
        ]),
      },
    ];

    const { latestSnapshot, periodSummary } = computeSmardAnalytics([t2], demand, activeGeneration);
    expect(latestSnapshot).toEqual({
      timestamp: new Date(t2).toISOString(),
      demandMw: 1000,
      totalGenerationMw: 0,
      renewableGenerationMw: 0,
      conventionalGenerationMw: 0,
      renewableSharePct: null,
      breakdown: [
        { key: "solar", label: "Solar", category: "renewable", mw: null, sharePct: null },
        {
          key: "wind_onshore",
          label: "Wind Onshore",
          category: "renewable",
          mw: 0,
          sharePct: null,
        },
        { key: "gas", label: "Natural Gas", category: "conventional", mw: 0, sharePct: null },
      ],
    });
    expect(periodSummary.renewableSharePct).toBeNull();
    expect(periodSummary.minRenewableSharePct).toBeNull();
    expect(periodSummary.maxRenewableSharePct).toBeNull();
    expect(periodSummary.breakdown[0]).toEqual({
      key: "solar",
      label: "Solar",
      category: "renewable",
      mw: null,
      sharePct: null,
    });
  });
});
