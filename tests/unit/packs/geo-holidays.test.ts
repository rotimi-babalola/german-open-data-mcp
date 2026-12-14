import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import { BUNDESLAND_CODES } from "../../../src/packs/geo-calendar/bundesland.js";
import { publicHolidaysTool } from "../../../src/packs/geo-calendar/holidays.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

function createHolidaysHarness() {
  return createToolTestHarness({
    packId: "geo",
    tools: [publicHolidaysTool],
    serverName: "test-public-holidays",
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_public_holidays via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_public_holidays with read-only MCP annotations", async () => {
    const harness = await createHolidaysHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_public_holidays");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
    } finally {
      await harness.close();
    }
  });

  it("defaults state to NATIONAL, sorts holidays chronologically, omits empty notes, and omits current-year helpers for non-current years", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-15T10:00:00.000Z"));

    const nationalFixture = loadJsonFixture("geo-calendar/feiertage-national-2026.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(nationalFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createHolidaysHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026 },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://feiertage-api.de/api/");
      expect(calledUrl.searchParams.get("jahr")).toBe("2026");
      expect(calledUrl.searchParams.get("nur_land")).toBe("NATIONAL");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.source).toBe("feiertage-api.de");
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        year: 2026,
        state: "NATIONAL",
        count: 9,
        holidays: [
          { name: "Neujahrstag", date: "2026-01-01", state: "NATIONAL" },
          { name: "Karfreitag", date: "2026-04-03", state: "NATIONAL" },
          { name: "Ostermontag", date: "2026-04-06", state: "NATIONAL" },
          { name: "Tag der Arbeit", date: "2026-05-01", state: "NATIONAL" },
          { name: "Christi Himmelfahrt", date: "2026-05-14", state: "NATIONAL" },
          { name: "Pfingstmontag", date: "2026-05-25", state: "NATIONAL" },
          { name: "Tag der Deutschen Einheit", date: "2026-10-03", state: "NATIONAL" },
          { name: "1. Weihnachtstag", date: "2026-12-25", state: "NATIONAL" },
          { name: "2. Weihnachtstag", date: "2026-12-26", state: "NATIONAL" },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("queries state-specific holidays, trims non-empty notes, and tie-breaks same-day holidays deterministically by name", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-05-01T12:00:00.000Z"));

    const byFixture = loadJsonFixture("geo-calendar/feiertage-by-2026.json") as Record<
      string,
      { datum: string; hinweis: string }
    >;
    const fixtureWithSameDay = {
      ...byFixture,
      "Zweiter Sonderfeiertag": { datum: "2026-08-08", hinweis: "" },
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(fixtureWithSameDay));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createHolidaysHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });

      expect(result.isError).toBeUndefined();
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.searchParams.get("jahr")).toBe("2026");
      expect(calledUrl.searchParams.get("nur_land")).toBe("BY");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        year: 2026,
        state: "BY",
        count: 7,
        holidays: [
          { name: "Neujahrstag", date: "2026-01-01", state: "BY" },
          { name: "Heilige Drei Könige", date: "2026-01-06", state: "BY" },
          { name: "Fronleichnam", date: "2026-06-04", state: "BY" },
          {
            name: "Augsburger Friedensfest",
            date: "2026-08-08",
            state: "BY",
            note: "Nur im Stadtgebiet Augsburg.",
          },
          { name: "Zweiter Sonderfeiertag", date: "2026-08-08", state: "BY" },
          {
            name: "Mariä Himmelfahrt",
            date: "2026-08-15",
            state: "BY",
            note: "Nur in Gemeinden mit überwiegend katholischer Bevölkerung.",
          },
          { name: "Allerheiligen", date: "2026-11-01", state: "BY" },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("computes isTodayHoliday and nextHoliday in Europe/Berlin across before-holiday, on-holiday, post-last-holiday, and UTC/CET midnight boundaries", async () => {
    vi.useFakeTimers();

    const nationalFixture = loadJsonFixture("geo-calendar/feiertage-national-2026.json");
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(nationalFixture)));
    vi.stubGlobal("fetch", fetchMock);

    // 1) UTC Dec 31 23:30Z is already Jan 1 00:30 CET in Europe/Berlin -> current year is 2026 & Neujahrstag is today!
    vi.setSystemTime(new Date("2025-12-31T23:30:00.000Z"));
    const midnightHarness = await createHolidaysHarness();
    try {
      const midnightPayload = parseToolPayload(
        (await midnightHarness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(midnightPayload.data).toMatchObject({
        year: 2026,
        state: "NATIONAL",
        isTodayHoliday: true,
        nextHoliday: { name: "Karfreitag", date: "2026-04-03", state: "NATIONAL" },
      });
    } finally {
      await midnightHarness.close();
    }

    // 2) Before a holiday (2026-04-02 in Berlin)
    vi.setSystemTime(new Date("2026-04-02T12:00:00.000Z"));
    const beforeHarness = await createHolidaysHarness();
    try {
      const beforePayload = parseToolPayload(
        (await beforeHarness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(beforePayload.data).toMatchObject({
        isTodayHoliday: false,
        nextHoliday: { name: "Karfreitag", date: "2026-04-03", state: "NATIONAL" },
      });
    } finally {
      await beforeHarness.close();
    }

    // 3) After the last holiday of 2026 (2026-12-27 in Berlin) -> nextHoliday is null
    vi.setSystemTime(new Date("2026-12-27T12:00:00.000Z"));
    const afterHarness = await createHolidaysHarness();
    try {
      const afterPayload = parseToolPayload(
        (await afterHarness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(afterPayload.data).toMatchObject({
        isTodayHoliday: false,
        nextHoliday: null,
      });
    } finally {
      await afterHarness.close();
    }

    // 4) Summer (CEST = UTC+2) midnight rollover: 2026-08-14T22:15:00Z is 2026-08-15 00:15 CEST in Berlin
    vi.setSystemTime(new Date("2026-08-14T22:15:00.000Z"));
    const byFixture = loadJsonFixture("geo-calendar/feiertage-by-2026.json");
    fetchMock.mockImplementationOnce(() => Promise.resolve(jsonResponse(byFixture)));
    const cestHarness = await createHolidaysHarness();
    try {
      const cestPayload = parseToolPayload(
        (await cestHarness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "BY" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(cestPayload.data).toMatchObject({
        isTodayHoliday: true,
        nextHoliday: { name: "Allerheiligen", date: "2026-11-01", state: "BY" },
      });
    } finally {
      await cestHarness.close();
    }
  });

  it("queries feiertage-api.de with nur_land for all 16 BundeslandCode values and accepts leap-day dates", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          Schalttag: { datum: "2024-02-29", hinweis: "" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createHolidaysHarness();
    try {
      for (const [index, state] of BUNDESLAND_CODES.entries()) {
        const result = await harness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2024, state },
        });
        expect(result.isError).toBeUndefined();
        const calledUrl = new URL(String(fetchMock.mock.calls[index]?.[0]));
        expect(calledUrl.origin + calledUrl.pathname).toBe("https://feiertage-api.de/api/");
        expect(calledUrl.searchParams.get("jahr")).toBe("2024");
        expect(calledUrl.searchParams.get("nur_land")).toBe(state);
      }
      expect(fetchMock).toHaveBeenCalledTimes(16);
    } finally {
      await harness.close();
    }
  });

  it("rejects out-of-range years, non-integer years, and invalid state codes before touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createHolidaysHarness();
    try {
      const tooEarly = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2019 },
      });
      expect(tooEarly.isError).toBe(true);
      expect(
        (tooEarly as { content: Array<{ type: string; text?: string }> }).content[0]?.text,
      ).toContain("year");

      const tooLate = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2036 },
      });
      expect(tooLate.isError).toBe(true);

      const nonInteger = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026.5 },
      });
      expect(nonInteger.isError).toBe(true);

      const badState = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "DE" },
      });
      expect(badState.isError).toBe(true);
      expect(
        (badState as { content: Array<{ type: string; text?: string }> }).content[0]?.text,
      ).toContain("state");

      // Direct execute call also formats invalid input as structured INVALID_INPUT
      const directInvalid = await publicHolidaysTool.execute(
        { year: 2019, state: "BAD" },
        harness.ctx,
      );
      expect(directInvalid.isError).toBe(true);
      const directPayload = parseToolPayload(
        directInvalid as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string; issues: Array<{ path: string }> } };
      expect(directPayload.source).toBe("feiertage-api.de");
      expect(directPayload.error.code).toBe("INVALID_INPUT");
      expect(directPayload.error.issues.length).toBeGreaterThan(0);

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("caches responses for 24 hours (86400s) and re-fetches after TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));

    const nationalFixture = loadJsonFixture("geo-calendar/feiertage-national-2026.json");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(nationalFixture))
      .mockResolvedValueOnce(jsonResponse(nationalFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createHolidaysHarness();
    try {
      const first = parseToolPayload(
        (await harness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-03-01T10:00:00.000Z");

      vi.advanceTimersByTime(86_399_000);
      const second = parseToolPayload(
        (await harness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026, state: "NATIONAL" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(second.cached).toBe(true);
      expect(second.retrievedAt).toBe("2026-03-01T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        (await harness.client.callTool({
          name: "de_public_holidays",
          arguments: { year: 2026 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("returns a normal empty result for {} and converts upstream 4xx, 5xx, timeout, and schema errors cleanly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T10:00:00.000Z"));

    const timeoutError = new Error("Request timed out");
    timeoutError.name = "TimeoutError";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ error: "not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ error: "server failure" }, 502))
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(jsonResponse(["unexpected-array"], 200))
      .mockResolvedValueOnce(
        jsonResponse({ "Impossible Day": { datum: "2026-02-30", hinweis: "" } }, 200),
      );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createHolidaysHarness();
    try {
      const emptyCall = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BE" },
      });
      expect(emptyCall.isError).toBeUndefined();
      expect(
        parseToolPayload(emptyCall as { content: Array<{ type: string; text?: string }> }).data,
      ).toEqual({
        year: 2026,
        state: "BE",
        count: 0,
        isTodayHoliday: false,
        nextHoliday: null,
        holidays: [],
      });

      const err404 = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2027, state: "BE" },
      });
      expect(err404.isError).toBe(true);
      const err404Payload = parseToolPayload(
        err404 as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(err404Payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(err404Payload.error.status).toBe(404);

      const err502 = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2028, state: "BE" },
      });
      expect(err502.isError).toBe(true);
      const err502Payload = parseToolPayload(
        err502 as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(err502Payload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(err502Payload.error.status).toBe(502);

      const errTimeout = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2029, state: "BE" },
      });
      expect(errTimeout.isError).toBe(true);
      const errTimeoutPayload = parseToolPayload(
        errTimeout as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errTimeoutPayload.error.code).toBe("UPSTREAM_TIMEOUT");

      const errArraySchema = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2030, state: "BE" },
      });
      expect(errArraySchema.isError).toBe(true);
      const errArrayPayload = parseToolPayload(
        errArraySchema as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errArrayPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");

      const errBadDateSchema = await harness.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2031, state: "BE" },
      });
      expect(errBadDateSchema.isError).toBe(true);
      const errBadDatePayload = parseToolPayload(
        errBadDateSchema as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(errBadDatePayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
    } finally {
      await harness.close();
    }
  });
});
