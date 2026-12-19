import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  FRANKFURTER_API_BASE_URL,
  FRANKFURTER_MIN_DATE,
  FRANKFURTER_SOURCE,
  MAX_CONVERSION_AMOUNT,
  exchangeRatesTool,
  type ExchangeRatesResponseData,
} from "../../../src/packs/business-civic/frankfurter.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

interface ExchangeRatesEnvelope {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: ExchangeRatesResponseData;
}

interface ErrorEnvelope {
  source?: string;
  retrievedAt: string;
  error: {
    code: string;
    message: string;
    hint: string;
    status?: number;
    retryAfterSeconds?: number;
    issues?: Array<{ path: string; message: string }>;
  };
}

function createFrankfurterHarness() {
  return createToolTestHarness({
    packId: "business",
    tools: [exchangeRatesTool],
    serverName: "test-business-frankfurter",
  });
}

function requireRequestedUrl(requestedUrls: readonly string[], fragment: string): URL {
  const match = requestedUrls.find((url) => url.includes(fragment));
  expect(match, `Expected a requested URL containing "${fragment}"`).toBeDefined();
  return new URL(match as string);
}

function createFixtureFetchMock(overrides?: {
  currencies?: () => Promise<Response>;
  rates?: (url: URL) => Promise<Response>;
}) {
  const currenciesFixture = loadJsonFixture("business-civic/frankfurter-currencies.json");
  const latestEurFixture = loadJsonFixture("business-civic/frankfurter-latest-eur.json");
  const latestUsdSubsetFixture = loadJsonFixture(
    "business-civic/frankfurter-latest-usd-subset.json",
  );
  const historicalFixture = loadJsonFixture(
    "business-civic/frankfurter-historical-2024-06-15.json",
  );
  const requestedUrls: string[] = [];

  const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
    const url = new URL(String(input));
    requestedUrls.push(url.toString());

    if (url.origin !== "https://api.frankfurter.dev") {
      return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
    }
    if (url.pathname === "/v1/currencies") {
      return overrides?.currencies
        ? overrides.currencies()
        : Promise.resolve(jsonResponse(currenciesFixture));
    }
    if (overrides?.rates) {
      return overrides.rates(url);
    }
    if (url.pathname === "/v1/latest" && url.searchParams.get("base") === "EUR") {
      return Promise.resolve(jsonResponse(latestEurFixture));
    }
    if (url.pathname === "/v1/latest" && url.searchParams.get("base") === "USD") {
      return Promise.resolve(jsonResponse(latestUsdSubsetFixture));
    }
    if (url.pathname === "/v1/2024-06-15" || url.pathname === "/v1/2024-06-14") {
      return Promise.resolve(jsonResponse(historicalFixture));
    }
    return Promise.resolve(jsonResponse({ message: "not found" }, 404));
  });

  return { fetchMock, requestedUrls };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("eu_exchange_rates via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers eu_exchange_rates with read-only annotations and flat input schema", async () => {
    const harness = await createFrankfurterHarness();
    try {
      expect(harness.summary.activePacks).toEqual(["business"]);
      expect(harness.summary.registeredTools).toEqual(["eu_exchange_rates"]);

      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("eu_exchange_rates");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);

      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["amount", "base", "date", "symbols"]);
    } finally {
      await harness.close();
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["too-short base code", { base: "US" }],
    ["too-long base code", { base: "EURO" }],
    ["numeric base code", { base: "123" }],
    ["blank base code", { base: "   " }],
    ["empty symbols array", { symbols: [] }],
    ["malformed symbol item", { symbols: ["USD", "12"] }],
    ["overlong symbol item", { symbols: ["EURO"] }],
    ["more than 50 symbols", { symbols: Array.from({ length: 51 }, () => "USD") }],
    ["zero amount", { amount: 0 }],
    ["negative amount", { amount: -5 }],
    ["amount above MAX_CONVERSION_AMOUNT", { amount: MAX_CONVERSION_AMOUNT + 1 }],
    ["huge float amount 1e308", { amount: 1e308 }],
  ])("rejects invalid input (%s) pre-network", async (_label, args) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: args,
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<ErrorEnvelope>(result);
      expect(payload.source).toBe(FRANKFURTER_SOURCE);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.hint.length).toBeGreaterThan(0);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it.each<[string, number]>([
    ["NaN", Number.NaN],
    ["+Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
  ])("rejects non-finite amount (%s) pre-network", async (_label, badAmount) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await exchangeRatesTool.execute({ amount: badAmount }, harness.ctx);
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<ErrorEnvelope>(result);
      expect(payload.source).toBe(FRANKFURTER_SOURCE);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it.each(["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "2026-6-1", "not-a-date"])(
    "rejects invalid calendar date %s pre-network without duplicate min-date issue",
    async (date) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createFrankfurterHarness();
      try {
        const result = await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date },
        });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<ErrorEnvelope>(result);
        expect(payload.source).toBe(FRANKFURTER_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(payload.error.issues).toHaveLength(1);
        expect(payload.error.issues?.[0]?.message).not.toContain(FRANKFURTER_MIN_DATE);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        await harness.close();
      }
    },
  );

  it.each(["1999-01-03", "1998-12-31"])(
    "rejects pre-Euro date %s pre-network with 1999-01-04 boundary message",
    async (date) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createFrankfurterHarness();
      try {
        const result = await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date },
        });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<ErrorEnvelope>(result);
        expect(payload.source).toBe(FRANKFURTER_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        const issuesText = payload.error.issues?.map((i) => i.message).join(" ") ?? "";
        expect(issuesText).toContain(FRANKFURTER_MIN_DATE);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        await harness.close();
      }
    },
  );

  it.each([FRANKFURTER_MIN_DATE, "2024-02-29"])(
    "accepts valid boundary historical date %s",
    async (date) => {
      const { fetchMock, requestedUrls } = createFixtureFetchMock({
        rates: () =>
          Promise.resolve(
            jsonResponse({
              amount: 1,
              base: "EUR",
              date,
              rates: { USD: 1.1789 },
            }),
          ),
      });
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createFrankfurterHarness();
      try {
        const result = await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date, symbols: ["USD"] },
        });
        expect(result.isError).toBeUndefined();
        const historicalUrl = requireRequestedUrl(requestedUrls, `/v1/${date}`);
        expect(historicalUrl.pathname).toBe(`/v1/${date}`);

        const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
        expect(payload.data.requestedDate).toBe(date);
        expect(payload.data.effectiveDate).toBe(date);
        expect(payload.data).not.toHaveProperty("note");
      } finally {
        await harness.close();
      }
    },
  );

  it("queries /v1/latest?base=EUR and /v1/currencies with {} and returns alphabetically sorted enriched rates", async () => {
    const { fetchMock, requestedUrls } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: {},
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(requestedUrls).toContain(`${FRANKFURTER_API_BASE_URL}/latest?base=EUR`);
      expect(requestedUrls).toContain(`${FRANKFURTER_API_BASE_URL}/currencies`);

      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      expect(payload.source).toBe(FRANKFURTER_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data.base).toBe("EUR");
      expect(payload.data.baseName).toBe("Euro");
      expect(payload.data.amount).toBe(1);
      expect(payload.data.requestedDate).toBeNull();
      expect(payload.data.effectiveDate).toBe("2026-12-18");
      expect(payload.data).not.toHaveProperty("note");
      expect(payload.data.count).toBe(29);
      expect(payload.data.rates).toHaveLength(29);

      const codes = payload.data.rates.map((r) => r.code);
      expect(codes).toEqual([...codes].sort());
      expect(payload.data.rates[0]).toEqual({
        code: "AUD",
        name: "Australian Dollar",
        rate: 1.6548,
        convertedAmount: 1.6548,
      });
      expect(payload.data.rates.find((r) => r.code === "USD")).toEqual({
        code: "USD",
        name: "United States Dollar",
        rate: 1.0704,
        convertedAmount: 1.0704,
      });
    } finally {
      await harness.close();
    }
  });

  it("caches latest rates for 3600s and refreshes latest after expiry while keeping currencies cached", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
    const { fetchMock } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const first = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-12-19T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(3_599_000);
      const hit = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(hit.cached).toBe(true);
      expect(hit.retrievedAt).toBe("2026-12-19T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(2_000);
      const refreshed = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(refreshed.cached).toBe(false);
      expect(refreshed.retrievedAt).toBe("2026-12-19T11:00:01.000Z");
      // Only /v1/latest expired; /v1/currencies stays cached for 24h
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      await harness.close();
    }
  });

  it("canonicalizes base/symbols, omits amount upstream, computes clean convertedAmount, and reuses cache across amounts and reordered symbols", async () => {
    const { fetchMock, requestedUrls } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const first = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: {
            base: " usd ",
            symbols: [" gbp ", "eur", "CHF", "GBP"],
            amount: 250,
          },
        }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const ratesRequestUrl = requireRequestedUrl(requestedUrls, "/v1/latest");
      expect(ratesRequestUrl.searchParams.get("base")).toBe("USD");
      expect(ratesRequestUrl.searchParams.get("symbols")).toBe("CHF,EUR,GBP");
      expect(ratesRequestUrl.searchParams.has("amount")).toBe(false);

      expect(first.data).toEqual({
        base: "USD",
        baseName: "United States Dollar",
        amount: 250,
        requestedDate: null,
        effectiveDate: "2026-12-18",
        count: 3,
        rates: [
          { code: "CHF", name: "Swiss Franc", rate: 0.86818, convertedAmount: 217.045 },
          { code: "EUR", name: "Euro", rate: 0.93423, convertedAmount: 233.5575 },
          { code: "GBP", name: "British Pound", rate: 0.78146, convertedAmount: 195.365 },
        ],
      });

      // Repeat call with different amount and differently ordered/duplicate symbols hits cache
      const second = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: {
            base: "USD",
            symbols: ["EUR", "chf", "gbp", "chf"],
            amount: 100,
          },
        }),
      );
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(second.data.amount).toBe(100);
      expect(second.data.rates).toEqual([
        { code: "CHF", name: "Swiss Franc", rate: 0.86818, convertedAmount: 86.818 },
        { code: "EUR", name: "Euro", rate: 0.93423, convertedAmount: 93.423 },
        { code: "GBP", name: "British Pound", rate: 0.78146, convertedAmount: 78.146 },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("supports MAX_CONVERSION_AMOUNT without overflowing convertedAmount", async () => {
    const { fetchMock } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "EUR", amount: MAX_CONVERSION_AMOUNT },
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      for (const entry of payload.data.rates) {
        expect(typeof entry.convertedAmount).toBe("number");
        expect(Number.isFinite(entry.convertedAmount)).toBe(true);
      }
    } finally {
      await harness.close();
    }
  });

  it("eliminates IEEE-754 float noise in convertedAmount and normalizes upstream amount !== 1", async () => {
    const { fetchMock } = createFixtureFetchMock({
      rates: () =>
        Promise.resolve(
          jsonResponse({
            amount: 2,
            base: "EUR",
            date: "2026-12-18",
            rates: {
              USD: 2.1408, // unit rate 1.0704; raw 1.0704 * 100 === 107.03999999999999
              JPY: 345.74, // unit rate 172.87
            },
          }),
        ),
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const payload = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { base: "EUR", symbols: ["JPY", "USD"], amount: 100 },
        }),
      );
      expect(payload.data.rates).toEqual([
        { code: "JPY", name: "Japanese Yen", rate: 172.87, convertedAmount: 17287 },
        { code: "USD", name: "United States Dollar", rate: 1.0704, convertedAmount: 107.04 },
      ]);
    } finally {
      await harness.close();
    }
  });

  it.each<[string, Record<string, unknown>, number]>([
    [
      "unit rate overflows to Infinity",
      { amount: 0.1, base: "EUR", date: "2026-12-18", rates: { USD: 1e308 } },
      1,
    ],
    [
      "unit rate underflows to 0",
      { amount: 1e10, base: "EUR", date: "2026-12-18", rates: { USD: 1e-320 } },
      1,
    ],
    [
      "convertedAmount overflows to Infinity",
      { amount: 1, base: "EUR", date: "2026-12-18", rates: { USD: 1e308 } },
      100,
    ],
  ])(
    "returns structured isError instead of null when %s",
    async (_label, upstreamPayload, amount) => {
      const { fetchMock } = createFixtureFetchMock({
        rates: () => Promise.resolve(jsonResponse(upstreamPayload)),
      });
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createFrankfurterHarness();
      try {
        const result = await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { base: "EUR", symbols: ["USD"], amount },
        });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<ErrorEnvelope>(result);
        expect(payload.source).toBe(FRANKFURTER_SOURCE);
        expect(payload.error.code).toBe("TOOL_EXECUTION_ERROR");
      } finally {
        await harness.close();
      }
    },
  );

  it("handles mixed self-conversion (symbols includes base plus others) without upstream 404", async () => {
    const { fetchMock, requestedUrls } = createFixtureFetchMock({
      rates: (url) => {
        if (url.searchParams.get("symbols")?.split(",").includes("EUR")) {
          return Promise.resolve(jsonResponse({ message: "not found" }, 404));
        }
        return Promise.resolve(
          jsonResponse({
            amount: 1,
            base: "EUR",
            date: "2026-12-18",
            rates: { USD: 1.0704 },
          }),
        );
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "EUR", symbols: ["USD", "eur"], amount: 250 },
      });
      expect(result.isError).toBeUndefined();

      const ratesUrl = requireRequestedUrl(requestedUrls, "/v1/latest");
      expect(ratesUrl.searchParams.get("base")).toBe("EUR");
      expect(ratesUrl.searchParams.get("symbols")).toBe("USD");

      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      expect(payload.data).toEqual({
        base: "EUR",
        baseName: "Euro",
        amount: 250,
        requestedDate: null,
        effectiveDate: "2026-12-18",
        count: 2,
        rates: [
          { code: "EUR", name: "Euro", rate: 1, convertedAmount: 250 },
          { code: "USD", name: "United States Dollar", rate: 1.0704, convertedAmount: 267.6 },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("handles base-only self-conversion by omitting symbols upstream and projecting only the identity rate", async () => {
    const { fetchMock, requestedUrls } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "EUR", symbols: ["eur"], amount: 49.95 },
      });
      expect(result.isError).toBeUndefined();

      const ratesUrl = requireRequestedUrl(requestedUrls, "/v1/latest");
      expect(ratesUrl.searchParams.get("base")).toBe("EUR");
      expect(ratesUrl.searchParams.has("symbols")).toBe(false);

      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      expect(payload.data).toEqual({
        base: "EUR",
        baseName: "Euro",
        amount: 49.95,
        requestedDate: null,
        effectiveDate: "2026-12-18",
        count: 1,
        rates: [{ code: "EUR", name: "Euro", rate: 1, convertedAmount: 49.95 }],
      });
    } finally {
      await harness.close();
    }
  });

  it("handles historical base-only self-conversion with weekend rollback note", async () => {
    const { fetchMock, requestedUrls } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "EUR", symbols: ["EUR"], date: "2024-06-15", amount: 75 },
      });
      expect(result.isError).toBeUndefined();

      const historicalUrl = requireRequestedUrl(requestedUrls, "/v1/2024-06-15");
      expect(historicalUrl.searchParams.get("base")).toBe("EUR");
      expect(historicalUrl.searchParams.has("symbols")).toBe(false);

      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      expect(payload.data.requestedDate).toBe("2024-06-15");
      expect(payload.data.effectiveDate).toBe("2024-06-14");
      expect(payload.data.note).toContain("2024-06-14");
      expect(payload.data.count).toBe(1);
      expect(payload.data.rates).toEqual([
        { code: "EUR", name: "Euro", rate: 1, convertedAmount: 75 },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("skips requested symbols omitted by upstream in partial historical responses", async () => {
    const { fetchMock } = createFixtureFetchMock({
      rates: () =>
        Promise.resolve(
          jsonResponse({
            amount: 1,
            base: "EUR",
            date: "1999-01-04",
            rates: { USD: 1.1789 },
          }),
        ),
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "EUR", symbols: ["ILS", "USD"], date: "1999-01-04", amount: 10 },
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      expect(payload.data.count).toBe(1);
      expect(payload.data.rates).toEqual([
        { code: "USD", name: "United States Dollar", rate: 1.1789, convertedAmount: 11.789 },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("queries /v1/{date} for historical dates, attaches a rollback note on weekend/holiday dates, and omits note when dates match", async () => {
    const { fetchMock, requestedUrls } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      // Saturday 2024-06-15 rolls back to Friday 2024-06-14
      const rolledBack = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date: "2024-06-15", symbols: ["USD", "CHF", "GBP"], amount: 10 },
        }),
      );
      const historicalUrl = requireRequestedUrl(requestedUrls, "/v1/2024-06-15");
      expect(historicalUrl.pathname).toBe("/v1/2024-06-15");
      expect(historicalUrl.searchParams.get("base")).toBe("EUR");
      expect(historicalUrl.searchParams.get("symbols")).toBe("CHF,GBP,USD");

      expect(rolledBack.data.requestedDate).toBe("2024-06-15");
      expect(rolledBack.data.effectiveDate).toBe("2024-06-14");
      expect(rolledBack.data.note).toBeDefined();
      expect(rolledBack.data.note).toContain("2024-06-14");
      expect(rolledBack.data.note).toContain("2024-06-15");

      // Exact ECB business day 2024-06-14 omits note
      const exactDay = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date: "2024-06-14", symbols: ["CHF", "GBP", "USD"] },
        }),
      );
      expect(exactDay.data.requestedDate).toBe("2024-06-14");
      expect(exactDay.data.effectiveDate).toBe("2024-06-14");
      expect(exactDay.data).not.toHaveProperty("note");
    } finally {
      await harness.close();
    }
  });

  it("caches historical date queries for 86400s (24 hours) and re-fetches after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
    const { fetchMock } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const first = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date: "2024-06-15", symbols: ["CHF", "GBP", "USD"] },
        }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(86_399_000);
      const hit = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date: "2024-06-15", symbols: ["USD", "CHF", "GBP"] },
        }),
      );
      expect(hit.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(2_000);
      const refreshed = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { date: "2024-06-15", symbols: ["CHF", "GBP", "USD"] },
        }),
      );
      expect(refreshed.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      await harness.close();
    }
  });

  it("degrades gracefully without currency names and reports cached: false when /v1/currencies fails transiently", async () => {
    const currenciesFixture = loadJsonFixture("business-civic/frankfurter-currencies.json");
    let currenciesCalls = 0;
    const { fetchMock } = createFixtureFetchMock({
      currencies: () => {
        currenciesCalls += 1;
        if (currenciesCalls <= 2) {
          return Promise.resolve(new Response("Service Unavailable", { status: 503 }));
        }
        return Promise.resolve(jsonResponse(currenciesFixture));
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const first = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(first.cached).toBe(false);
      expect(first.data).not.toHaveProperty("baseName");
      expect(first.data.count).toBe(29);
      for (const entry of first.data.rates) {
        expect(entry).not.toHaveProperty("name");
      }

      // Even though /v1/latest hits cache, failed /v1/currencies keeps overall cached: false
      const second = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(second.cached).toBe(false);
      expect(second.data).not.toHaveProperty("baseName");

      // Once /v1/currencies recovers, names populate and next call hits both caches
      const recovered = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(recovered.cached).toBe(false);
      expect(recovered.data.baseName).toBe("Euro");
      expect(recovered.data.rates.find((r) => r.code === "USD")?.name).toBe("United States Dollar");

      const bothCached = parseToolPayload<ExchangeRatesEnvelope>(
        await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
      );
      expect(bothCached.cached).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["empty object", {}],
    ["200-status error object", { message: "temporarily unavailable" }],
    ["blank currency name", { EUR: "   " }],
  ])(
    "rejects degenerate /v1/currencies payload (%s) without poisoning cache or producing false 404 hints",
    async (_label, badCurrenciesPayload) => {
      let currenciesCalls = 0;
      let shouldReturn404 = false;
      const { fetchMock } = createFixtureFetchMock({
        currencies: () => {
          currenciesCalls += 1;
          return Promise.resolve(jsonResponse(badCurrenciesPayload));
        },
        rates: () =>
          shouldReturn404
            ? Promise.resolve(jsonResponse({ message: "not found" }, 404))
            : Promise.resolve(
                jsonResponse(loadJsonFixture("business-civic/frankfurter-latest-eur.json")),
              ),
      });
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createFrankfurterHarness();
      try {
        const okResult = parseToolPayload<ExchangeRatesEnvelope>(
          await harness.client.callTool({ name: "eu_exchange_rates", arguments: {} }),
        );
        expect(okResult.cached).toBe(false);
        expect(okResult.data).not.toHaveProperty("baseName");
        expect(currenciesCalls).toBe(1);

        // Degenerate /v1/currencies payload must not be cached; subsequent 404 must not emit false unsupported-currency hint
        shouldReturn404 = true;
        const notFoundResult = await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: { base: "EUR", symbols: ["USD"] },
        });
        expect(currenciesCalls).toBe(2);
        expect(notFoundResult.isError).toBe(true);
        const errorPayload = parseToolPayload<ErrorEnvelope>(notFoundResult);
        expect(errorPayload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
        expect(errorPayload.error.status).toBe(404);
        expect(errorPayload.error.hint).not.toContain("Unsupported currency code(s)");
      } finally {
        await harness.close();
      }
    },
  );

  it("returns actionable, deterministically sorted ECB-currency hints on HTTP 404 when base or symbols are absent from /v1/currencies", async () => {
    const { fetchMock } = createFixtureFetchMock({
      rates: () => Promise.resolve(jsonResponse({ message: "not found" }, 404)),
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const badBase = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "XYZ" },
      });
      expect(badBase.isError).toBe(true);
      const badBasePayload = parseToolPayload<ErrorEnvelope>(badBase);
      expect(badBasePayload.source).toBe(FRANKFURTER_SOURCE);
      expect(badBasePayload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(badBasePayload.error.status).toBe(404);
      expect(badBasePayload.error.hint).toContain("Unsupported currency code(s): XYZ.");
      expect(badBasePayload.error.hint).toContain("ECB");

      const badBoth = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "ZZZ", symbols: ["USD", "AAA"] },
      });
      expect(badBoth.isError).toBe(true);
      const badBothPayload = parseToolPayload<ErrorEnvelope>(badBoth);
      expect(badBothPayload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(badBothPayload.error.status).toBe(404);
      expect(badBothPayload.error.hint).toContain("Unsupported currency code(s): AAA, ZZZ.");
      expect(badBothPayload.error.hint).toContain("ECB");
    } finally {
      await harness.close();
    }
  });

  it("returns a helpful historical availability hint on HTTP 404 when all currency codes exist in /v1/currencies", async () => {
    const { fetchMock } = createFixtureFetchMock({
      rates: () => Promise.resolve(jsonResponse({ message: "not found" }, 404)),
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "EUR", symbols: ["ILS"], date: "1999-01-04" },
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<ErrorEnvelope>(result);
      expect(payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(payload.error.status).toBe(404);
      expect(payload.error.hint).toContain("1999-01-04");
    } finally {
      await harness.close();
    }
  });

  it("falls back to standard UPSTREAM_CLIENT_ERROR on /v1/latest HTTP 404 when /v1/currencies also fails", async () => {
    const { fetchMock } = createFixtureFetchMock({
      rates: () => Promise.resolve(jsonResponse({ message: "not found" }, 404)),
      currencies: () => Promise.resolve(new Response("Service Unavailable", { status: 503 })),
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const result = await harness.client.callTool({
        name: "eu_exchange_rates",
        arguments: { base: "XYZ" },
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<ErrorEnvelope>(result);
      expect(payload.source).toBe(FRANKFURTER_SOURCE);
      expect(payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(payload.error.status).toBe(404);
      expect(payload.error.hint).not.toContain("Unsupported currency code(s)");
    } finally {
      await harness.close();
    }
  });

  it.each<[string, Record<string, unknown>, () => Promise<Response>, string, number | undefined]>([
    [
      "HTTP 429 rate limit with Retry-After",
      {},
      () =>
        Promise.resolve(
          new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "30" } }),
        ),
      "UPSTREAM_RATE_LIMITED",
      30,
    ],
    [
      "HTTP 502 server failure",
      {},
      () => Promise.resolve(new Response("Bad Gateway", { status: 502 })),
      "UPSTREAM_SERVER_ERROR",
      undefined,
    ],
    [
      "upstream timeout",
      {},
      () => {
        const err = new Error("Aborted due to timeout");
        err.name = "TimeoutError";
        return Promise.reject(err);
      },
      "UPSTREAM_TIMEOUT",
      undefined,
    ],
    [
      "malformed non-JSON HTML payload",
      {},
      () =>
        Promise.resolve(
          new Response("<html>not json</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
      "UPSTREAM_SERVER_ERROR",
      undefined,
    ],
    [
      "empty upstream rates map",
      {},
      () =>
        Promise.resolve(jsonResponse({ amount: 1, base: "EUR", date: "2026-12-18", rates: {} })),
      "UPSTREAM_SCHEMA_ERROR",
      undefined,
    ],
    [
      "negative upstream exchange rate",
      {},
      () =>
        Promise.resolve(
          jsonResponse({ amount: 1, base: "EUR", date: "2026-12-18", rates: { USD: -1 } }),
        ),
      "UPSTREAM_SCHEMA_ERROR",
      undefined,
    ],
    [
      "upstream base currency mismatch",
      { base: "USD" },
      () =>
        Promise.resolve(
          jsonResponse({ amount: 1, base: "EUR", date: "2026-12-18", rates: { GBP: 0.84 } }),
        ),
      "UPSTREAM_SCHEMA_ERROR",
      undefined,
    ],
  ])(
    "maps %s to structured %s error",
    async (_label, args, ratesResponder, expectedCode, expectedRetryAfter) => {
      const { fetchMock } = createFixtureFetchMock({ rates: ratesResponder });
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createFrankfurterHarness();
      try {
        const result = await harness.client.callTool({
          name: "eu_exchange_rates",
          arguments: args,
        });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<ErrorEnvelope>(result);
        expect(payload.source).toBe(FRANKFURTER_SOURCE);
        expect(payload.error.code).toBe(expectedCode);
        if (expectedRetryAfter !== undefined) {
          expect(payload.error.retryAfterSeconds).toBe(expectedRetryAfter);
        }
      } finally {
        await harness.close();
      }
    },
  );

  it("respects maxResponseChars by truncating rates and keeping count synchronized", async () => {
    const { fetchMock } = createFixtureFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createFrankfurterHarness();
    try {
      const tightCtx = {
        ...harness.ctx,
        config: { ...harness.ctx.config, maxResponseChars: 900 },
      };
      const result = await exchangeRatesTool.execute({}, tightCtx);
      expect(result.isError).toBeUndefined();
      const rawText = result.content[0]?.type === "text" ? result.content[0].text : "";
      expect(rawText.length).toBeLessThanOrEqual(900);

      const payload = parseToolPayload<ExchangeRatesEnvelope>(result);
      expect(payload.truncated).toBe(true);
      expect(payload.data.rates.length).toBeLessThan(29);
      expect(payload.data.count).toBe(payload.data.rates.length);
    } finally {
      await harness.close();
    }
  });
});
