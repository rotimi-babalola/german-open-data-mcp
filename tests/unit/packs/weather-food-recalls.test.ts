import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  RECALLS_SOURCE,
  buildRecallFeedUrl,
  foodRecallsTool,
  type RecallUpstreamFeedType,
} from "../../../src/packs/weather-safety/recalls.js";
import {
  createToolTestHarness,
  loadTextFixture,
  parseToolPayload,
  xmlResponse,
} from "../../helpers/mcp-tool-harness.js";

interface RecallsEnvelope {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: {
    filters: Record<string, unknown>;
    count: number;
    totalMatched: number;
    degradedFeeds?: RecallUpstreamFeedType[];
    recalls: Array<{
      title: string;
      category: string;
      publishedDate: string | null;
      affectedStates: string[];
      reason?: string;
      manufacturer?: string;
      url?: string;
    }>;
  };
}

function createRecallsHarness() {
  return createToolTestHarness({
    packId: "weather",
    tools: [foodRecallsTool],
    serverName: "test-food-recalls",
  });
}

function defaultFeedFixtures(): Record<RecallUpstreamFeedType, string> {
  const empty = loadTextFixture("weather-safety/lebensmittelwarnung-rss-empty.xml");
  return {
    lebensmittel: loadTextFixture("weather-safety/lebensmittelwarnung-rss-food.xml"),
    kosmetischemittel: loadTextFixture("weather-safety/lebensmittelwarnung-rss-cosmetics.xml"),
    bedarfsgegenstaende: loadTextFixture("weather-safety/lebensmittelwarnung-rss-consumer.xml"),
    babyundkinderprodukte: empty,
    mittelzumtaetowieren: empty,
  };
}

function createRecallsFetchMock(
  overrides: Partial<Record<RecallUpstreamFeedType, string | (() => Promise<Response>)>> = {},
) {
  const feeds = { ...defaultFeedFixtures(), ...overrides };
  return vi.fn().mockImplementation((input: string | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = new URL(String(input));
    const type = url.searchParams.get("type") as RecallUpstreamFeedType | null;
    if (method === "GET" && type !== null && type in feeds) {
      const entry = feeds[type];
      if (typeof entry === "function") {
        return entry();
      }
      return Promise.resolve(xmlResponse(entry));
    }
    return Promise.reject(new Error(`Unexpected request: ${method} ${String(input)}`));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_food_recalls via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_food_recalls with read-only annotations and expected input schema", async () => {
    const harness = await createRecallsHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_food_recalls");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["category", "limit", "query", "state"]);
    } finally {
      await harness.close();
    }
  });

  it("strips script/style/noscript/comments and decodes entities in a single pass without prototype lookup", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<RecallsEnvelope>(result);
      expect(payload.source).toBe(RECALLS_SOURCE);
      expect(payload.cached).toBe(false);

      // Single-pass entity decoding prevents double-unescaping &amp;lt;script&amp;gt;
      expect(payload.data.recalls[0]?.reason).toBe(
        "Fremdkörper (Metallteile) — bitte nicht essen! &lt;script&gt;safe&lt;/script&gt;",
      );

      // Strips <script>, <style>, <noscript>, comments; preserves list spacing; removes &shy;
      expect(payload.data.recalls[2]).toEqual({
        title: "Bio-Bergkäse “Alpenßpaß” 200g",
        category: "food",
        publishedDate: "2026-12-17T12:00:00.000Z",
        affectedStates: ["BW", "BY"],
        reason:
          "Verdacht auf Listerien (Listeria monocytogenes). - Nicht verzehren - Im Handel zurückgeben",
        manufacturer: "Alpen Molkerei GmbH & Co. KG",
        url: "https://www.lebensmittelwarnung.de/___lebensmittelwarnung.de/Meldungen/2026/12_Dezember/261217_05_BY_Bio_Kaese/bio_kaese.html",
      });

      // Unknown prototype-chain entity (&constructor;) stays untouched
      expect(payload.data.recalls[4]?.title).toBe(
        "Kinder-Trinkflasche Edelstahl 400ml &constructor;",
      );
    } finally {
      await harness.close();
    }
  });

  it("tags food, cosmetics, and consumer_products from their official RSS feeds and sorts newest-first with deterministic tie-breakers", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      const { recalls } = parseToolPayload<RecallsEnvelope>(result).data;

      expect(recalls.map((r) => [r.title, r.category, r.publishedDate])).toEqual([
        ["Fenchelsalami 150 Gramm", "food", "2026-12-18T14:10:00.000Z"],
        ["Blossity Blondspray „Pure Glow“ 150 Milliliter", "cosmetics", "2026-12-18T10:30:00.000Z"],
        ["Bio-Bergkäse “Alpenßpaß” 200g", "food", "2026-12-17T12:00:00.000Z"],
        ["A-Markt Sesampaste Tahini 300g", "food", "2026-12-16T12:00:00.000Z"],
        [
          "Kinder-Trinkflasche Edelstahl 400ml &constructor;",
          "consumer_products",
          "2026-12-16T12:00:00.000Z",
        ],
        ["Kräutertee Mischung", "food", null],
      ]);
      // Deduplicates affectedStates and omits missing manufacturer
      expect(recalls[0]?.affectedStates).toEqual(["HH", "NI"]);
      expect(recalls[5]).not.toHaveProperty("manufacturer");
      expect(recalls[5]?.reason).toBe("Lagerung < 4 °C und > 0 °C beachten");
    } finally {
      await harness.close();
    }
  });

  it("fetches only the matching official RSS feed for food or cosmetics category filters", async () => {
    const fetchMock = createRecallsFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    const harness = await createRecallsHarness();
    try {
      const cosmeticsInBy = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "cosmetics", state: "BY" },
      });
      const payload = parseToolPayload<RecallsEnvelope>(cosmeticsInBy);
      expect(payload.data.count).toBe(1);
      expect(payload.data.recalls[0]?.category).toBe("cosmetics");
      expect(payload.data.recalls[0]?.affectedStates).toHaveLength(16);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(buildRecallFeedUrl("kosmetischemittel"));

      const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
      expect(init?.method).toBe("GET");
      const headers = new Headers(init?.headers);
      expect(headers.get("accept")).toContain("application/rss+xml");
      expect(headers.has("authorization")).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it("deduplicates overlapping recalls across consumer_products sub-feeds", async () => {
    const consumerXml = loadTextFixture("weather-safety/lebensmittelwarnung-rss-consumer.xml");
    const fetchMock = createRecallsFetchMock({
      bedarfsgegenstaende: consumerXml,
      babyundkinderprodukte: consumerXml,
    });
    vi.stubGlobal("fetch", fetchMock);
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "consumer_products" },
      });
      const payload = parseToolPayload<RecallsEnvelope>(result);
      expect(payload.data.count).toBe(1);
      expect(payload.data.totalMatched).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      await harness.close();
    }
  });

  it("filters case-insensitively by query across title, reason, and manufacturer", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
    const harness = await createRecallsHarness();
    try {
      const byManufacturer = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { query: "ökoland" },
      });
      expect(parseToolPayload<RecallsEnvelope>(byManufacturer).data.recalls[0]?.title).toBe(
        "Fenchelsalami 150 Gramm",
      );

      const byReason = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { query: "SALMONELLEN" },
      });
      expect(parseToolPayload<RecallsEnvelope>(byReason).data.recalls[0]?.title).toBe(
        "A-Markt Sesampaste Tahini 300g",
      );
    } finally {
      await harness.close();
    }
  });

  it("enforces limit while preserving accurate totalMatched", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
    const harness = await createRecallsHarness();
    try {
      const limitedBe = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { state: "BE", limit: 2 },
      });
      const payload = parseToolPayload<RecallsEnvelope>(limitedBe);
      expect(payload.data.count).toBe(2);
      expect(payload.data.totalMatched).toBe(3);
    } finally {
      await harness.close();
    }
  });

  it("reuses the 15-minute GET RSS cache across filter combinations and re-fetches after 900s TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T08:00:00.000Z"));
    const fetchMock = createRecallsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRecallsHarness();
    try {
      const first = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "food" },
      });
      expect(parseToolPayload<RecallsEnvelope>(first).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(899_000);
      const second = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "food", state: "BY" },
      });
      expect(parseToolPayload<RecallsEnvelope>(second).cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "food" },
      });
      expect(parseToolPayload<RecallsEnvelope>(third).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("degrades gracefully when one sub-feed fails during multi-feed queries", async () => {
    vi.stubGlobal(
      "fetch",
      createRecallsFetchMock({
        mittelzumtaetowieren: () => Promise.resolve(new Response("Unavailable", { status: 503 })),
      }),
    );
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<RecallsEnvelope>(result);
      expect(payload.data.count).toBe(6);
      expect(payload.data.degradedFeeds).toEqual(["mittelzumtaetowieren"]);
    } finally {
      await harness.close();
    }
  });

  it("returns a normal non-error empty result when upstream RSS channels have no items", async () => {
    const empty = loadTextFixture("weather-safety/lebensmittelwarnung-rss-empty.xml");
    vi.stubGlobal(
      "fetch",
      createRecallsFetchMock({
        lebensmittel: empty,
        kosmetischemittel: empty,
        bedarfsgegenstaende: empty,
        babyundkinderprodukte: empty,
        mittelzumtaetowieren: empty,
      }),
    );
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      expect(result.isError).toBeUndefined();
      expect(parseToolPayload<RecallsEnvelope>(result).data).toEqual({
        filters: { category: "all" },
        count: 0,
        totalMatched: 0,
        recalls: [],
      });
    } finally {
      await harness.close();
    }
  });

  it("returns a normal non-error empty result when filters match no recalls", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { query: "unauffindbares-produkt" },
      });
      expect(result.isError).toBeUndefined();
      expect(parseToolPayload<RecallsEnvelope>(result).data).toEqual({
        filters: { category: "all", query: "unauffindbares-produkt" },
        count: 0,
        totalMatched: 0,
        recalls: [],
      });
    } finally {
      await harness.close();
    }
  });

  it("rejects invalid category, state, blank query, and out-of-range limit with INVALID_INPUT before network calls", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRecallsHarness();
    try {
      for (const badArgs of [
        { category: "toys" },
        { state: "XX" },
        { query: "   " },
        { limit: 0 },
        { limit: 51 },
      ]) {
        const directResult = await foodRecallsTool.execute(badArgs, harness.ctx);
        expect(directResult.isError).toBe(true);
        const errorPayload = parseToolPayload<{ error: { code: string } }>(directResult);
        expect(errorPayload.error.code).toBe("INVALID_INPUT");
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("converts upstream 429 rate limits into structured UPSTREAM_RATE_LIMITED with retryAfterSeconds", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "30" } }),
        ),
    );
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "food" },
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{
        error: { code: string; retryAfterSeconds?: number };
      }>(result);
      expect(payload.error.code).toBe("UPSTREAM_RATE_LIMITED");
      expect(payload.error.retryAfterSeconds).toBe(30);
    } finally {
      await harness.close();
    }
  });

  it("converts upstream timeouts into structured UPSTREAM_TIMEOUT errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => {
        const err = new Error("Request timed out");
        err.name = "TimeoutError";
        return Promise.reject(err);
      }),
    );
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "food" },
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{ error: { code: string } }>(result);
      expect(payload.error.code).toBe("UPSTREAM_TIMEOUT");
    } finally {
      await harness.close();
    }
  });

  it("converts upstream 4xx, 5xx, and non-RSS payloads into matching structured error codes", async () => {
    const scenarios: Array<[() => Promise<Response>, string]> = [
      [
        () => Promise.resolve(new Response("Bad Request", { status: 400 })),
        "UPSTREAM_CLIENT_ERROR",
      ],
      [
        () => Promise.resolve(new Response("Service Unavailable", { status: 503 })),
        "UPSTREAM_SERVER_ERROR",
      ],
      [
        () =>
          Promise.resolve(new Response("<html><body>Maintenance</body></html>", { status: 200 })),
        "UPSTREAM_SCHEMA_ERROR",
      ],
    ];

    for (const [responder, expectedCode] of scenarios) {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(responder));
      const harness = await createRecallsHarness();
      try {
        const result = await harness.client.callTool({
          name: "de_food_recalls",
          arguments: { category: "food" },
        });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<{ error: { code: string } }>(result);
        expect(payload.error.code).toBe(expectedCode);
      } finally {
        await harness.close();
      }
    }
  });

  it("bounds verbose recall reasons cleanly and keeps oversized lists strictly within maxResponseChars", async () => {
    const verboseReason = "Gesundheitsgefahr durch Fremdkörper in Chargennummer 2026-DE. ".repeat(
      12,
    );
    const largeItems = Array.from(
      { length: 50 },
      (_, idx) => `<item>
<title>Rückruf Produkt Nr. ${idx} mit sehr langem Produktnamen</title>
<link>https://www.lebensmittelwarnung.de/Meldungen/2026/12/item-${idx}.html</link>
<pubDate>Fri, 18 Dec 2026 15:${String(idx % 60).padStart(2, "0")}:00 +0100</pubDate>
<description><![CDATA[<b>Grund der Meldung:</b> <p>${verboseReason}</p><br/><b>Hersteller / Inverkehrbringer:</b> Beispiel Lebensmittelwerke Deutschland GmbH Werk ${idx}<br/><b>Betroffene Bundesländer nach derzeitigem Stand:</b> Bayern, Berlin, Nordrhein-Westfalen<br/>]]></description>
</item>`,
    ).join("\n");
    const largeFeed = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Large</title>${largeItems}</channel></rss>`;

    vi.stubGlobal("fetch", createRecallsFetchMock({ lebensmittel: largeFeed }));

    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "food", limit: 50 },
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<RecallsEnvelope>(result);
      expect(JSON.stringify(payload).length).toBeLessThanOrEqual(
        harness.ctx.config.maxResponseChars,
      );
      expect(payload.truncated).toBe(true);
      expect(payload.data.recalls[0]?.reason?.length ?? 0).toBeLessThanOrEqual(500);
    } finally {
      await harness.close();
    }
  });
});
