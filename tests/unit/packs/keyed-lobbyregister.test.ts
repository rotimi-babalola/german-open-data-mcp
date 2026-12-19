import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "../../../src/core/cache.js";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../../src/core/config.js";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  LOBBYREGISTER_API_URL,
  LOBBYREGISTER_DOCS_URL,
  LOBBYREGISTER_SOURCE,
  lobbyregisterTool,
} from "../../../src/packs/keyed-optional/lobbyregister.js";
import {
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
  type CreateToolHarnessOptions,
} from "../../helpers/mcp-tool-harness.js";

const SEARCH_FIXTURE = loadJsonFixture("keyed-optional/lobbyregister-search.json");
const EMPTY_FIXTURE = loadJsonFixture("keyed-optional/lobbyregister-empty.json");

const TEST_API_KEY = "lobby-test-key-alpha-123";
const SECOND_API_KEY = "lobby-test-key-beta-456";
const SPECIAL_CHAR_API_KEY = "lobby+secret/key=42";

type LobbyHarnessOptions = Omit<CreateToolHarnessOptions, "packId" | "tools" | "packs">;
type LobbyHarness = Awaited<ReturnType<typeof createLobbyHarness>>;

function createLobbyHarness(options: LobbyHarnessOptions = {}) {
  return createToolTestHarness({
    packId: "keyed",
    tools: [lobbyregisterTool],
    serverName: "test-lobbyregister",
    ...options,
  });
}

async function withLobbyHarness(
  options: LobbyHarnessOptions,
  fn: (harness: LobbyHarness) => Promise<void>,
): Promise<void> {
  const harness = await createLobbyHarness(options);
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

function withKeyedLobbyHarness(
  fn: (harness: LobbyHarness) => Promise<void>,
  apiKey: string = TEST_API_KEY,
  extra: LobbyHarnessOptions = {},
): Promise<void> {
  return withLobbyHarness({ headers: { [KEY_HEADERS.lobbyregister]: apiKey }, ...extra }, fn);
}

function callLobbyregister(harness: LobbyHarness, args: Record<string, unknown> = {}) {
  return harness.client.callTool({ name: "de_lobbyregister", arguments: args });
}

function createMockEdgeCache() {
  const store = new Map<string, Response>();
  const match = vi.fn(async (request: Request) => store.get(request.url)?.clone());
  const put = vi.fn(async (request: Request, response: Response) => {
    store.set(request.url, response.clone());
  });
  return { cache: { match, put } satisfies EdgeCache, match, put };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("de_lobbyregister via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("stays hidden without a key and lists setup metadata under availableWithKey", async () => {
    await withLobbyHarness({}, async (harness) => {
      expect(harness.summary.registeredTools).toEqual([]);
      expect(harness.summary.activePacks).toEqual([]);
      expect(harness.summary.skippedPacks).toEqual(["keyed"]);
      expect(harness.summary.availableWithKey).toEqual([
        {
          tool: "de_lobbyregister",
          envVar: KEY_ENV_VARS.lobbyregister,
          headerName: KEY_HEADERS.lobbyregister,
          docsUrl: LOBBYREGISTER_DOCS_URL,
        },
      ]);
    });
  });

  it.each([
    ["X-Lobbyregister-Api-Key header", { headers: { [KEY_HEADERS.lobbyregister]: TEST_API_KEY } }],
    ["LOBBYREGISTER_API_KEY env", { baseEnv: { [KEY_ENV_VARS.lobbyregister]: TEST_API_KEY } }],
  ])(
    "registers de_lobbyregister via %s with read-only annotations and flat input schema",
    async (_label, authOptions) => {
      await withLobbyHarness(authOptions, async (harness) => {
        const { tools } = await harness.client.listTools();
        expect(tools).toHaveLength(1);
        expect(tools[0]?.name).toBe("de_lobbyregister");
        expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
        expect(Object.keys(tools[0]?.inputSchema.properties ?? {}).sort()).toEqual([
          "limit",
          "query",
        ]);
      });
    },
  );

  it("queries Lobbyregister v2 with Authorization: ApiKey header, normalizes ORGANIZATION, NATURAL, and refused-disclosure entries, and strips bulky subtrees", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(SEARCH_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedLobbyHarness(async (harness) => {
      const result = await callLobbyregister(harness, { query: "  Energie  " });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [rawUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const calledUrl = new URL(rawUrl);
      expect(calledUrl.origin + calledUrl.pathname).toBe(LOBBYREGISTER_API_URL);
      expect(Object.fromEntries(calledUrl.searchParams.entries())).toEqual({
        q: "Energie",
      });
      expect(calledUrl.searchParams.has("limit")).toBe(false);
      expect(calledUrl.searchParams.has("apikey")).toBe(false);
      expect(calledUrl.toString()).not.toContain(TEST_API_KEY);
      expect(new Headers(init?.headers).get("authorization")).toBe(`ApiKey ${TEST_API_KEY}`);

      const rawText = getToolText(result);
      expect(rawText).not.toContain("registerEntryVersions");
      expect(rawText).not.toContain("legalRepresentatives");
      expect(rawText).not.toContain("legislativeProjects");
      expect(rawText).not.toContain("clientOrganizations");
      expect(rawText).not.toContain("EUREF-Campus");
      expect(rawText).not.toContain("Muster Auftragsgeber");

      const payload = parseToolPayload(result);
      expect(payload.source).toBe(LOBBYREGISTER_SOURCE);
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        query: "Energie",
        totalFound: 77,
        count: 3,
        entries: [
          {
            registerNumber: "R004184",
            name: "Bundesverband Erneuerbare Energien e.V.",
            identityType: "ORGANIZATION",
            legalForm: "Eingetragener Verein (e. V.)",
            fieldsOfInterest: [
              "Erneuerbare Energien",
              "Klimaschutz",
              "Sonstige Interessenbereiche: Energiespeicher und Stromnetze",
            ],
            employeeCountRange: {
              min: 11,
              max: 20,
              fte: 12.5,
              fiscalYear: "2025",
            },
            financialExpenditureRange: {
              currency: "EUR",
              minEur: 160001,
              maxEur: 170000,
              fiscalYear: "2025",
              refusedDisclosure: false,
            },
            profileUrl: "https://www.lobbyregister.bundestag.de/suche/R004184",
          },
          {
            registerNumber: "R007776",
            name: "Dr. iur. Herbert Woopen, LL.M.",
            identityType: "NATURAL",
            fieldsOfInterest: ["EU-Gesetzgebung", "Rechtspolitik"],
            employeeCountRange: {
              fte: 0.5,
              fiscalYear: "2024-07-01/2025-06-30",
            },
            financialExpenditureRange: {
              currency: "EUR",
              minEur: 1,
              maxEur: 10000,
              fiscalYear: "2024-07-01/2025-06-30",
              refusedDisclosure: false,
            },
            profileUrl: "https://www.lobbyregister.bundestag.de/suche/R007776",
          },
          {
            registerNumber: "R005310",
            name: "Energieberatung Nord GmbH",
            identityType: "ORGANIZATION",
            legalForm: "Gesellschaft mit beschränkter Haftung (GmbH)",
            fieldsOfInterest: ["Allgemeine Energiepolitik"],
            financialExpenditureRange: {
              currency: "EUR",
              fiscalYear: "2024",
              refusedDisclosure: true,
            },
            profileUrl: "https://www.lobbyregister.bundestag.de/suche/R005310",
          },
        ],
      });
    });
  });

  it("handles empty search results cleanly without error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(EMPTY_FIXTURE)));

    await withKeyedLobbyHarness(async (harness) => {
      const result = await callLobbyregister(harness, { query: "UnbekannteOrganisation999" });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload(result);
      expect(payload.source).toBe(LOBBYREGISTER_SOURCE);
      expect(payload.data).toEqual({
        query: "UnbekannteOrganisation999",
        totalFound: 0,
        count: 0,
        entries: [],
      });
    });
  });

  it.each([
    ["missing query", {}],
    ["empty query", { query: "" }],
    ["whitespace-only query", { query: "   " }],
    ["query exceeding 200 chars", { query: "a".repeat(201) }],
    ["limit below 1", { query: "Energie", limit: 0 }],
    ["limit above 25", { query: "Energie", limit: 26 }],
    ["non-integer limit", { query: "Energie", limit: 2.5 }],
  ])(
    "rejects invalid input (%s) pre-network with INVALID_INPUT and zero fetch calls",
    async (_label, args) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await withKeyedLobbyHarness(async (harness) => {
        expect((await callLobbyregister(harness, args)).isError).toBe(true);
        const directResult = await lobbyregisterTool.execute(args, harness.ctx);
        expect(directResult.isError).toBe(true);
        const payload = parseToolPayload<{ source: string; error: { code: string } }>(directResult);
        expect(payload.source).toBe(LOBBYREGISTER_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(fetchMock).not.toHaveBeenCalled();
      });
    },
  );

  it.each([
    ["NaN limit", { query: "Energie", limit: Number.NaN }],
    ["Infinity limit", { query: "Energie", limit: Number.POSITIVE_INFINITY }],
  ])("rejects non-finite numeric input (%s) pre-network", async (_label, args) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedLobbyHarness(async (harness) => {
      const directResult = await lobbyregisterTool.execute(args, harness.ctx);
      expect(directResult.isError).toBe(true);
      const payload = parseToolPayload<{ error: { code: string } }>(directResult);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("caches responses for 3600s across varying limit values, re-fetches after 3600s, and bypasses edgeCache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(SEARCH_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);
    const edge = createMockEdgeCache();

    await withKeyedLobbyHarness(
      async (harness) => {
        const first = parseToolPayload<{
          cached: boolean;
          data: { count: number; totalFound: number; entries: unknown[] };
        }>(await callLobbyregister(harness, { query: "Energie", limit: 2 }));
        expect(first.cached).toBe(false);
        expect(first.data.count).toBe(2);
        expect(first.data.totalFound).toBe(77);
        expect(first.data.entries).toHaveLength(2);

        vi.advanceTimersByTime(3_599_000);
        const second = parseToolPayload<{
          cached: boolean;
          data: { count: number; entries: unknown[] };
        }>(await callLobbyregister(harness, { query: "Energie", limit: 1 }));
        expect(second.cached).toBe(true);
        expect(second.data.count).toBe(1);
        expect(second.data.entries).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(2_000);
        const third = parseToolPayload<{
          cached: boolean;
          data: { count: number; entries: unknown[] };
        }>(await callLobbyregister(harness, { query: "Energie", limit: 3 }));
        expect(third.cached).toBe(false);
        expect(third.data.count).toBe(3);
        expect(fetchMock).toHaveBeenCalledTimes(2);

        expect(edge.match).not.toHaveBeenCalled();
        expect(edge.put).not.toHaveBeenCalled();
      },
      TEST_API_KEY,
      { edgeCache: edge.cache },
    );
  });

  it("isolates cached Lobbyregister responses per caller SHA-256 API key fingerprint", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(SEARCH_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);
    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();

    const harnessA = await createLobbyHarness({
      headers: { [KEY_HEADERS.lobbyregister]: TEST_API_KEY },
      cache: sharedCache,
    });
    const harnessB = await createLobbyHarness({
      headers: { [KEY_HEADERS.lobbyregister]: SECOND_API_KEY },
      cache: sharedCache,
    });
    try {
      const a1 = parseToolPayload<{ cached: boolean }>(
        await callLobbyregister(harnessA, { query: "Verkehr" }),
      );
      const b1 = parseToolPayload<{ cached: boolean }>(
        await callLobbyregister(harnessB, { query: "Verkehr" }),
      );
      const a2 = parseToolPayload<{ cached: boolean }>(
        await callLobbyregister(harnessA, { query: "Verkehr" }),
      );
      expect([a1.cached, b1.cached, a2.cached]).toEqual([false, false, true]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await Promise.all([harnessA.close(), harnessB.close()]);
    }
  });

  it("hits the defensive key guard when execute is invoked directly without a configured key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withLobbyHarness({}, async (harness) => {
      const result = await lobbyregisterTool.execute({ query: "Energie" }, harness.ctx);
      expect(result.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();

      const text = getToolText(result);
      expect(text).toContain(KEY_HEADERS.lobbyregister);
      expect(text).toContain(KEY_ENV_VARS.lobbyregister);
      const payload = parseToolPayload<{
        source: string;
        error: { code: string; status: number };
      }>(result);
      expect(payload.source).toBe(LOBBYREGISTER_SOURCE);
      expect(payload.error).toMatchObject({ code: "UPSTREAM_AUTH_ERROR", status: 401 });
    });
  });

  it.each([
    {
      label: "HTTP 401",
      mockFetch: () =>
        Promise.resolve(
          jsonResponse({ errorCode: "UNAUTHORIZED", errorDescription: "No API key provided" }, 401),
        ),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 401,
    },
    {
      label: "HTTP 403",
      mockFetch: () => Promise.resolve(jsonResponse({ errorCode: "FORBIDDEN" }, 403)),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 403,
    },
    {
      label: "HTTP 429 with Retry-After",
      mockFetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ message: "Too Many Requests" }), {
            status: 429,
            headers: { "Content-Type": "application/json", "Retry-After": "30" },
          }),
        ),
      expectedCode: "UPSTREAM_RATE_LIMITED",
      expectedStatus: 429,
      expectedRetryAfter: 30,
    },
    {
      label: "HTTP 503",
      mockFetch: () => Promise.resolve(jsonResponse({ message: "Service Unavailable" }, 503)),
      expectedCode: "UPSTREAM_SERVER_ERROR",
      expectedStatus: 503,
    },
    {
      label: "TimeoutError echoing Authorization header, raw key, and URL-encoded key",
      mockFetch: () =>
        Promise.reject(
          new DOMException(
            `Timed out with Authorization: ApiKey ${SPECIAL_CHAR_API_KEY} and encoded=${encodeURIComponent(SPECIAL_CHAR_API_KEY)}`,
            "TimeoutError",
          ),
        ),
      expectedCode: "UPSTREAM_TIMEOUT",
    },
    {
      label: "network failure echoing Authorization header and raw key",
      mockFetch: () =>
        Promise.reject(new TypeError(`ECONNRESET Authorization: ApiKey ${SPECIAL_CHAR_API_KEY}`)),
      expectedCode: "TOOL_EXECUTION_ERROR",
    },
    {
      label: "invalid non-JSON upstream body",
      mockFetch: () =>
        Promise.resolve(
          new Response("<html>Bad Gateway</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
      expectedCode: "UPSTREAM_SERVER_ERROR",
      expectedStatus: 502,
    },
    {
      label: "malformed Lobbyregister envelope echoing raw key",
      mockFetch: () =>
        Promise.resolve(
          jsonResponse({ totalResultCount: "invalid", results: `bad:${SPECIAL_CHAR_API_KEY}` }),
        ),
      expectedCode: "UPSTREAM_SCHEMA_ERROR",
    },
  ])(
    "redacts API key and Authorization header in responses and stderr logs on $label",
    async ({ mockFetch, expectedCode, expectedStatus, expectedRetryAfter }) => {
      const encodedKey = encodeURIComponent(SPECIAL_CHAR_API_KEY);
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubGlobal("fetch", vi.fn().mockImplementation(mockFetch));

      await withKeyedLobbyHarness(async (harness) => {
        const res = await callLobbyregister(harness, { query: "Haushalt" });
        expect(res.isError).toBe(true);

        const text = getToolText(res);
        expect(text).not.toContain(SPECIAL_CHAR_API_KEY);
        expect(text).not.toContain(encodedKey);
        expect(text).not.toContain(`ApiKey ${SPECIAL_CHAR_API_KEY}`);

        const payload = parseToolPayload<{
          error: { code: string; status?: number; retryAfterSeconds?: number };
        }>(res);
        expect(payload.error.code).toBe(expectedCode);
        if (expectedStatus !== undefined) {
          expect(payload.error.status).toBe(expectedStatus);
        }
        if (expectedRetryAfter !== undefined) {
          expect(payload.error.retryAfterSeconds).toBe(expectedRetryAfter);
        }

        const caseStderr = stderrSpy.mock.calls.map((args) => args.join(" ")).join("\n");
        expect(caseStderr.length).toBeGreaterThan(0);
        expect(caseStderr).not.toContain(SPECIAL_CHAR_API_KEY);
        expect(caseStderr).not.toContain(encodedKey);
        expect(caseStderr).not.toContain(`ApiKey ${SPECIAL_CHAR_API_KEY}`);
      }, SPECIAL_CHAR_API_KEY);
    },
  );

  it("truncates oversized responses within maxResponseChars and reconciles count", async () => {
    const hugeResults = Array.from({ length: 25 }, (_, index) => ({
      registerNumber: `R${String(100000 + index)}`,
      lobbyistIdentity: {
        identity: "ORGANIZATION",
        name: `Sehr langer Bundesverband für Energie, Klima und Wirtschaft Nummer ${index + 1} `.repeat(
          3,
        ),
        legalForm: {
          de: "Eingetragener Verein (e. V.)",
        },
      },
      activitiesAndInterests: {
        fieldsOfInterest: Array.from({ length: 10 }, (_, fieldIdx) => ({
          de: `Sehr ausführlicher Interessenbereich Nummer ${fieldIdx + 1} für Energiepolitik und Regulierung`,
        })),
      },
      employeesInvolvedInLobbying: {
        relatedFiscalYearStart: "2025-01-01",
        relatedFiscalYearEnd: "2025-12-31",
        employeesCount: { from: 11, to: 20 },
        employeeFTE: 15,
      },
      financialExpenses: {
        relatedFiscalYearStart: "2025-01-01",
        relatedFiscalYearEnd: "2025-12-31",
        financialExpensesEuro: { from: 100001, to: 110000 },
      },
    }));
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ totalResultCount: 25, resultCount: 25, results: hugeResults }),
        ),
    );

    await withKeyedLobbyHarness(async (harness) => {
      const result = await callLobbyregister(harness, { query: "Verband", limit: 25 });
      expect(result.isError).toBeUndefined();
      expect(getToolText(result).length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const payload = parseToolPayload<{
        truncated?: boolean;
        data: { query: string; totalFound: number; count: number; entries: unknown[] };
      }>(result);
      expect(payload.truncated).toBe(true);
      expect(payload.data.query).toBe("Verband");
      expect(payload.data.totalFound).toBe(25);
      expect(payload.data.count).toBe(payload.data.entries.length);
      expect(payload.data.entries.length).toBeLessThan(25);
    });
  });
});
