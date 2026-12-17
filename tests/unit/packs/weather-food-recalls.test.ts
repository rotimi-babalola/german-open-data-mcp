import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  RECALLS_ENDPOINT_URL,
  RECALLS_SOURCE,
  foodRecallsTool,
} from "../../../src/packs/weather-safety/recalls.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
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

function createRecallsFetchMock(
  body: unknown = loadJsonFixture("weather-safety/lebensmittelwarnung-merged.json"),
) {
  return vi.fn().mockImplementation((input: string | URL, init?: RequestInit) => {
    if (String(input) === RECALLS_ENDPOINT_URL && init?.method === "POST") {
      return Promise.resolve(jsonResponse(body));
    }
    return Promise.reject(
      new Error(`Unexpected request: ${init?.method ?? "GET"} ${String(input)}`),
    );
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
        publishedDate: "2026-12-15T12:00:00.000Z",
        affectedStates: ["BW", "BY"],
        reason:
          "Verdacht auf Listerien (Listeria monocytogenes). - Nicht verzehren - Im Handel zurückgeben",
        manufacturer: "Alpen Molkerei GmbH & Co. KG",
        url: "https://www.lebensmittelwarnung.de/Meldungen/2026/12/bio-kaese.html",
      });

      // Unknown prototype-chain entity (&constructor;) stays untouched
      expect(payload.data.recalls[4]?.title).toBe(
        "Kinder-Trinkflasche Edelstahl 400ml &constructor;",
      );
    } finally {
      await harness.close();
    }
  });

  it("classifies food, cosmetics, and food-contact consumer products and sorts newest-first with deterministic tie-breakers", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      const { recalls } = parseToolPayload<RecallsEnvelope>(result).data;

      expect(recalls.map((r) => [r.title, r.category, r.publishedDate])).toEqual([
        ["Bio-Rinderbratwurst 330 Gramm", "food", "2026-12-16T12:00:00.000Z"],
        ["Gesichtscreme „Pure Glow“ 50 ml", "cosmetics", "2026-12-16T10:00:00.000Z"],
        ["Bio-Bergkäse “Alpenßpaß” 200g", "food", "2026-12-15T12:00:00.000Z"],
        ["A-Markt Sesampaste Tahini 300g", "food", "2026-12-14T12:00:00.000Z"],
        [
          "Kinder-Trinkflasche Edelstahl 400ml &constructor;",
          "consumer_products",
          "2026-12-14T12:00:00.000Z",
        ],
        ["Kräutertee Mischung", "food", null],
      ]);
      // Deduplicates affectedStates and omits missing manufacturer
      expect(recalls[0]?.affectedStates).toEqual(["HH", "NI"]);
      expect(recalls[5]).not.toHaveProperty("manufacturer");
    } finally {
      await harness.close();
    }
  });

  it("filters by category and expands nationwide recalls to match any Bundesland state filter", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock());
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
        arguments: { query: "handke" },
      });
      expect(parseToolPayload<RecallsEnvelope>(byManufacturer).data.recalls[0]?.title).toBe(
        "Bio-Rinderbratwurst 330 Gramm",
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

  it("reuses the 15-minute POST cache across filter combinations and re-fetches after 900s TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00.000Z"));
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
        arguments: { state: "BY" },
      });
      expect(parseToolPayload<RecallsEnvelope>(second).cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "all" },
      });
      expect(parseToolPayload<RecallsEnvelope>(third).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("sends the required public client Authorization header and static merged POST query body", async () => {
    const fetchMock = createRecallsFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toMatch(/^baystmuv-vi-1\.0 /);
      expect(headers.get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({
        food: { rows: 100, sort: "publishedDate desc, title asc", start: 0 },
        products: { rows: 100, sort: "publishedDate desc, title asc", start: 0 },
      });
    } finally {
      await harness.close();
    }
  });

  it("excludes archived recalls and normalizes zero epoch sentinels to null", async () => {
    vi.stubGlobal(
      "fetch",
      createRecallsFetchMock({
        response: {
          docs: [
            {
              _type: ".FoodWarning",
              archived: true,
              title: "Archivierter Rückruf",
              publishedDate: 1797422400000,
              affectedStates: ["Bayern"],
            },
            {
              _type: ".FoodWarning",
              archived: false,
              title: "Aktiver Rückruf ohne Datum",
              publishedDate: 0,
              warning: "Lagerung < 4 °C und > 0 °C beachten",
              affectedStates: ["BY"],
            },
          ],
        },
      }),
    );
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      expect(result.isError).toBeUndefined();
      const { recalls } = parseToolPayload<RecallsEnvelope>(result).data;
      expect(recalls).toEqual([
        {
          title: "Aktiver Rückruf ohne Datum",
          category: "food",
          publishedDate: null,
          affectedStates: ["BY"],
          reason: "Lagerung < 4 °C und > 0 °C beachten",
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("returns a normal non-error empty result when upstream docs are empty", async () => {
    vi.stubGlobal("fetch", createRecallsFetchMock({ response: { docs: [] } }));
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
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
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

  it("redacts the Authorization header from timeout error responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => {
        const err = new Error(
          "Timeout with Authorization: baystmuv-vi-1.0 os=ios, key=9d9e8972-ff15-4943-8fea-117b5a973c61",
        );
        err.name = "TimeoutError";
        return Promise.reject(err);
      }),
    );
    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{ error: { code: string } }>(result);
      expect(payload.error.code).toBe("UPSTREAM_TIMEOUT");
      const text = JSON.stringify(payload);
      expect(text).not.toContain("9d9e8972-ff15-4943-8fea-117b5a973c61");
      expect(text).not.toContain("baystmuv-vi-1.0");
    } finally {
      await harness.close();
    }
  });

  it("converts upstream 4xx, 5xx, and unexpected JSON schemas into matching structured error codes", async () => {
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
        () => Promise.resolve(jsonResponse({ error: "missing response wrapper" })),
        "UPSTREAM_SCHEMA_ERROR",
      ],
    ];

    for (const [responder, expectedCode] of scenarios) {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(responder));
      const harness = await createRecallsHarness();
      try {
        const result = await harness.client.callTool({ name: "de_food_recalls", arguments: {} });
        expect(result.isError).toBe(true);
        const payload = parseToolPayload<{ error: { code: string } }>(result);
        expect(payload.error.code).toBe(expectedCode);
      } finally {
        await harness.close();
      }
    }
  });

  it("bounds verbose recall reasons cleanly and keeps oversized lists strictly within maxResponseChars", async () => {
    const largeDocs = Array.from({ length: 50 }, (_, idx) => ({
      _type: ".FoodWarning",
      id: 60000 + idx,
      link: `https://www.lebensmittelwarnung.de/Meldungen/2026/12/item-${idx}.html`,
      publishedDate: 1797422400000 - idx * 60_000,
      title: `Rückruf Produkt Nr. ${idx} mit sehr langem Produktnamen`,
      warning: `<p>${"Gesundheitsgefahr durch Fremdkörper in Chargennummer 2026-DE. ".repeat(12)}</p>`,
      affectedStates: ["Bayern", "Berlin", "Nordrhein-Westfalen"],
      product: {
        manufacturer: `Beispiel Lebensmittelwerke Deutschland GmbH Werk ${idx}`,
      },
    }));
    vi.stubGlobal("fetch", createRecallsFetchMock({ response: { docs: largeDocs, numFound: 50 } }));

    const harness = await createRecallsHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { limit: 50 },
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
