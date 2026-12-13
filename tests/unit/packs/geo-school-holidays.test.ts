import { afterEach, describe, expect, it, vi } from "vitest";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type ToolPack,
} from "../../../src/core/registry.js";
import { geoCalendarPack, schoolHolidaysTool } from "../../../src/packs/geo-calendar/index.js";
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
  return createToolTestHarness({
    packs: [geoCalendarPack, ...(options?.extraPacks ?? [])],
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
      expect(calledUrl.searchParams.has("start_date")).toBe(false);
      expect(calledUrl.searchParams.has("end_date")).toBe(false);

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.source).toBe("mehr-schulferien.de");
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        state: "BY",
        stateName: "Bayern",
        count: 4,
        periods: [
          {
            name: "Weihnachtsferien",
            startDate: "2025-12-22",
            endDate: "2026-01-05",
            durationDays: 15,
            isActiveToday: false,
          },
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

        const payload = parseToolPayload(
          result as { content: Array<{ type: string; text?: string }> },
        );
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

      const bothPayload = parseToolPayload(
        bothResult as { content: Array<{ type: string; text?: string }> },
      );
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
      expect(startOnlyUrl.searchParams.has("end_date")).toBe(false);
      const startOnlyPayload = parseToolPayload(
        startOnlyResult as { content: Array<{ type: string; text?: string }> },
      ) as { data: { startDate?: string; endDate?: string; periods: Array<{ name: string }> } };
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
      expect(endOnlyUrl.searchParams.has("start_date")).toBe(false);
      expect(endOnlyUrl.searchParams.get("end_date")).toBe("2026-01-01");
      const endOnlyPayload = parseToolPayload(
        endOnlyResult as { content: Array<{ type: string; text?: string }> },
      ) as { data: { startDate?: string; endDate?: string; periods: Array<{ name: string }> } };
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
      const payload = parseToolPayload(
        (await lastDayHarness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY" },
        })) as { content: Array<{ type: string; text?: string }> },
      ) as { data: { periods: Array<{ name: string; isActiveToday: boolean }> } };
      expect(payload.data.periods.find((p) => p.name === "Osterferien")?.isActiveToday).toBe(true);
    } finally {
      await lastDayHarness.close();
    }

    // Day after Osterferien: 2026-04-12
    vi.setSystemTime(new Date("2026-04-12T10:00:00.000Z"));
    const afterHarness = await createGeoPackHarness();
    try {
      const payload = parseToolPayload(
        (await afterHarness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY" },
        })) as { content: Array<{ type: string; text?: string }> },
      ) as { data: { periods: Array<{ name: string; isActiveToday: boolean }> } };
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
      const invertedPayload = parseToolPayload(
        invertedRange as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string; issues: Array<{ path: string }> } };
      expect(invertedPayload.source).toBe("mehr-schulferien.de");
      expect(invertedPayload.error.code).toBe("INVALID_INPUT");
      expect(invertedPayload.error.issues[0]?.path).toBe("endDate");

      // Direct execute call also formats invalid input as structured INVALID_INPUT
      const directInvalid = await schoolHolidaysTool.execute(
        { state: "XX", startDate: "2025-02-29" },
        harness.ctx,
      );
      expect(directInvalid.isError).toBe(true);
      const directPayload = parseToolPayload(
        directInvalid as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string } };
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
    try {
      const first = parseToolPayload(
        (await harness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-03-01T10:00:00.000Z");

      vi.advanceTimersByTime(86_399_000);
      const second = parseToolPayload(
        (await harness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(second.cached).toBe(true);
      expect(second.retrievedAt).toBe("2026-03-01T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        (await harness.client.callTool({
          name: "de_school_holidays",
          arguments: { state: "BY" },
        })) as { content: Array<{ type: string; text?: string }> },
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

    const fetchMock = vi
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
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createGeoPackHarness();
    try {
      const err404 = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BW" },
      });
      expect(err404.isError).toBe(true);
      const err404Payload = parseToolPayload(
        err404 as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(err404Payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(err404Payload.error.status).toBe(404);

      const err503 = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "BE" },
      });
      expect(err503.isError).toBe(true);
      const err503Payload = parseToolPayload(
        err503 as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(err503Payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(err503Payload.error.status).toBe(503);

      const errTimeout = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HB" },
      });
      expect(errTimeout.isError).toBe(true);
      const errTimeoutPayload = parseToolPayload(
        errTimeout as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errTimeoutPayload.error.code).toBe("UPSTREAM_TIMEOUT");

      const errMissingData = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HH" },
      });
      expect(errMissingData.isError).toBe(true);
      const errMissingDataPayload = parseToolPayload(
        errMissingData as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errMissingDataPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");

      const errInvertedDates = await harness.client.callTool({
        name: "de_school_holidays",
        arguments: { state: "HE" },
      });
      expect(errInvertedDates.isError).toBe(true);
      const errInvertedPayload = parseToolPayload(
        errInvertedDates as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errInvertedPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
    } finally {
      await harness.close();
    }
  });
});
