import { afterEach, describe, expect, it, vi } from "vitest";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type ToolPack,
} from "../../../src/core/registry.js";
import { geoCalendarPack, schoolHolidaysTool } from "../../../src/packs/geo-calendar/index.js";
import { createSchoolHolidaysTool } from "../../../src/packs/geo-calendar/school-holidays.js";
import { SOURCE_COOLDOWN_MS } from "../../../src/packs/geo-calendar/school-vacation-sources.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

function createGeoPackHarness(options?: {
  enabledPacks?: string;
  extraPacks?: readonly ToolPack[];
}) {
  // A fresh de_school_holidays instance per harness, so source cooldowns never leak between tests.
  const freshGeoPack: ToolPack = {
    ...geoCalendarPack,
    tools: geoCalendarPack.tools.map((tool) =>
      tool.name === "de_school_holidays" ? createSchoolHolidaysTool() : tool,
    ),
  };
  return createToolTestHarness({
    packs: [freshGeoPack, ...(options?.extraPacks ?? [])],
    serverName: "test-geo-pack",
    ...(options?.enabledPacks !== undefined ? { enabledPacks: options.enabledPacks } : {}),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("geoCalendarPack assembly & registration", () => {
  it("registers all 4 zero-key geo tools with read-only MCP annotations and respects pack gating", async () => {
    const enabledHarness = await createGeoPackHarness();
    try {
      expect(geoCalendarPack.id).toBe("geo");
      expect(enabledHarness.summary.activePacks).toEqual(["geo"]);
      expect(enabledHarness.summary.registeredTools).toEqual([
        "de_lookup_postcode",
        "de_geocode",
        "de_public_holidays",
        "de_school_holidays",
      ]);

      const { tools } = await enabledHarness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "de_lookup_postcode",
        "de_geocode",
        "de_public_holidays",
        "de_school_holidays",
      ]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }
    } finally {
      await enabledHarness.close();
    }

    const weatherStubPack: ToolPack = {
      id: "weather",
      description: "Stub weather pack for pack-gating test",
      tools: [
        defineTool({
          name: "de_stub_weather",
          pack: "weather",
          title: "Stub Weather",
          description: "Stub tool used to verify geo pack gating.",
          inputSchema: {},
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute() {
            return formatToolResult({ source: "stub", data: { ok: true } });
          },
        }),
      ],
    };

    const disabledHarness = await createGeoPackHarness({
      enabledPacks: "weather",
      extraPacks: [weatherStubPack],
    });
    try {
      expect(disabledHarness.summary.activePacks).toEqual(["weather"]);
      expect(disabledHarness.summary.skippedPacks).toEqual(["geo"]);
      expect(disabledHarness.summary.registeredTools).toEqual(["de_stub_weather"]);

      const { tools } = await disabledHarness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_stub_weather"]);
    } finally {
      await disabledHarness.close();
    }
  });
});

describe("de_school_holidays via assembled geoCalendarPack + McpServer + InMemoryTransport", () => {
  it("resolves state slug, filters out non-vacations, sorts chronologically, and computes DST-safe durationDays and Europe/Berlin isActiveToday", async () => {
    vi.useFakeTimers();
    // 2026-04-01 in Europe/Berlin -> inside Osterferien (2026-03-28..2026-04-11, crosses spring DST)
    vi.setSystemTime(new Date("2026-04-01T10:00:00.000Z"));

    const byFixture = loadJsonFixture("geo-calendar/mehr-schulferien-by-2026.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(byFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY" },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe(
        "https://www.mehr-schulferien.de/api/v2.1/federal-states/bayern/periods",
      );
      expect(calledUrl.searchParams.get("type")).toBe("vacation");
      // Default window: today .. today + 1 year, sent explicitly so both sources get the same range.
      expect(calledUrl.searchParams.get("start_date")).toBe("2026-04-01");
      expect(calledUrl.searchParams.get("end_date")).toBe("2027-04-01");

      const payload = parseToolPayload(result);
      expect(payload.source).toBe("mehr-schulferien.de");
      expect(payload.cached).toBe(false);
      // Weihnachtsferien (ended 2026-01-05) falls before the default window and is dropped.
      expect(payload.data).toEqual({
        state: "BY",
        stateName: "Bayern",
        count: 3,
        periods: [
          {
            name: "Osterferien",
            startDate: "2026-03-28",
            endDate: "2026-04-11",
            durationDays: 15,
            isActiveToday: true,
          },
          {
            name: "Sommerferien",
            startDate: "2026-08-03",
            endDate: "2026-09-14",
            durationDays: 43,
            isActiveToday: false,
          },
          {
            name: "Herbstferien",
            startDate: "2026-10-24",
            endDate: "2026-11-01",
            durationDays: 9,
            isActiveToday: false,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("maps all 16 BundeslandCode values to their exact mehr-schulferien.de API v2.1 slugs", async () => {
    const expectedSlugByState: ReadonlyArray<readonly [string, string, string]> = [
      ["BW", "baden-wuerttemberg", "Baden-Württemberg"],
      ["BY", "bayern", "Bayern"],
      ["BE", "berlin", "Berlin"],
      ["BB", "brandenburg", "Brandenburg"],
      ["HB", "bremen", "Bremen"],
      ["HH", "hamburg", "Hamburg"],
      ["HE", "hessen", "Hessen"],
      ["MV", "mecklenburg-vorpommern", "Mecklenburg-Vorpommern"],
      ["NI", "niedersachsen", "Niedersachsen"],
      ["NW", "nordrhein-westfalen", "Nordrhein-Westfalen"],
      ["RP", "rheinland-pfalz", "Rheinland-Pfalz"],
      ["SL", "saarland", "Saarland"],
      ["SN", "sachsen", "Sachsen"],
      ["ST", "sachsen-anhalt", "Sachsen-Anhalt"],
      ["SH", "schleswig-holstein", "Schleswig-Holstein"],
      ["TH", "thueringen", "Thüringen"],
    ];

    const emptyFixture = loadJsonFixture("geo-calendar/mehr-schulferien-empty.json");
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(emptyFixture)));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      for (const [index, [state, expectedSlug, expectedName]] of expectedSlugByState.entries()) {
        const result = await harness.client.callTool({
          name: "de_school_holidays",
          arguments: { state },
        });
        expect(result.isError).toBeUndefined();

        const calledUrl = new URL(String(fetchMock.mock.calls[index]?.[0]));
        expect(calledUrl.origin + calledUrl.pathname).toBe(
          `https://www.mehr-schulferien.de/api/v2.1/federal-states/${expectedSlug}/periods`,
        );
        expect(calledUrl.searchParams.get("type")).toBe("vacation");

        const payload = parseToolPayload(result);
        expect(payload.data).toEqual({
          state,
          stateName: expectedName,
          count: 0,
          periods: [],
        });
      }
      expect(fetchMock).toHaveBeenCalledTimes(16);
    } finally {
      await harness.close();
    }
  });

  it("forwards startDate and endDate (combined and single-bound), keeps overlapping vacations, and filters out non-vacation and out-of-range periods", async () => {
    vi.useFakeTimers();
    // 2026-03-27T23:30:00Z is 2026-03-28 00:30 CET in Berlin -> first day of Osterferien
    vi.setSystemTime(new Date("2026-03-27T23:30:00.000Z"));

    const byFixture = loadJsonFixture("geo-calendar/mehr-schulferien-by-2026.json") as {
      data: Array<Record<string, unknown>>;
    };
    const fixtureWithExtraEntries = {
      ...byFixture,
      data: [
        ...byFixture.data,
        {
          id: 998,
          starts_on: "2026-03-28",
          ends_on: "2026-03-28",
          name: "Brückentag",
          type: "school_vacation",
          is_school_vacation: true,
        },
        {
          id: 997,
          starts_on: "2026-04-03",
          ends_on: "2026-04-03",
          name: "Karfreitag",
          type: "holiday",
        },
        {
          id: 996,
          starts_on: "2026-04-06",
          ends_on: "2026-04-06",
          name: "Ostermontag",
          is_public_holiday: true,
        },
      ],
    };

    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(fixtureWithExtraEntries)));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      // Combined startDate + endDate
      const bothResult = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", startDate: "2026-01-01", endDate: "2026-05-01" },
      });

      expect(bothResult.isError).toBeUndefined();
      const bothUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(bothUrl.searchParams.get("type")).toBe("vacation");
      expect(bothUrl.searchParams.get("start_date")).toBe("2026-01-01");
      expect(bothUrl.searchParams.get("end_date")).toBe("2026-05-01");

      const bothPayload = parseToolPayload(bothResult);
      expect(bothPayload.data).toEqual({
        state: "BY",
        stateName: "Bayern",
        startDate: "2026-01-01",
        endDate: "2026-05-01",
        count: 3,
        periods: [
          {
            name: "Weihnachtsferien",
            startDate: "2025-12-22",
            endDate: "2026-01-05",
            durationDays: 15,
            isActiveToday: false,
          },
          {
            name: "Brückentag",
            startDate: "2026-03-28",
            endDate: "2026-03-28",
            durationDays: 1,
            isActiveToday: true,
          },
          {
            name: "Osterferien",
            startDate: "2026-03-28",
            endDate: "2026-04-11",
            durationDays: 15,
            isActiveToday: true,
          },
        ],
      });

      // startDate-only
      const startOnlyResult = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", startDate: "2026-09-01" },
      });
      const startOnlyUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(startOnlyUrl.searchParams.get("start_date")).toBe("2026-09-01");
      expect(startOnlyUrl.searchParams.get("end_date")).toBe("2027-09-01");
      const startOnlyPayload = parseToolPayload<{
        data: { startDate?: string; endDate?: string; periods: Array<{ name: string }> };
      }>(startOnlyResult);
      expect(startOnlyPayload.data.startDate).toBe("2026-09-01");
      expect(startOnlyPayload.data.endDate).toBeUndefined();
      expect(startOnlyPayload.data.periods.map((p) => p.name)).toEqual([
        "Sommerferien",
        "Herbstferien",
      ]);

      // endDate-only
      const endOnlyResult = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", endDate: "2026-01-01" },
      });
      const endOnlyUrl = new URL(String(fetchMock.mock.calls[2]?.[0]));
      // Past endDate only: look back one year from it.
      expect(endOnlyUrl.searchParams.get("start_date")).toBe("2025-01-01");
      expect(endOnlyUrl.searchParams.get("end_date")).toBe("2026-01-01");
      const endOnlyPayload = parseToolPayload<{
        data: { startDate?: string; endDate?: string; periods: Array<{ name: string }> };
      }>(endOnlyResult);
      expect(endOnlyPayload.data.startDate).toBeUndefined();
      expect(endOnlyPayload.data.endDate).toBe("2026-01-01");
      expect(endOnlyPayload.data.periods.map((p) => p.name)).toEqual(["Weihnachtsferien"]);
    } finally {
      await harness.close();
    }
  });

  it("evaluates isActiveToday accurately on the final day and day after a vacation period", async () => {
    vi.useFakeTimers();

    const byFixture = loadJsonFixture("geo-calendar/mehr-schulferien-by-2026.json");
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(byFixture)));
    vi.stubGlobal("fetch", fetchMock);

    // Final day of Osterferien: 2026-04-11
    vi.setSystemTime(new Date("2026-04-11T18:00:00.000Z"));
    const lastDayHarness = await createGeoPackHarness();
    try {
      const payload = parseToolPayload<{
        data: { periods: Array<{ name: string; isActiveToday: boolean }> };
      }>(
        await lastDayHarness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY", startDate: "2026-04-01" },
        }),
      );
      expect(payload.data.periods.find((p) => p.name === "Osterferien")?.isActiveToday).toBe(true);
    } finally {
      await lastDayHarness.close();
    }

    // Day after Osterferien: 2026-04-12
    vi.setSystemTime(new Date("2026-04-12T10:00:00.000Z"));
    const afterHarness = await createGeoPackHarness();
    try {
      const payload = parseToolPayload<{
        data: { periods: Array<{ name: string; isActiveToday: boolean }> };
      }>(
        await afterHarness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY", startDate: "2026-04-01" },
        }),
      );
      expect(payload.data.periods.find((p) => p.name === "Osterferien")?.isActiveToday).toBe(false);
    } finally {
      await afterHarness.close();
    }
  });

  it("rejects invalid state codes, malformed or impossible dates, and inverted ranges before touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const badState = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "NATIONAL" },
      });
      expect(badState.isError).toBe(true);

      const badFormat = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", startDate: "2026/01/01" },
      });
      expect(badFormat.isError).toBe(true);

      const impossibleDate = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", startDate: "2026-02-30" },
      });
      expect(impossibleDate.isError).toBe(true);

      const nonLeapFeb29 = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", endDate: "2025-02-29" },
      });
      expect(nonLeapFeb29.isError).toBe(true);

      const invertedRange = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", startDate: "2026-09-01", endDate: "2026-08-01" },
      });
      expect(invertedRange.isError).toBe(true);
      const invertedPayload = parseToolPayload<{
        source: string;
        error: { code: string; issues: Array<{ path: string }> };
      }>(invertedRange);
      expect(invertedPayload.source).toBe("mehr-schulferien.de");
      expect(invertedPayload.error.code).toBe("INVALID_INPUT");
      expect(invertedPayload.error.issues[0]?.path).toBe("endDate");

      // Direct execute call also formats invalid input as structured INVALID_INPUT
      const directInvalid = await schoolHolidaysTool.execute(
        { state: "XX", startDate: "2025-02-29" },
        harness.ctx,
      );
      expect(directInvalid.isError).toBe(true);
      const directPayload = parseToolPayload<{
        source: string;
        error: { code: string };
      }>(directInvalid);
      expect(directPayload.source).toBe("mehr-schulferien.de");
      expect(directPayload.error.code).toBe("INVALID_INPUT");

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("caches responses for 24 hours (86400s) and re-fetches after TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));

    const byFixture = loadJsonFixture("geo-calendar/mehr-schulferien-by-2026.json");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(byFixture))
      .mockResolvedValueOnce(jsonResponse(byFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    // Explicit dates keep the cache key stable when the clock crosses midnight.
    const args = { state: "BY", startDate: "2026-03-01", endDate: "2027-03-01" };
    try {
      const first = parseToolPayload(
        await harness.client.callTool({ name: "de_school_holidays", arguments: args }),
      );
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-03-01T10:00:00.000Z");

      vi.advanceTimersByTime(86_399_000);
      const second = parseToolPayload(
        await harness.client.callTool({ name: "de_school_holidays", arguments: args }),
      );
      expect(second.cached).toBe(true);
      expect(second.retrievedAt).toBe("2026-03-01T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        await harness.client.callTool({ name: "de_school_holidays", arguments: args }),
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("converts upstream HTTP 4xx, 5xx, timeout, and malformed schema responses cleanly", async () => {
    const timeoutError = new Error("Request timed out");
    timeoutError.name = "TimeoutError";

    const primaryMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503))
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(jsonResponse({ notData: [] }, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                name: "Inverted Break",
                starts_on: "2026-08-10",
                ends_on: "2026-08-01",
                type: "school_vacation",
              },
            ],
          },
          200,
        ),
      );
    // The OpenHolidays fallback is also down, so the primary error must surface unchanged.
    const fetchMock = vi.fn((input: unknown) =>
      String(input).startsWith(OPENHOLIDAYS_URL_PREFIX)
        ? Promise.resolve(jsonResponse({ error: "down" }, 525))
        : primaryMock(input),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const err404 = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BW" },
      });
      expect(err404.isError).toBe(true);
      const err404Payload = parseToolPayload<{
        source: string;
        error: { code: string; status: number };
      }>(err404);
      expect(err404Payload.source).toBe("mehr-schulferien.de");
      expect(err404Payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(err404Payload.error.status).toBe(404);

      const err503 = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BE" },
      });
      expect(err503.isError).toBe(true);
      const err503Payload = parseToolPayload<{
        source: string;
        error: { code: string; status: number };
      }>(err503);
      expect(err503Payload.source).toBe("mehr-schulferien.de");
      expect(err503Payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(err503Payload.error.status).toBe(503);

      const errTimeout = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HB" },
      });
      expect(errTimeout.isError).toBe(true);
      const errTimeoutPayload = parseToolPayload<{
        source: string;
        error: { code: string };
      }>(errTimeout);
      expect(errTimeoutPayload.source).toBe("mehr-schulferien.de");
      expect(errTimeoutPayload.error.code).toBe("UPSTREAM_TIMEOUT");

      const errMissingData = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HH" },
      });
      expect(errMissingData.isError).toBe(true);
      const errMissingDataPayload = parseToolPayload<{
        source: string;
        error: { code: string };
      }>(errMissingData);
      expect(errMissingDataPayload.source).toBe("mehr-schulferien.de");
      expect(errMissingDataPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");

      const errInvertedDates = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HE" },
      });
      expect(errInvertedDates.isError).toBe(true);
      const errInvertedPayload = parseToolPayload<{
        source: string;
        error: { code: string };
      }>(errInvertedDates);
      expect(errInvertedPayload.source).toBe("mehr-schulferien.de");
      expect(errInvertedPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");

      // 404 skips the fallback; 503, timeout, and both schema errors each try it once.
      const fallbackCalls = fetchMock.mock.calls.filter(([input]) =>
        String(input).startsWith(OPENHOLIDAYS_URL_PREFIX),
      );
      expect(fallbackCalls).toHaveLength(4);
    } finally {
      await harness.close();
    }
  });
});

const OPENHOLIDAYS_URL_PREFIX = "https://openholidaysapi.org/SchoolHolidays";

function routeFetch(primary: () => Promise<Response>, fallback: () => Promise<Response>) {
  return vi.fn((input: unknown) =>
    String(input).startsWith(OPENHOLIDAYS_URL_PREFIX) ? fallback() : primary(),
  );
}

describe("de_school_holidays openholidaysapi.org fallback", () => {
  it("uses openholidaysapi.org when mehr-schulferien.de returns HTTP 525 and attributes the backup source", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T11:00:00.000Z"));

    const nwFixture = loadJsonFixture("geo-calendar/openholidays-nw-2027.json");
    const fetchMock = routeFetch(
      () => Promise.resolve(new Response("error code: 525", { status: 525 })),
      () => Promise.resolve(jsonResponse(nwFixture)),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "NW" },
      });

      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<{
        source: string;
        data: {
          count: number;
          periods: Array<{ name: string; startDate: string; isActiveToday: boolean }>;
          fallback: unknown;
        };
      }>(result);
      expect(payload.source).toBe("openholidaysapi.org");
      expect(payload.data.fallback).toEqual({
        primarySource: "mehr-schulferien.de",
        reason: "HTTP 525",
      });
      expect(payload.data.count).toBe(6);
      expect(payload.data.periods[0]).toEqual({
        name: "Weihnachtsferien",
        startDate: "2026-12-23",
        endDate: "2027-01-06",
        durationDays: 15,
        isActiveToday: true,
      });
    } finally {
      await harness.close();
    }
  });

  it("builds the OpenHolidays URL with DE-<state>, German names, and a default today..+1 year window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T11:00:00.000Z"));

    const fetchMock = routeFetch(
      () => Promise.resolve(jsonResponse({ error: "unavailable" }, 503)),
      () => Promise.resolve(jsonResponse([])),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      await harness.client.callTool({ name: "de_school_holidays", arguments: { state: "BY" } });

      const fallbackUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(fallbackUrl.origin + fallbackUrl.pathname).toBe(OPENHOLIDAYS_URL_PREFIX);
      expect(Object.fromEntries(fallbackUrl.searchParams)).toEqual({
        countryIsoCode: "DE",
        subdivisionCode: "DE-BY",
        languageIsoCode: "DE",
        validFrom: "2026-12-24",
        validTo: "2027-12-24",
      });
    } finally {
      await harness.close();
    }
  });

  it("forwards an explicit startDate/endDate range to OpenHolidays", async () => {
    const fetchMock = routeFetch(
      () => Promise.resolve(jsonResponse({ error: "unavailable" }, 502)),
      () => Promise.resolve(jsonResponse([])),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HE", startDate: "2027-01-01", endDate: "2027-03-01" },
      });

      const fallbackUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(fallbackUrl.searchParams.get("validFrom")).toBe("2027-01-01");
      expect(fallbackUrl.searchParams.get("validTo")).toBe("2027-03-01");
    } finally {
      await harness.close();
    }
  });

  it("looks back one year when only a past endDate is given, so the window is never inverted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T11:00:00.000Z"));

    const fetchMock = routeFetch(
      () => Promise.resolve(jsonResponse({ error: "unavailable" }, 503)),
      () => Promise.resolve(jsonResponse([])),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BE", endDate: "2026-06-30" },
      });

      const fallbackUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(fallbackUrl.searchParams.get("validFrom")).toBe("2025-06-30");
      expect(fallbackUrl.searchParams.get("validTo")).toBe("2026-06-30");
    } finally {
      await harness.close();
    }
  });

  it("prefers the German name, falls back to the first translation, and drops out-of-range periods", async () => {
    const fetchMock = routeFetch(
      () => Promise.resolve(jsonResponse({ error: "unavailable" }, 503)),
      () =>
        Promise.resolve(
          jsonResponse([
            {
              startDate: "2027-03-22",
              endDate: "2027-04-03",
              type: "School",
              name: [
                { language: "EN", text: "Easter holidays" },
                { language: "DE", text: " Osterferien " },
              ],
            },
            {
              startDate: "2027-05-18",
              endDate: "2027-05-18",
              type: "School",
              name: [{ language: "EN", text: "Whitsun" }],
            },
            {
              startDate: "2027-07-19",
              endDate: "2027-08-31",
              type: "School",
              name: [{ language: "DE", text: "Sommerferien" }],
            },
          ]),
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const payload = parseToolPayload<{ data: { periods: Array<{ name: string }> } }>(
        await harness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "NW", startDate: "2027-03-01", endDate: "2027-06-01" },
        }),
      );
      expect(payload.data.periods.map((p) => p.name)).toEqual(["Osterferien", "Whitsun"]);
    } finally {
      await harness.close();
    }
  });

  it("does not call the fallback on a 4xx client error from mehr-schulferien.de", async () => {
    const fetchMock = routeFetch(
      () => Promise.resolve(jsonResponse({ error: "not found" }, 404)),
      () => Promise.resolve(jsonResponse([])),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "SN" },
      });
      expect(result.isError).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });

  it("reports the original mehr-schulferien.de error when the fallback returns a malformed payload", async () => {
    const fetchMock = routeFetch(
      () => Promise.resolve(new Response("error code: 525", { status: 525 })),
      () => Promise.resolve(jsonResponse({ unexpected: true })),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "TH" },
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{ source: string; error: { status: number } }>(result);
      expect(payload.source).toBe("mehr-schulferien.de");
      expect(payload.error.status).toBe(525);
    } finally {
      await harness.close();
    }
  });

  it.each([
    ["a network failure", () => Promise.reject(new TypeError("fetch failed")), "NETWORK_ERROR"],
    ["an upstream 429", () => Promise.resolve(jsonResponse({}, 429)), "HTTP 429"],
    [
      "a malformed payload",
      () => Promise.resolve(jsonResponse({ notData: [] })),
      "UPSTREAM_SCHEMA_ERROR",
    ],
  ])("falls back on %s and reports the reason", async (_label, primary, reason) => {
    vi.stubGlobal(
      "fetch",
      routeFetch(primary, () => Promise.resolve(jsonResponse([]))),
    );

    const harness = await createGeoPackHarness();
    try {
      const payload = parseToolPayload<{ source: string; data: { fallback: unknown } }>(
        await harness.client.callTool({ name: "de_school_holidays", arguments: { state: "SL" } }),
      );
      expect(payload.source).toBe("openholidaysapi.org");
      expect(payload.data.fallback).toEqual({ primarySource: "mehr-schulferien.de", reason });
    } finally {
      await harness.close();
    }
  });
});

describe("de_school_holidays source cooldown", () => {
  const isFallbackCall = (input: unknown) => String(input).startsWith(OPENHOLIDAYS_URL_PREFIX);

  it("skips mehr-schulferien.de while it is cooling down, then tries it again after the cooldown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T11:00:00.000Z"));

    const fetchMock = routeFetch(
      () => Promise.resolve(new Response("error code: 525", { status: 525 })),
      () => Promise.resolve(jsonResponse([])),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    const call = (state: string) =>
      harness.client.callTool({ name: "de_school_holidays", arguments: { state } });
    const primaryCalls = () => fetchMock.mock.calls.filter(([input]) => !isFallbackCall(input));
    try {
      await call("NW");
      expect(primaryCalls()).toHaveLength(1);

      // Within the cooldown: straight to the backup, still reporting the remembered reason.
      const cooled = parseToolPayload<{ source: string; data: { fallback: unknown } }>(
        await call("BY"),
      );
      expect(primaryCalls()).toHaveLength(1);
      expect(cooled.source).toBe("openholidaysapi.org");
      expect(cooled.data.fallback).toEqual({
        primarySource: "mehr-schulferien.de",
        reason: "HTTP 525",
      });

      vi.advanceTimersByTime(SOURCE_COOLDOWN_MS);
      await call("HE");
      expect(primaryCalls()).toHaveLength(2);
    } finally {
      await harness.close();
    }
  });

  it("retries mehr-schulferien.de as a last resort when the backup fails during the cooldown", async () => {
    const primary = vi
      .fn()
      .mockResolvedValueOnce(new Response("error code: 525", { status: 525 }))
      .mockImplementation(() =>
        Promise.resolve(jsonResponse(loadJsonFixture("geo-calendar/mehr-schulferien-empty.json"))),
      );
    const backup = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([]))
      .mockImplementation(() => Promise.resolve(jsonResponse({ error: "down" }, 503)));
    vi.stubGlobal("fetch", routeFetch(primary, backup));

    const harness = await createGeoPackHarness();
    const call = async (state: string) =>
      parseToolPayload<{ source: string; data: { fallback?: unknown } }>(
        await harness.client.callTool({ name: "de_school_holidays", arguments: { state } }),
      );
    try {
      expect((await call("NW")).source).toBe("openholidaysapi.org");

      const lastResort = await call("BY");
      expect(lastResort.source).toBe("mehr-schulferien.de");
      expect(lastResort.data.fallback).toBeUndefined();
      expect(backup).toHaveBeenCalledTimes(2);

      // The primary's success cleared the cooldown, so the next call goes to it first.
      expect((await call("HE")).source).toBe("mehr-schulferien.de");
      expect(backup).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });
});

describe("de_school_holidays date window limit", () => {
  it("rejects windows longer than 1095 days before touching the network", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T11:00:00.000Z"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      for (const args of [
        { state: "BY", startDate: "2026-01-01", endDate: "2029-12-31" },
        // endDate-only in the future: the window runs from today, so it is too long as well.
        { state: "BY", endDate: "2035-01-01" },
      ]) {
        const result = await harness.client.callTool({
          name: "de_school_holidays",
          arguments: args,
        });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<{
          source: string;
          error: { code: string; issues: Array<{ path: string }> };
        }>(result);
        expect(payload.source).toBe("mehr-schulferien.de");
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(payload.error.issues[0]?.path).toBe("endDate");
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("accepts a window of exactly 1095 days (inclusive)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(loadJsonFixture("geo-calendar/mehr-schulferien-empty.json")));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BY", startDate: "2027-01-01", endDate: "2029-12-30" },
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });
});
