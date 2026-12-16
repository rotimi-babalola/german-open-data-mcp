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
  it("registers de_food_recalls with read-only annotations, strips HTML cleanly, normalizes categories and states, and sorts newest-first", async () => {
    const fetchMock = createRecallsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRecallsHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_food_recalls");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["category", "limit", "query", "state"]);

      const result = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: {},
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const payload = parseToolPayload<{
        source: string;
        cached: boolean;
        retrievedAt: string;
        data: {
          filters: Record<string, unknown>;
          count: number;
          totalMatched: number;
          recalls: Array<Record<string, unknown>>;
        };
      }>(result);

      expect(payload.source).toBe(RECALLS_SOURCE);
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data.filters).toEqual({ category: "all" });
      expect(payload.data.count).toBe(6);
      expect(payload.data.totalMatched).toBe(6);

      // Newest first (2026-12-16 -> 2026-12-16 earlier -> 2026-12-15 -> 2026-12-14 tie-broken by title -> null date last)
      expect(payload.data.recalls[0]).toEqual({
        title: "Bio-Rinderbratwurst 330 Gramm",
        category: "food",
        publishedDate: "2026-12-16T12:00:00.000Z",
        affectedStates: ["HH", "NI"],
        reason: "Fremdkörper (Metallteile) — bitte nicht essen! &lt;script&gt;safe&lt;/script&gt;",
        manufacturer: "Hersteller/ Inverkehrbringer: Fleischerei Eric Handke, Seelze",
        url: "https://www.lebensmittelwarnung.de/Meldungen/2026/12/bio-rinderbratwurst.html",
      });

      // Cosmetics entry with nationwide state expansion & hex entity decoding
      expect(payload.data.recalls[1]).toMatchObject({
        title: "Gesichtscreme „Pure Glow“ 50 ml",
        category: "cosmetics",
        publishedDate: "2026-12-16T10:00:00.000Z",
        reason: "Erhöhter Gehalt an verbotener Substanz. Hautallergien möglich.",
        manufacturer: "Cosma Care Distribution GmbH",
      });
      expect((payload.data.recalls[1]?.affectedStates as string[]).length).toBe(16);

      // HTML script/style/comments stripped, entities decoded, list spacing preserved, &shy; removed, imageUrls dropped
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

      // Same timestamp tie-broken alphabetically by title ("A-Markt..." before "Kinder-Trinkflasche...")
      expect(payload.data.recalls[3]?.title).toBe("A-Markt Sesampaste Tahini 300g");
      expect(payload.data.recalls[4]).toMatchObject({
        title: "Kinder-Trinkflasche Edelstahl 400ml",
        category: "consumer_products",
        affectedStates: ["HE", "NW"],
        reason: "Erstickungsgefahr durch lösbare Kleinteile am Deckel",
      });

      // Null publishedDate sorts last, missing manufacturer omitted cleanly
      expect(payload.data.recalls[5]).toEqual({
        title: "Kräutertee Mischung",
        category: "food",
        publishedDate: null,
        affectedStates: ["BE"],
        reason: "Pyrrolizidinalkaloide",
        url: "https://www.lebensmittelwarnung.de/Meldungen/2026/11/unbekannt-datum.html",
      });
    } finally {
      await harness.close();
    }
  });

  it("filters by category, state (including nationwide recalls), case-insensitive query, and enforces limit with totalMatched", async () => {
    const fetchMock = createRecallsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRecallsHarness();
    try {
      // Category + state: cosmetics nationwide recall must match BY
      const cosmeticsInBy = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "cosmetics", state: "BY" },
      });
      expect(cosmeticsInBy.isError).toBeUndefined();
      const cosmeticsPayload = parseToolPayload<{
        data: {
          count: number;
          totalMatched: number;
          recalls: Array<{ title: string; category: string }>;
        };
      }>(cosmeticsInBy);
      expect(cosmeticsPayload.data.count).toBe(1);
      expect(cosmeticsPayload.data.totalMatched).toBe(1);
      expect(cosmeticsPayload.data.recalls[0]?.category).toBe("cosmetics");

      // Consumer products filter
      const consumerProducts = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "consumer_products" },
      });
      const consumerPayload = parseToolPayload<{
        data: { count: number; recalls: Array<{ title: string; category: string }> };
      }>(consumerProducts);
      expect(consumerPayload.data.count).toBe(1);
      expect(consumerPayload.data.recalls[0]?.title).toBe("Kinder-Trinkflasche Edelstahl 400ml");

      // Case-insensitive query matching manufacturer + reason
      const byManufacturer = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { query: "handke" },
      });
      const byManufacturerPayload = parseToolPayload<{
        data: { count: number; recalls: Array<{ title: string }> };
      }>(byManufacturer);
      expect(byManufacturerPayload.data.count).toBe(1);
      expect(byManufacturerPayload.data.recalls[0]?.title).toBe("Bio-Rinderbratwurst 330 Gramm");

      const byReason = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { query: "SALMONELLEN" },
      });
      const byReasonPayload = parseToolPayload<{
        data: { count: number; recalls: Array<{ title: string }> };
      }>(byReason);
      expect(byReasonPayload.data.count).toBe(1);
      expect(byReasonPayload.data.recalls[0]?.title).toBe("A-Markt Sesampaste Tahini 300g");

      // State filter + limit preserves totalMatched (BE matches Sesampaste, Kräutertee, and nationwide Gesichtscreme)
      const limitedBe = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { state: "BE", limit: 2 },
      });
      const limitedPayload = parseToolPayload<{
        data: { count: number; totalMatched: number; recalls: Array<{ title: string }> };
      }>(limitedBe);
      expect(limitedPayload.data.count).toBe(2);
      expect(limitedPayload.data.totalMatched).toBe(3);

      // All queries reused the single 15-minute POST cache entry
      expect(fetchMock).toHaveBeenCalledTimes(1);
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
      expect(parseToolPayload(first).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(899_000);
      const second = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { state: "BY" },
      });
      expect(parseToolPayload(second).cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { category: "all" },
      });
      expect(parseToolPayload(third).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("returns normal non-error empty lists when filters match nothing or upstream docs are empty", async () => {
    const fetchMock = createRecallsFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createRecallsHarness();
    try {
      const noMatch = await harness.client.callTool({
        name: "de_food_recalls",
        arguments: { query: "nonexistent-hazard-xyz" },
      });
      expect(noMatch.isError).toBeUndefined();
      expect(parseToolPayload(noMatch).data).toEqual({
        filters: { category: "all", query: "nonexistent-hazard-xyz" },
        count: 0,
        totalMatched: 0,
        recalls: [],
      });
    } finally {
      await harness.close();
    }

    const emptyHarness = await createRecallsHarness();
    vi.stubGlobal("fetch", createRecallsFetchMock({ response: { docs: [], numFound: 0 } }));
    try {
      const emptyResult = await emptyHarness.client.callTool({
        name: "de_food_recalls",
        arguments: {},
      });
      expect(emptyResult.isError).toBeUndefined();
      expect(parseToolPayload(emptyResult).data).toEqual({
        filters: { category: "all" },
        count: 0,
        totalMatched: 0,
        recalls: [],
      });
    } finally {
      await emptyHarness.close();
    }
  });

  it("rejects invalid category, invalid state, blank query, and out-of-range limit before touching the network", async () => {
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
        const result = await harness.client.callTool({
          name: "de_food_recalls",
          arguments: badArgs,
        });
        expect(result.isError).toBe(true);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("converts upstream HTTP, timeout, and schema errors into structured isError responses without leaking the Authorization header", async () => {
    const scenarios: Array<() => Promise<Response>> = [
      () =>
        Promise.resolve(
          new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" }),
        ),
      () => {
        const err = new Error(
          "Timeout with Authorization: baystmuv-vi-1.0 os=ios, key=9d9e8972-ff15-4943-8fea-117b5a973c61",
        );
        err.name = "TimeoutError";
        return Promise.reject(err);
      },
      () => Promise.resolve(jsonResponse({ response: { docs: "not-an-array" } })),
    ];

    for (const responder of scenarios) {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(responder));
      const harness = await createRecallsHarness();
      try {
        const result = await harness.client.callTool({
          name: "de_food_recalls",
          arguments: {},
        });
        expect(result.isError).toBe(true);
        const text = JSON.stringify(parseToolPayload(result));
        expect(text).not.toContain("9d9e8972-ff15-4943-8fea-117b5a973c61");
        expect(text).not.toContain("baystmuv-vi-1.0");
      } finally {
        await harness.close();
      }
    }
  });

  it("keeps oversized recall responses strictly within maxResponseChars", async () => {
    const largeDocs = Array.from({ length: 50 }, (_, idx) => ({
      _type: ".FoodWarning",
      id: 60000 + idx,
      link: `https://www.lebensmittelwarnung.de/Meldungen/2026/12/item-${idx}.html`,
      publishedDate: 1797422400000 - idx * 60_000,
      title: `Rückruf Produkt Nr. ${idx} mit sehr langem Produktnamen`,
      warning: `<p>${"Gesundheitsgefahr durch Fremdkörper in Chargennummer 2026-DE. ".repeat(10)}</p>`,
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
      const rawText = JSON.stringify(parseToolPayload(result));
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      expect(parseToolPayload(result).truncated).toBe(true);
    } finally {
      await harness.close();
    }
  });
});
