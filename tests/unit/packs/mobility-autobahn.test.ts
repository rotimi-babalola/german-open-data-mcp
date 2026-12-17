import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  AUTOBAHN_API_BASE_URL,
  AUTOBAHN_SOURCE,
  autobahnStatusTool,
} from "../../../src/packs/mobility-energy/autobahn.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

function createAutobahnHarness() {
  return createToolTestHarness({
    packId: "mobility",
    tools: [autobahnStatusTool],
    serverName: "test-autobahn",
  });
}

function createA3FixturesMock() {
  const routes: Record<string, unknown> = {
    "/o/autobahn/": loadJsonFixture("mobility-energy/autobahn-roads.json"),
    "/o/autobahn/A3/services/closure": loadJsonFixture("mobility-energy/autobahn-a3-closure.json"),
    "/o/autobahn/A3/services/warning": loadJsonFixture("mobility-energy/autobahn-a3-warning.json"),
    "/o/autobahn/A3/services/roadworks": loadJsonFixture(
      "mobility-energy/autobahn-a3-roadworks.json",
    ),
  };
  return vi.fn().mockImplementation((input: string | URL) => {
    const url = new URL(String(input));
    if (url.origin === "https://verkehr.autobahn.de" && url.pathname in routes) {
      return Promise.resolve(jsonResponse(routes[url.pathname]));
    }
    return Promise.reject(new Error(`Unexpected URL: ${url.toString()}`));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_autobahn_status via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_autobahn_status with read-only annotations and expected input schema", async () => {
    const harness = await createAutobahnHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_autobahn_status");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      const props = tools[0]?.inputSchema.properties as
        Record<string, { items?: { enum?: string[] } }> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual([
        "limitPerService",
        "query",
        "roadId",
        "services",
      ]);
      expect(props?.services?.items?.enum).toEqual(["roadworks", "closure", "warning"]);
    } finally {
      await harness.close();
    }
  });

  it("lists, trims, deduplicates, numerically sorts, filters, and caches Autobahn IDs for 24h when roadId is omitted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T08:00:00.000Z"));
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      const first = parseToolPayload<{
        source: string;
        cached: boolean;
        data: { mode: string; totalCount: number; returnedCount: number; roads: string[] };
      }>(await harness.client.callTool({ name: "de_autobahn_status", arguments: {} }));

      expect(first.source).toBe(AUTOBAHN_SOURCE);
      expect(first.cached).toBe(false);
      expect(first.data).toEqual({
        mode: "roads",
        totalCount: 9,
        returnedCount: 9,
        roads: ["A1", "A2", "A3", "A9", "A10", "A64a", "A99", "A99a", "A100"],
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(86_399_000);
      const filtered = parseToolPayload<{
        cached: boolean;
        data: {
          mode: string;
          query: string;
          totalCount: number;
          returnedCount: number;
          roads: string[];
        };
      }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { query: "a99" } }),
      );
      expect(filtered.cached).toBe(true);
      expect(filtered.data).toEqual({
        mode: "roads",
        query: "a99",
        totalCount: 2,
        returnedCount: 2,
        roads: ["A99", "A99a"],
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const refreshed = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: {} }),
      );
      expect(refreshed.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("normalizes lowercase, spaced, hyphenated, underscored, and feeder-suffix roadId inputs", async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        requestedUrls.push(String(input));
        return Promise.resolve(jsonResponse({ closure: [] }));
      }),
    );

    const harness = await createAutobahnHarness();
    try {
      const cases: Array<[string, string]> = [
        ["a3", "A3"],
        ["a 3", "A3"],
        ["A-9", "A9"],
        [" a_100 ", "A100"],
        ["a 99 A", "A99a"],
      ];
      for (const [rawRoadId, expectedRoadId] of cases) {
        const res = parseToolPayload<{ data: { roadId: string } }>(
          await harness.client.callTool({
            name: "de_autobahn_status",
            arguments: { roadId: rawRoadId, services: ["closure"] },
          }),
        );
        expect(res.data.roadId).toBe(expectedRoadId);
      }
      expect(requestedUrls).toEqual([
        `${AUTOBAHN_API_BASE_URL}/A3/services/closure`,
        `${AUTOBAHN_API_BASE_URL}/A9/services/closure`,
        `${AUTOBAHN_API_BASE_URL}/A100/services/closure`,
        `${AUTOBAHN_API_BASE_URL}/A99a/services/closure`,
      ]);
    } finally {
      await harness.close();
    }
  });

  it("fetches default services in parallel, deduplicates services, normalizes coordinates/isBlocked/descriptions, and strips bulky raw fields", async () => {
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "a 3" },
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const payload = parseToolPayload<{
        source: string;
        cached: boolean;
        data: {
          mode: string;
          roadId: string;
          services: string[];
          totalCount: number;
          returnedCount: number;
          degradedServices: unknown[];
          items: Array<Record<string, unknown>>;
        };
      }>(result);
      expect(payload.source).toBe(AUTOBAHN_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data.mode).toBe("status");
      expect(payload.data.roadId).toBe("A3");
      expect(payload.data.services).toEqual(["closure", "warning", "roadworks"]);
      expect(payload.data.totalCount).toBe(8);
      expect(payload.data.returnedCount).toBe(8);
      expect(payload.data.degradedServices).toEqual([]);

      // Active blocked closure ranked first; geometry/extent/footer stripped
      expect(payload.data.items[0]).toEqual({
        id: "closure-active-002",
        service: "closure",
        title: "A3 Vollsperrung AK Kaiserberg",
        subtitle: "Oberhausen -> Köln",
        description:
          "Beginn: 17.12.26 um 06:00 Uhr\nVollsperrung zwischen AK Kaiserberg und AS Duisburg-Wedau.",
        coordinates: { lat: 51.44426, lon: 6.79971 },
        isBlocked: true,
        future: false,
        startTimestamp: "2026-12-17T06:00:00+01:00",
        displayType: "CLOSURE",
      });
      expect(payload.data.items[1]?.coordinates).toEqual({ lat: 51.53526, lon: 6.82904 });
      expect(payload.data.items[2]).toMatchObject({ id: "closure-future-001", future: true });

      // Warning: point fallback + inline HTML/entity cleanup + (0,0) -> null
      expect(payload.data.items[3]).toMatchObject({
        id: "warn-001",
        coordinates: { lat: 50.0523, lon: 8.5701 },
        description:
          "Stau – Reisezeitverlust: 25 Minuten\nLänge: 6 km\nVerkehr stockt bei Temperaturen < 4 °C.",
      });
      expect(payload.data.items[4]).toMatchObject({ id: "warn-002", coordinates: null });

      // Long roadworks description bounded cleanly <= 450 chars
      const longRw = payload.data.items.find((item) => item.id === "rw-active-002");
      expect(typeof longRw?.description).toBe("string");
      expect((longRw?.description as string).length).toBeLessThanOrEqual(450);
      expect((longRw?.description as string).endsWith("…")).toBe(true);

      // Duplicate services are deduplicated before fetching
      fetchMock.mockClear();
      const deduped = parseToolPayload<{ data: { services: string[] } }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["closure", "closure"] },
        }),
      );
      expect(deduped.data.services).toEqual(["closure"]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("filters case-insensitively by query, ranks active before future, and enforces limitPerService independently per service", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const limited = parseToolPayload<{
        data: {
          serviceCounts: Array<{ service: string; totalCount: number; returnedCount: number }>;
          totalCount: number;
          returnedCount: number;
          items: Array<{ id: string; service: string }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", limitPerService: 1 },
        }),
      );
      expect(limited.data.totalCount).toBe(8);
      expect(limited.data.returnedCount).toBe(3);
      expect(limited.data.serviceCounts).toEqual([
        { service: "closure", totalCount: 3, returnedCount: 1 },
        { service: "warning", totalCount: 2, returnedCount: 1 },
        { service: "roadworks", totalCount: 3, returnedCount: 1 },
      ]);
      expect(limited.data.items.map((item) => item.id)).toEqual([
        "closure-active-002",
        "warn-001",
        "rw-active-002",
      ]);

      const queried = parseToolPayload<{
        data: {
          query: string;
          totalCount: number;
          returnedCount: number;
          items: Array<{ id: string }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", query: "frankfurt" },
        }),
      );
      expect(queried.data.query).toBe("frankfurt");
      expect(queried.data.totalCount).toBe(3);
      expect(queried.data.items.map((item) => item.id)).toEqual([
        "closure-future-001",
        "warn-001",
        "rw-active-002",
      ]);
    } finally {
      await harness.close();
    }
  });

  it("enforces distinct per-service cache TTLs (120s for closure/warning vs 300s for roadworks)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T08:00:00.000Z"));
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      const first = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } }),
      );
      expect(first.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // Advance 150s: 2-minute closure/warning expire; 5-minute roadworks stays cached
      vi.advanceTimersByTime(150_000);
      fetchMock.mockClear();
      const mid = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } }),
      );
      expect(mid.cached).toBe(false);
      expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname).sort()).toEqual([
        "/o/autobahn/A3/services/closure",
        "/o/autobahn/A3/services/warning",
      ]);

      // Immediate repeat: all 3 services are now warm -> cached: true
      fetchMock.mockClear();
      const warm = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } }),
      );
      expect(warm.cached).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();

      // Advance another 160s (total 310s): roadworks also expires
      vi.advanceTimersByTime(160_000);
      fetchMock.mockClear();
      await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      await harness.close();
    }
  });

  it("degrades gracefully when a subset of services fail and returns structured isError when all services or road discovery fail", async () => {
    const closureFixture = loadJsonFixture("mobility-energy/autobahn-a3-closure.json");
    const roadworksFixture = loadJsonFixture("mobility-energy/autobahn-a3-roadworks.json");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/o/autobahn/A3/services/closure") {
          return Promise.resolve(jsonResponse(closureFixture));
        }
        if (pathname === "/o/autobahn/A3/services/warning") {
          return Promise.resolve(jsonResponse({ error: "unexpected" }));
        }
        if (pathname === "/o/autobahn/A3/services/roadworks") {
          return Promise.resolve(jsonResponse(roadworksFixture));
        }
        if (pathname === "/o/autobahn/A999/services/closure") {
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        }
        return Promise.resolve(new Response("Service Unavailable", { status: 503 }));
      }),
    );

    const harness = await createAutobahnHarness();
    try {
      const partial = parseToolPayload<{
        cached: boolean;
        data: {
          totalCount: number;
          degradedServices: Array<{ service: string; code: string; message: string }>;
        };
      }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } }),
      );
      expect(partial.cached).toBe(false);
      expect(partial.data.totalCount).toBe(6);
      expect(partial.data.degradedServices).toHaveLength(1);
      expect(partial.data.degradedServices[0]).toMatchObject({
        service: "warning",
        code: "UPSTREAM_SCHEMA_ERROR",
      });

      // Repeat call: surviving services hit cache while warning still fails -> cached stays false
      const repeatPartial = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } }),
      );
      expect(repeatPartial.cached).toBe(false);

      // All requested services failing with 404 returns structured isError with road-list hint
      const unknownRoad = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A999", services: ["closure"] },
      });
      expect(unknownRoad.isError).toBe(true);
      const err404 = parseToolPayload<{ error: { code: string; status: number; message: string } }>(
        unknownRoad,
      );
      expect(err404.error).toMatchObject({ code: "UPSTREAM_CLIENT_ERROR", status: 404 });
      expect(err404.error.message).toContain("omit roadId");

      const roadsFail = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: {},
      });
      expect(roadsFail.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(roadsFail).error.code).toBe(
        "UPSTREAM_SERVER_ERROR",
      );
    } finally {
      await harness.close();
    }
  });

  it("returns calm empty results for unmatched queries and rejects invalid inputs pre-network with zero fetches", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      for (const badArgs of [
        { roadId: "   " },
        { roadId: "B27" },
        { roadId: "A0" },
        { roadId: "A03" },
        { roadId: "3" },
        { roadId: "A1000" },
        { roadId: "A3", services: [] },
        { roadId: "A3", services: ["unknown"] },
        { roadId: "A3", query: "   " },
        { roadId: "A3", limitPerService: 0 },
        { roadId: "A3", limitPerService: 51 },
      ]) {
        const direct = await autobahnStatusTool.execute(badArgs, harness.ctx);
        expect(direct.isError).toBe(true);
        expect(parseToolPayload<{ error: { code: string } }>(direct).error.code).toBe(
          "INVALID_INPUT",
        );
      }
      const viaClient = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "B27" },
      });
      expect(viaClient.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(viaClient).error.code).toBe(
        "INVALID_INPUT",
      );
      expect(fetchMock).not.toHaveBeenCalled();

      // Empty {} upstream response returns normal non-error empty result
      const calm = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A3", services: ["closure"] },
      });
      expect(calm.isError).toBeUndefined();
      expect(parseToolPayload<{ data: Record<string, unknown> }>(calm).data).toMatchObject({
        totalCount: 0,
        returnedCount: 0,
        items: [],
        degradedServices: [],
      });
    } finally {
      await harness.close();
    }
  });
});
