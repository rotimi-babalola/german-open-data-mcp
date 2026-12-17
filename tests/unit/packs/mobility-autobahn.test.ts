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
    "/o/autobahn/A3/services/webcam": loadJsonFixture("mobility-energy/autobahn-a3-webcam.json"),
    "/o/autobahn/A3/services/parking_lorry": loadJsonFixture(
      "mobility-energy/autobahn-a3-parking-lorry.json",
    ),
    "/o/autobahn/A3/services/electric_charging_station": loadJsonFixture(
      "mobility-energy/autobahn-a3-electric-charging.json",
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
      expect(props?.services?.items?.enum).toEqual([
        "roadworks",
        "closure",
        "warning",
        "webcam",
        "parking",
        "ev_charging",
      ]);
    } finally {
      await harness.close();
    }
  });

  it("lists, trims, deduplicates, and numerically sorts Autobahn IDs when roadId is omitted", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        source: string;
        cached: boolean;
        data: { mode: string; totalCount: number; returnedCount: number; roads: string[] };
      }>(await harness.client.callTool({ name: "de_autobahn_status", arguments: {} }));

      expect(payload.source).toBe(AUTOBAHN_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        mode: "roads",
        totalCount: 9,
        returnedCount: 9,
        roads: ["A1", "A2", "A3", "A9", "A10", "A64a", "A99", "A99a", "A100"],
      });
    } finally {
      await harness.close();
    }
  });

  it("filters road-list results by query and caches the road directory for 24 hours", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T08:00:00.000Z"));
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      await harness.client.callTool({ name: "de_autobahn_status", arguments: {} });
      vi.advanceTimersByTime(86_399_000);
      const filtered = parseToolPayload<{
        cached: boolean;
        data: { query: string; totalCount: number; returnedCount: number; roads: string[] };
      }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { query: "a99" } }),
      );
      expect(filtered.cached).toBe(true);
      expect(filtered.data).toMatchObject({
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

  it("normalizes lowercase, spaced, hyphenated, underscored, and A99a feeder roadId inputs", async () => {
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
        ["a 99A", "A99a"],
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

  it("fetches default disruption services in parallel, deduplicates services, and normalizes items cleanly", async () => {
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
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
      }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "a 3" } }),
      );

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(payload.source).toBe(AUTOBAHN_SOURCE);
      expect(payload.data.services).toEqual(["closure", "warning", "roadworks"]);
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
      expect(
        payload.data.items.find((item) => item.id === "closure-active-003")?.coordinates,
      ).toEqual({ lat: 51.53526, lon: 6.82904 });
      expect(payload.data.items.find((item) => item.id === "warn-001")).toMatchObject({
        id: "warn-001",
        coordinates: { lat: 50.0523, lon: 8.5701 },
        description:
          "Stau – Reisezeitverlust: 25 Minuten\nLänge: 6 km\nVerkehr stockt bei Temperaturen < 4 °C.",
      });
      expect(payload.data.items.find((item) => item.id === "warn-002")).toMatchObject({
        id: "warn-002",
        coordinates: null,
      });

      const longRw = payload.data.items.find((item) => item.id === "rw-active-002");
      expect((longRw?.description as string).length).toBeLessThanOrEqual(450);
      expect((longRw?.description as string).endsWith("…")).toBe(true);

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

  it("handles lon,lat point fallback and rejects out-of-corridor points (even within global WGS84 bounds) as null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          warning: [
            { identifier: "pt-lon-lat", title: "Lon/Lat", point: "8.6821,50.1109" },
            { identifier: "pt-oob-lat", title: "Out of range", point: "50,120" },
            { identifier: "pt-oob-wgs84", title: "Out of corridor", point: "50,30" },
            {
              identifier: "pt-deg",
              title: "Entity test",
              description: ["Glätte bei 4&nbsp;&deg;C &bdquo;Achtung&ldquo;"],
            },
          ],
        }),
      ),
    );
    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        data: { items: Array<{ id: string; coordinates: unknown; description?: string }> };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["warning"] },
        }),
      );
      expect(payload.data.items).toEqual([
        expect.objectContaining({ id: "pt-lon-lat", coordinates: { lat: 50.1109, lon: 8.6821 } }),
        expect.objectContaining({ id: "pt-oob-lat", coordinates: null }),
        expect.objectContaining({ id: "pt-oob-wgs84", coordinates: null }),
        expect.objectContaining({ id: "pt-deg", description: "Glätte bei 4 °C „Achtung“" }),
      ]);
    } finally {
      await harness.close();
    }
  });

  it("ranks active/blocked items before future items and enforces limitPerService per service", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const limited = parseToolPayload<{
        data: {
          serviceCounts: Array<{ service: string; totalCount: number; returnedCount: number }>;
          totalCount: number;
          returnedCount: number;
          items: Array<{ id: string }>;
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
    } finally {
      await harness.close();
    }
  });

  it("filters motorway items case-insensitively by query and returns calm empty results on zero matches", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const queried = parseToolPayload<{
        data: { query: string; totalCount: number; items: Array<{ id: string }> };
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

      const unmatched = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A3", query: "unmatched-corridor-xyz" },
      });
      expect(unmatched.isError).toBeUndefined();
      expect(parseToolPayload<{ data: Record<string, unknown> }>(unmatched).data).toMatchObject({
        totalCount: 0,
        returnedCount: 0,
        items: [],
        degradedServices: [],
      });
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
      expect(
        parseToolPayload<{ cached: boolean }>(
          await harness.client.callTool({
            name: "de_autobahn_status",
            arguments: { roadId: "A3" },
          }),
        ).cached,
      ).toBe(false);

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

      fetchMock.mockClear();
      expect(
        parseToolPayload<{ cached: boolean }>(
          await harness.client.callTool({
            name: "de_autobahn_status",
            arguments: { roadId: "A3" },
          }),
        ).cached,
      ).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(160_000);
      fetchMock.mockClear();
      await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      await harness.close();
    }
  });

  it("populates degradedServices and keeps cached false when a subset of services fails", async () => {
    const closureFixture = loadJsonFixture("mobility-energy/autobahn-a3-closure.json");
    const roadworksFixture = loadJsonFixture("mobility-energy/autobahn-a3-roadworks.json");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/o/autobahn/A3/services/closure") {
          return Promise.resolve(jsonResponse(closureFixture));
        }
        if (pathname === "/o/autobahn/A3/services/roadworks") {
          return Promise.resolve(jsonResponse(roadworksFixture));
        }
        return Promise.resolve(jsonResponse({ error: "unexpected" }));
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
      expect(partial.data.degradedServices).toEqual([
        expect.objectContaining({ service: "warning", code: "UPSTREAM_SCHEMA_ERROR" }),
      ]);

      const repeat = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({ name: "de_autobahn_status", arguments: { roadId: "A3" } }),
      );
      expect(repeat.cached).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it("returns structured isError with an omit-roadId hint when all services fail (including mixed 503 + 404) or road discovery fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/o/autobahn/A999/services/warning") {
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        }
        return Promise.resolve(new Response("Service Unavailable", { status: 503 }));
      }),
    );

    const harness = await createAutobahnHarness();
    try {
      const unknownRoad = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A999", services: ["closure", "warning"] },
      });
      expect(unknownRoad.isError).toBe(true);
      const err404 = parseToolPayload<{ error: { code: string; status: number; hint: string } }>(
        unknownRoad,
      );
      expect(err404.error).toMatchObject({ code: "UPSTREAM_CLIENT_ERROR", status: 404 });
      expect(err404.error.hint).toContain("Omit roadId");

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

  it("rejects malformed roadId, empty/unknown services, blank query, and invalid limitPerService pre-network with zero fetches", async () => {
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
        { roadId: "A3_z" },
        { roadId: "A3", services: [] },
        { roadId: "A3", services: ["unknown"] },
        { roadId: "A3", query: "   " },
        { roadId: "A3", limitPerService: 0 },
        { roadId: "A3", limitPerService: 51 },
        { roadId: "A3", limitPerService: 1.5 },
      ]) {
        const res = await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: badArgs,
        });
        expect(res.isError).toBe(true);
      }
      const badRoad = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "B27" },
      });
      expect(parseToolPayload<{ error: { code: string } }>(badRoad).error.code).toBe(
        "INVALID_INPUT",
      );
      expect(fetchMock).not.toHaveBeenCalled();

      // Empty {} service envelope resolves as a calm empty result
      const calm = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A3", services: ["closure"] },
      });
      expect(calm.isError).toBeUndefined();
      expect(parseToolPayload<{ data: Record<string, unknown> }>(calm).data).toMatchObject({
        totalCount: 0,
        returnedCount: 0,
        items: [],
      });
    } finally {
      await harness.close();
    }
  });

  it("maps parking and ev_charging aliases to upstream slugs while keeping canonical public service names", async () => {
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        data: {
          services: string[];
          serviceCounts: Array<{ service: string; totalCount: number; returnedCount: number }>;
          items: Array<{ id: string; service: string }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["webcam", "parking", "ev_charging"] },
        }),
      );

      expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname).sort()).toEqual([
        "/o/autobahn/A3/services/electric_charging_station",
        "/o/autobahn/A3/services/parking_lorry",
        "/o/autobahn/A3/services/webcam",
      ]);
      expect(payload.data.services).toEqual(["webcam", "parking", "ev_charging"]);
      expect(payload.data.serviceCounts).toEqual([
        { service: "webcam", totalCount: 2, returnedCount: 2 },
        { service: "parking", totalCount: 2, returnedCount: 2 },
        { service: "ev_charging", totalCount: 3, returnedCount: 3 },
      ]);
      expect(new Set(payload.data.items.map((item) => item.service))).toEqual(
        new Set(["webcam", "parking", "ev_charging"]),
      );
    } finally {
      await harness.close();
    }
  });

  it("normalizes webcam metadata and omits blank operator or link fields", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        data: { items: Array<Record<string, unknown>> };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["webcam"] },
        }),
      );

      expect(payload.data.items[0]).toMatchObject({
        id: "cam-a3-frankfurt-01",
        service: "webcam",
        title: "A3 Frankfurter Kreuz",
        operator: "Hessen Mobil",
        imageUrl: "https://verkehr.autobahn.de/webcam/a3-frankfurt.jpg",
        linkUrl: "https://verkehr.autobahn.de/webcam/a3-frankfurt",
        coordinates: { lat: 50.0523, lon: 8.5701 },
      });
      expect(payload.data.items[1]).toMatchObject({ id: "cam-a3-koeln-02", service: "webcam" });
      expect(payload.data.items[1]).not.toHaveProperty("operator");
      expect(payload.data.items[1]).not.toHaveProperty("linkUrl");
    } finally {
      await harness.close();
    }
  });

  it("omits non-HTTP webcam URLs while preserving valid http/https links", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          webcam: [
            {
              identifier: "cam-unsafe",
              title: "A3 Unsafe Link Test",
              imageurl: "javascript:alert(1)",
              linkurl: "-",
            },
          ],
        }),
      ),
    );
    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        data: { items: Array<Record<string, unknown>> };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["webcam"] },
        }),
      );
      expect(payload.data.items[0]).not.toHaveProperty("imageUrl");
      expect(payload.data.items[0]).not.toHaveProperty("linkUrl");
    } finally {
      await harness.close();
    }
  });

  it("extracts deduplicated parking features, strips raw icon objects, and matches features via query", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const allParking = parseToolPayload<{
        data: { items: Array<Record<string, unknown>> };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["parking"] },
        }),
      );
      expect(allParking.data.items[0]).toMatchObject({
        id: "DE-NW-000090",
        service: "parking",
        features: ["Raststätte/Restaurant", "Mülleimer"],
        coordinates: { lat: 51.897773, lon: 6.165202 },
      });
      expect(allParking.data.items[0]).not.toHaveProperty("lorryParkingFeatureIcons");

      const showerParking = parseToolPayload<{
        data: { totalCount: number; items: Array<{ id: string }> };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["parking"], query: "dusche" },
        }),
      );
      expect(showerParking.data.totalCount).toBe(1);
      expect(showerParking.data.items.map((item) => item.id)).toEqual(["DE-RP-000019"]);
    } finally {
      await harness.close();
    }
  });

  it("normalizes EV charging mixed coordinates, lon,lat point fallback, and multi-line descriptions", async () => {
    vi.stubGlobal("fetch", createA3FixturesMock());
    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        data: { items: Array<Record<string, unknown>> };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["ev_charging"] },
        }),
      );

      expect(payload.data.items[0]).toMatchObject({
        id: "30256",
        service: "ev_charging",
        coordinates: { lat: 50.675099, lon: 7.296315 },
        description:
          "A3 | Arnheim | Logebachtal (Ost)\n4 Ladepunkte\nDC Kupplung Combo (CCS)\n200+kW\nLadesäulenbetreiber: Autostrom plus GmbH",
      });
      expect(payload.data.items[1]).toMatchObject({
        id: "RUxFQ1RSSUNfQ0hBUkdJTkdfU1RBVElPTl9fMTM5MjM=",
        service: "ev_charging",
        coordinates: { lat: 51.326157, lon: 6.891473 },
      });
      expect(payload.data.items[2]).toMatchObject({
        id: "ev-point-fallback-003",
        service: "ev_charging",
        coordinates: { lat: 50.055283, lon: 8.897487 },
        description: "Ladepunkt 1: AC Steckdose Typ 2, 22 kW",
      });
    } finally {
      await harness.close();
    }
  });

  it("caches webcam for 120s and parking/ev_charging for 300s independently", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T08:00:00.000Z"));
    const fetchMock = createA3FixturesMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createAutobahnHarness();
    try {
      await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A3", services: ["webcam", "parking", "ev_charging"] },
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      vi.advanceTimersByTime(150_000);
      fetchMock.mockClear();
      const mid = parseToolPayload<{ cached: boolean }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["webcam", "parking", "ev_charging"] },
        }),
      );
      expect(mid.cached).toBe(false);
      expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
        "/o/autobahn/A3/services/webcam",
      ]);

      vi.advanceTimersByTime(160_000);
      fetchMock.mockClear();
      await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { roadId: "A3", services: ["webcam", "parking", "ev_charging"] },
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      await harness.close();
    }
  });

  it("reports canonical public service names in degradedServices when parking or ev_charging fails", async () => {
    const webcamFixture = loadJsonFixture("mobility-energy/autobahn-a3-webcam.json");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/o/autobahn/A3/services/webcam") {
          return Promise.resolve(jsonResponse(webcamFixture));
        }
        return Promise.resolve(new Response("Service Unavailable", { status: 503 }));
      }),
    );

    const harness = await createAutobahnHarness();
    try {
      const payload = parseToolPayload<{
        cached: boolean;
        data: {
          returnedCount: number;
          degradedServices: Array<{ service: string; code: string }>;
        };
      }>(
        await harness.client.callTool({
          name: "de_autobahn_status",
          arguments: { roadId: "A3", services: ["webcam", "parking", "ev_charging"] },
        }),
      );
      expect(payload.cached).toBe(false);
      expect(payload.data.returnedCount).toBe(2);
      expect(payload.data.degradedServices).toEqual([
        expect.objectContaining({ service: "parking", code: "UPSTREAM_SERVER_ERROR" }),
        expect.objectContaining({ service: "ev_charging", code: "UPSTREAM_SERVER_ERROR" }),
      ]);
    } finally {
      await harness.close();
    }
  });

  it("truncates oversized six-service responses fairly across services with reconciled counts", async () => {
    const makeItems = (prefix: string) =>
      Array.from({ length: 50 }, (_, idx) => ({
        identifier: `${prefix}-${idx + 1}`,
        title: `A3 ${prefix} Meldung Nummer ${idx + 1} zwischen Frankfurt und Köln`,
        subtitle: `Richtung Oberhausen Abschnitt ${idx + 1}`,
        coordinate: { lat: 50.1 + idx * 0.01, long: 8.5 + idx * 0.01 },
        description: [`Ausführliche Beschreibung ${idx + 1}: ${"Hinweis ".repeat(20)}`],
      }));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const segment = new URL(String(input)).pathname.split("/").pop() ?? "";
        return Promise.resolve(jsonResponse({ [segment]: makeItems(segment) }));
      }),
    );

    const harness = await createAutobahnHarness();
    try {
      const res = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: {
          roadId: "A3",
          services: ["closure", "warning", "roadworks", "webcam", "parking", "ev_charging"],
          limitPerService: 50,
        },
      });
      expect(res.isError).toBeUndefined();
      const rawText = (res.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(rawText.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);
      const parsed = parseToolPayload<{
        truncated?: boolean;
        data: {
          totalCount: number;
          returnedCount: number;
          serviceCounts: Array<{ service: string; totalCount: number; returnedCount: number }>;
          items: Array<{ service: string }>;
        };
      }>(res);
      expect(parsed.truncated).toBe(true);
      expect(parsed.data.totalCount).toBe(300);
      expect(parsed.data.returnedCount).toBe(parsed.data.items.length);
      expect(new Set(parsed.data.items.map((item) => item.service)).size).toBe(6);
      for (const entry of parsed.data.serviceCounts) {
        const actual = parsed.data.items.filter((item) => item.service === entry.service).length;
        expect(entry.returnedCount).toBe(actual);
        expect(entry.returnedCount).toBeGreaterThan(0);
      }
    } finally {
      await harness.close();
    }
  });
});
