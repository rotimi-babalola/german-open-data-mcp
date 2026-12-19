import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "../../../src/core/cache.js";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../../src/core/config.js";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  BUNDESTAG_DIP_DOCS_URL,
  BUNDESTAG_DIP_SOURCE,
  bundestagBillsTool,
} from "../../../src/packs/keyed-optional/bundestag-dip.js";
import {
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
  type CreateToolHarnessOptions,
} from "../../helpers/mcp-tool-harness.js";

const VORGANG_FIXTURE = loadJsonFixture("keyed-optional/dip-vorgang.json");
const DRUCKSACHE_FIXTURE = loadJsonFixture("keyed-optional/dip-drucksache.json");
const EMPTY_FIXTURE = loadJsonFixture("keyed-optional/dip-empty.json");

const TEST_API_KEY = "dip-test-key-alpha-123";
const SECOND_API_KEY = "dip-test-key-beta-456";
const SPECIAL_CHAR_API_KEY = "dip+secret/key=42";

type DipHarnessOptions = Omit<CreateToolHarnessOptions, "packId" | "tools" | "packs">;
type DipHarness = Awaited<ReturnType<typeof createDipHarness>>;

function createDipHarness(options: DipHarnessOptions = {}) {
  return createToolTestHarness({
    packId: "keyed",
    tools: [bundestagBillsTool],
    serverName: "test-bundestag-dip",
    ...options,
  });
}

async function withDipHarness(
  options: DipHarnessOptions,
  fn: (harness: DipHarness) => Promise<void>,
): Promise<void> {
  const harness = await createDipHarness(options);
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

function withKeyedDipHarness(
  fn: (harness: DipHarness) => Promise<void>,
  apiKey: string = TEST_API_KEY,
  extra: DipHarnessOptions = {},
): Promise<void> {
  return withDipHarness({ headers: { [KEY_HEADERS.bundestagDip]: apiKey }, ...extra }, fn);
}

function callDip(harness: DipHarness, args: Record<string, unknown> = {}) {
  return harness.client.callTool({ name: "de_bundestag_bills", arguments: args });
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

describe("de_bundestag_bills via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("stays hidden without a key and lists setup metadata under availableWithKey", async () => {
    await withDipHarness({}, async (harness) => {
      expect(harness.summary.registeredTools).toEqual([]);
      expect(harness.summary.activePacks).toEqual([]);
      expect(harness.summary.skippedPacks).toEqual(["keyed"]);
      expect(harness.summary.availableWithKey).toEqual([
        {
          tool: "de_bundestag_bills",
          envVar: KEY_ENV_VARS.bundestagDip,
          headerName: KEY_HEADERS.bundestagDip,
          docsUrl: BUNDESTAG_DIP_DOCS_URL,
        },
      ]);
    });
  });

  it.each([
    ["X-Bundestag-Dip-Api-Key header", { headers: { [KEY_HEADERS.bundestagDip]: TEST_API_KEY } }],
    ["BUNDESTAG_DIP_API_KEY env", { baseEnv: { [KEY_ENV_VARS.bundestagDip]: TEST_API_KEY } }],
  ])(
    "registers de_bundestag_bills via %s with read-only annotations and flat input schema",
    async (_label, authOptions) => {
      await withDipHarness(authOptions, async (harness) => {
        const { tools } = await harness.client.listTools();
        expect(tools).toHaveLength(1);
        expect(tools[0]?.name).toBe("de_bundestag_bills");
        expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
        expect(Object.keys(tools[0]?.inputSchema.properties ?? {}).sort()).toEqual([
          "endDate",
          "entity",
          "limit",
          "query",
          "startDate",
          "wahlperiode",
        ]);
      });
    },
  );

  it("queries /vorgang by default with Authorization: ApiKey header and normalizes vorgang items", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(VORGANG_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedDipHarness(async (harness) => {
      const result = await callDip(harness, {});
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [rawUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const calledUrl = new URL(rawUrl);
      expect(calledUrl.origin + calledUrl.pathname).toBe(
        "https://search.dip.bundestag.de/api/v1/vorgang",
      );
      expect(Object.fromEntries(calledUrl.searchParams.entries())).toEqual({
        format: "json",
      });
      expect(calledUrl.toString()).not.toContain(TEST_API_KEY);
      expect(new Headers(init?.headers).get("authorization")).toBe(`ApiKey ${TEST_API_KEY}`);

      const rawText = getToolText(result);
      expect(rawText).not.toContain("deskriptor");
      expect(rawText).not.toContain("xml_url");
      expect(rawText).not.toContain("sha256-deadbeef");

      const payload = parseToolPayload(result);
      expect(payload.source).toBe(BUNDESTAG_DIP_SOURCE);
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        entity: "vorgang",
        totalFound: 42,
        count: 3,
        hasMore: true,
        items: [
          {
            id: "315420",
            entity: "vorgang",
            title: "Entwurf eines Gesetzes zur Beschleunigung der Energiewende",
            type: "Gesetzgebung",
            status: "Verkündet",
            wahlperiode: 20,
            date: "2024-11-15",
            updatedAt: "2025-02-18T14:22:10+01:00",
            initiators: ["Bundesregierung"],
            abstract:
              "Ziel des Gesetzes ist der beschleunigte Ausbau erneuerbarer Energien & der Stromnetze. Zudem werden Genehmigungsverfahren vereinfacht.",
            url: "https://www.recht.bund.de/bgbl/1/2025/14/VO.pdf",
          },
          {
            id: "318905",
            entity: "vorgang",
            title: "Digitalisierung der öffentlichen Verwaltung vorantreiben",
            type: "Antrag",
            status: "Überwiesen",
            wahlperiode: 21,
            date: "2025-06-12",
            updatedAt: "2025-06-20T09:05:00+02:00",
            initiators: ["Fraktion der SPD", "Fraktion BÜNDNIS 90/DIE GRÜNEN"],
            abstract:
              "Der Bundestag möge beschließen, verbindliche Schnittstellenstandards für digitale Bürgerdienste in Bund, Ländern und Kommunen einzuführen.",
            url: "https://dip.bundestag.de/vorgang/318905",
          },
          {
            id: "320110",
            entity: "vorgang",
            title: "Ausbau des Schienennetzes im ländlichen Raum",
            type: "Kleine Anfrage",
            status: "Beantwortet",
            wahlperiode: 21,
            date: "2025-09-01",
            updatedAt: "2025-09-19T16:40:00+02:00",
            initiators: ["Fraktion der CDU/CSU"],
            url: "https://dserver.bundestag.de/btd/21/012/2101234.pdf",
          },
        ],
      });
    });
  });

  it("routes entity 'drucksache', maps all DIP filter params cleanly, and strips verbose bloat", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(DRUCKSACHE_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedDipHarness(async (harness) => {
      const result = await callDip(harness, {
        entity: "drucksache",
        query: "  Cybersicherheit  ",
        wahlperiode: 21,
        startDate: "2025-10-01",
        endDate: "2025-11-30",
        limit: 10,
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [rawUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const calledUrl = new URL(rawUrl);
      expect(calledUrl.origin + calledUrl.pathname).toBe(
        "https://search.dip.bundestag.de/api/v1/drucksache",
      );
      expect(Object.fromEntries(calledUrl.searchParams.entries())).toEqual({
        format: "json",
        "f.titel": "Cybersicherheit",
        "f.wahlperiode": "21",
        "f.datum.start": "2025-10-01",
        "f.datum.end": "2025-11-30",
      });
      expect(calledUrl.searchParams.has("limit")).toBe(false);
      expect(calledUrl.searchParams.has("apikey")).toBe(false);
      expect(new Headers(init?.headers).get("authorization")).toBe(`ApiKey ${TEST_API_KEY}`);

      const rawText = getToolText(result);
      expect(rawText).not.toContain("xml_url");
      expect(rawText).not.toContain("pdf_hash");
      expect(rawText).not.toContain("sha256-drucksache111");
      expect(rawText).not.toContain("deskriptor");
      expect(rawText).not.toContain("Full verbose XML");

      const payload = parseToolPayload(result);
      expect(payload.source).toBe(BUNDESTAG_DIP_SOURCE);
      expect(payload.data).toEqual({
        entity: "drucksache",
        totalFound: 18,
        count: 3,
        hasMore: true,
        items: [
          {
            id: "279812",
            entity: "drucksache",
            documentNumber: "21/1045",
            title: "Entwurf eines Gesetzes zur Stärkung der Cybersicherheit",
            type: "Gesetzentwurf",
            publisher: "BT",
            wahlperiode: 21,
            date: "2025-10-08",
            updatedAt: "2025-10-09T11:15:30+02:00",
            authors: ["Dr. Anna Beispiel, Berichterstattung", "Max Muster, MdB, CDU/CSU"],
            abstract: "Umsetzung der NIS-2-Richtlinie für kritische Infrastrukturen.",
            pdfUrl: "https://dserver.bundestag.de/btd/21/010/2101045.pdf",
            relatedProceedings: [
              {
                id: "321500",
                title: "Gesetz zur Stärkung der Cybersicherheit",
                type: "Gesetzgebung",
              },
            ],
          },
          {
            id: "280104",
            entity: "drucksache",
            documentNumber: "412/25",
            title: "Stellungnahme des Bundesrates zum Entwurf eines Steuerfortentwicklungsgesetzes",
            type: "Stellungnahme",
            publisher: "BR",
            wahlperiode: 21,
            date: "2025-10-21",
            updatedAt: "2025-10-22T08:00:00+02:00",
            authors: ["Bundesrat"],
            pdfUrl: "https://dserver.bundestag.de/brd/2025/0412-25.pdf",
            relatedProceedings: [
              {
                id: "319800",
                title: "Steuerfortentwicklungsgesetz",
                type: "Gesetzgebung",
              },
              {
                id: "319801",
                title: "Begleitbeschluss Finanzreform",
                type: "Antrag",
              },
            ],
          },
          {
            id: "280299",
            entity: "drucksache",
            documentNumber: "21/1190",
            title: "Kleine Anfrage zur Bahn-Pünktlichkeit",
            type: "Kleine Anfrage",
            publisher: "BT",
            wahlperiode: 21,
            date: "2025-11-03",
            authors: [],
            relatedProceedings: [],
          },
        ],
      });
    });
  });

  it("accepts a same-day startDate === endDate range", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(EMPTY_FIXTURE));
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedDipHarness(async (harness) => {
      const result = await callDip(harness, {
        startDate: "2025-11-15",
        endDate: "2025-11-15",
      });
      expect(result.isError).toBeUndefined();
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.searchParams.get("f.datum.start")).toBe("2025-11-15");
      expect(calledUrl.searchParams.get("f.datum.end")).toBe("2025-11-15");
    });
  });

  it.each(["vorgang", "drucksache"] as const)(
    "handles empty result sets cleanly for entity '%s'",
    async (entity) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(EMPTY_FIXTURE)));

      await withKeyedDipHarness(async (harness) => {
        const result = await callDip(harness, { entity, query: "UnbekanntesGesetz" });
        expect(result.isError).toBeUndefined();
        const payload = parseToolPayload(result);
        expect(payload.data).toEqual({
          entity,
          totalFound: 0,
          count: 0,
          hasMore: false,
          items: [],
        });
      });
    },
  );

  it.each([
    ["unknown entity", { entity: "plenarprotokoll" }],
    ["empty query", { query: "" }],
    ["whitespace-only query", { query: "   " }],
    ["query exceeding 200 chars", { query: "a".repeat(201) }],
    ["wahlperiode below 1", { wahlperiode: 0 }],
    ["wahlperiode above 30", { wahlperiode: 31 }],
    ["non-integer wahlperiode", { wahlperiode: 20.5 }],
    ["invalid calendar startDate", { startDate: "2025-02-30" }],
    ["invalid calendar endDate", { endDate: "2025-13-01" }],
    ["malformed date string", { startDate: "2025/01/15" }],
    ["inverted date range", { startDate: "2025-06-15", endDate: "2025-06-01" }],
    ["limit below 1", { limit: 0 }],
    ["limit above 25", { limit: 26 }],
    ["non-integer limit", { limit: 2.5 }],
  ])(
    "rejects invalid input (%s) pre-network with INVALID_INPUT and zero fetch calls",
    async (_label, args) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await withKeyedDipHarness(async (harness) => {
        expect((await callDip(harness, args)).isError).toBe(true);
        const directResult = await bundestagBillsTool.execute(args, harness.ctx);
        expect(directResult.isError).toBe(true);
        const payload = parseToolPayload<{ source: string; error: { code: string } }>(directResult);
        expect(payload.source).toBe(BUNDESTAG_DIP_SOURCE);
        expect(payload.error.code).toBe("INVALID_INPUT");
        expect(fetchMock).not.toHaveBeenCalled();
      });
    },
  );

  it.each([
    ["NaN wahlperiode", { wahlperiode: Number.NaN }],
    ["Infinity limit", { limit: Number.POSITIVE_INFINITY }],
  ])("rejects non-finite numeric input (%s) pre-network", async (_label, args) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withKeyedDipHarness(async (harness) => {
      const directResult = await bundestagBillsTool.execute(args, harness.ctx);
      expect(directResult.isError).toBe(true);
      const payload = parseToolPayload<{ error: { code: string } }>(directResult);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("caches responses for 1800s across varying limit values, re-fetches after 1800s, and bypasses edgeCache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(VORGANG_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);
    const edge = createMockEdgeCache();

    await withKeyedDipHarness(
      async (harness) => {
        const first = parseToolPayload<{
          cached: boolean;
          data: { count: number; totalFound: number; hasMore: boolean; items: unknown[] };
        }>(await callDip(harness, { query: "Energie", limit: 2 }));
        expect(first.cached).toBe(false);
        expect(first.data.count).toBe(2);
        expect(first.data.items).toHaveLength(2);
        expect(first.data.hasMore).toBe(true);

        vi.advanceTimersByTime(1_799_000);
        const second = parseToolPayload<{
          cached: boolean;
          data: { count: number; items: unknown[] };
        }>(await callDip(harness, { query: "Energie", limit: 1 }));
        expect(second.cached).toBe(true);
        expect(second.data.count).toBe(1);
        expect(second.data.items).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(2_000);
        const third = parseToolPayload<{
          cached: boolean;
          data: { count: number; items: unknown[] };
        }>(await callDip(harness, { query: "Energie", limit: 3 }));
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

  it("isolates cached DIP responses per caller SHA-256 API key fingerprint", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse(VORGANG_FIXTURE)));
    vi.stubGlobal("fetch", fetchMock);
    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();

    const harnessA = await createDipHarness({
      headers: { [KEY_HEADERS.bundestagDip]: TEST_API_KEY },
      cache: sharedCache,
    });
    const harnessB = await createDipHarness({
      headers: { [KEY_HEADERS.bundestagDip]: SECOND_API_KEY },
      cache: sharedCache,
    });
    try {
      const a1 = parseToolPayload<{ cached: boolean }>(await callDip(harnessA, { query: "Klima" }));
      const b1 = parseToolPayload<{ cached: boolean }>(await callDip(harnessB, { query: "Klima" }));
      const a2 = parseToolPayload<{ cached: boolean }>(await callDip(harnessA, { query: "Klima" }));
      expect([a1.cached, b1.cached, a2.cached]).toEqual([false, false, true]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await Promise.all([harnessA.close(), harnessB.close()]);
    }
  });

  it("hits the defensive key guard when execute is invoked directly without a configured key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withDipHarness({}, async (harness) => {
      const result = await bundestagBillsTool.execute({ query: "Energie" }, harness.ctx);
      expect(result.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();

      const text = getToolText(result);
      expect(text).toContain(KEY_HEADERS.bundestagDip);
      expect(text).toContain(KEY_ENV_VARS.bundestagDip);
      const payload = parseToolPayload<{ source: string; error: { code: string; status: number } }>(
        result,
      );
      expect(payload.source).toBe(BUNDESTAG_DIP_SOURCE);
      expect(payload.error).toMatchObject({ code: "UPSTREAM_AUTH_ERROR", status: 401 });
    });
  });

  it.each([
    {
      label: "HTTP 401",
      mockFetch: () => Promise.resolve(jsonResponse({ message: "Unauthorized" }, 401)),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 401,
    },
    {
      label: "HTTP 403",
      mockFetch: () => Promise.resolve(jsonResponse({ message: "Forbidden" }, 403)),
      expectedCode: "UPSTREAM_AUTH_ERROR",
      expectedStatus: 403,
    },
    {
      label: "HTTP 429 with Retry-After",
      mockFetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ message: "Rate limit exceeded" }), {
            status: 429,
            headers: { "Content-Type": "application/json", "Retry-After": "15" },
          }),
        ),
      expectedCode: "UPSTREAM_RATE_LIMITED",
      expectedStatus: 429,
      expectedRetryAfter: 15,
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
      label: "malformed DIP envelope echoing raw key",
      mockFetch: () =>
        Promise.resolve(
          jsonResponse({ numFound: "not-a-number", documents: `bad:${SPECIAL_CHAR_API_KEY}` }),
        ),
      expectedCode: "UPSTREAM_SCHEMA_ERROR",
    },
  ])(
    "redacts API key and Authorization header in responses and stderr logs on $label",
    async ({ mockFetch, expectedCode, expectedStatus, expectedRetryAfter }) => {
      const encodedKey = encodeURIComponent(SPECIAL_CHAR_API_KEY);
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubGlobal("fetch", vi.fn().mockImplementation(mockFetch));

      await withKeyedDipHarness(async (harness) => {
        const res = await callDip(harness, { query: "Haushalt" });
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

  it("truncates oversized responses within maxResponseChars and reconciles count and hasMore", async () => {
    const hugeDocuments = Array.from({ length: 25 }, (_, index) => ({
      id: String(400000 + index),
      titel: `Sehr langer Gesetzentwurf Titel Nummer ${index + 1} `.repeat(4),
      vorgangstyp: "Gesetzgebung",
      beratungsstand: "Überwiesen",
      wahlperiode: 21,
      datum: "2026-01-15",
      aktualisiert: "2026-01-20T10:00:00+01:00",
      initiative: ["Bundesregierung", "Fraktion der SPD"],
      abstract: `Ausführliche Begründung zum Gesetzentwurf Nummer ${index + 1}. `.repeat(15),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ numFound: 25, documents: hugeDocuments })),
    );

    await withKeyedDipHarness(async (harness) => {
      const result = await callDip(harness, { limit: 25 });
      expect(result.isError).toBeUndefined();
      expect(getToolText(result).length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const payload = parseToolPayload<{
        truncated?: boolean;
        data: { totalFound: number; count: number; hasMore: boolean; items: unknown[] };
      }>(result);
      expect(payload.truncated).toBe(true);
      expect(payload.data.totalFound).toBe(25);
      expect(payload.data.count).toBe(payload.data.items.length);
      expect(payload.data.items.length).toBeLessThan(25);
      expect(payload.data.hasMore).toBe(true);
    });
  });
});
