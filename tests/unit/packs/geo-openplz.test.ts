import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  BUNDESLAENDER,
  BUNDESLAND_CODES,
  BundeslandCode,
  resolveBundeslandCodeFromAgsKey,
  resolveBundeslandCodeFromName,
} from "../../../src/packs/geo-calendar/bundesland.js";
import { lookupPostcodeTool } from "../../../src/packs/geo-calendar/openplz.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

function createOpenPlzHarness(options?: { omitHttp?: boolean }) {
  return createToolTestHarness({
    packId: "geo",
    tools: [lookupPostcodeTool],
    serverName: "test-openplz",
    ...(options?.omitHttp !== undefined ? { omitHttp: options.omitHttp } : {}),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("BundeslandCode & 16-state metadata catalog", () => {
  it("validates all 16 ISO 3166-2:DE federal state codes and rejects invalid values", () => {
    expect(BUNDESLAND_CODES).toHaveLength(16);
    expect([...BUNDESLAND_CODES]).toEqual([
      "BW",
      "BY",
      "BE",
      "BB",
      "HB",
      "HH",
      "HE",
      "MV",
      "NI",
      "NW",
      "RP",
      "SL",
      "SN",
      "ST",
      "SH",
      "TH",
    ]);

    for (const code of BUNDESLAND_CODES) {
      expect(BundeslandCode.parse(code)).toBe(code);
    }

    expect(() => BundeslandCode.parse("DE")).toThrow();
    expect(() => BundeslandCode.parse("by")).toThrow();
    expect(() => BundeslandCode.parse("")).toThrow();
  });

  it("maps all 16 states to exact German/English names, 2-digit AGS keys (01..16), and mehr-schulferien slugs", () => {
    const expectedAllStates = [
      {
        code: "BW",
        nameDe: "Baden-Württemberg",
        nameEn: "Baden-Württemberg",
        agsKey: "08",
        schulferienSlug: "baden-wuerttemberg",
      },
      {
        code: "BY",
        nameDe: "Bayern",
        nameEn: "Bavaria",
        agsKey: "09",
        schulferienSlug: "bayern",
      },
      {
        code: "BE",
        nameDe: "Berlin",
        nameEn: "Berlin",
        agsKey: "11",
        schulferienSlug: "berlin",
      },
      {
        code: "BB",
        nameDe: "Brandenburg",
        nameEn: "Brandenburg",
        agsKey: "12",
        schulferienSlug: "brandenburg",
      },
      {
        code: "HB",
        nameDe: "Bremen",
        nameEn: "Bremen",
        agsKey: "04",
        schulferienSlug: "bremen",
      },
      {
        code: "HH",
        nameDe: "Hamburg",
        nameEn: "Hamburg",
        agsKey: "02",
        schulferienSlug: "hamburg",
      },
      {
        code: "HE",
        nameDe: "Hessen",
        nameEn: "Hesse",
        agsKey: "06",
        schulferienSlug: "hessen",
      },
      {
        code: "MV",
        nameDe: "Mecklenburg-Vorpommern",
        nameEn: "Mecklenburg-Western Pomerania",
        agsKey: "13",
        schulferienSlug: "mecklenburg-vorpommern",
      },
      {
        code: "NI",
        nameDe: "Niedersachsen",
        nameEn: "Lower Saxony",
        agsKey: "03",
        schulferienSlug: "niedersachsen",
      },
      {
        code: "NW",
        nameDe: "Nordrhein-Westfalen",
        nameEn: "North Rhine-Westphalia",
        agsKey: "05",
        schulferienSlug: "nordrhein-westfalen",
      },
      {
        code: "RP",
        nameDe: "Rheinland-Pfalz",
        nameEn: "Rhineland-Palatinate",
        agsKey: "07",
        schulferienSlug: "rheinland-pfalz",
      },
      {
        code: "SL",
        nameDe: "Saarland",
        nameEn: "Saarland",
        agsKey: "10",
        schulferienSlug: "saarland",
      },
      {
        code: "SN",
        nameDe: "Sachsen",
        nameEn: "Saxony",
        agsKey: "14",
        schulferienSlug: "sachsen",
      },
      {
        code: "ST",
        nameDe: "Sachsen-Anhalt",
        nameEn: "Saxony-Anhalt",
        agsKey: "15",
        schulferienSlug: "sachsen-anhalt",
      },
      {
        code: "SH",
        nameDe: "Schleswig-Holstein",
        nameEn: "Schleswig-Holstein",
        agsKey: "01",
        schulferienSlug: "schleswig-holstein",
      },
      {
        code: "TH",
        nameDe: "Thüringen",
        nameEn: "Thuringia",
        agsKey: "16",
        schulferienSlug: "thueringen",
      },
    ] as const;

    const entries = BUNDESLAND_CODES.map((code) => BUNDESLAENDER[code]);
    expect(entries).toEqual(expectedAllStates);

    for (const expected of expectedAllStates) {
      expect(BUNDESLAENDER[expected.code]).toEqual(expected);
      expect(resolveBundeslandCodeFromAgsKey(expected.agsKey)).toBe(expected.code);
      expect(resolveBundeslandCodeFromName(expected.nameDe)).toBe(expected.code);
      expect(resolveBundeslandCodeFromName(expected.nameEn)).toBe(expected.code);
    }

    expect(entries.map((entry) => entry.agsKey).sort()).toEqual(
      Array.from({ length: 16 }, (_, idx) => String(idx + 1).padStart(2, "0")),
    );
  });

  it("reverse-resolves BundeslandCode from 2-digit AGS key and German/English state names case-insensitively", () => {
    expect(resolveBundeslandCodeFromAgsKey("01")).toBe("SH");
    expect(resolveBundeslandCodeFromAgsKey("05")).toBe("NW");
    expect(resolveBundeslandCodeFromAgsKey("09")).toBe("BY");
    expect(resolveBundeslandCodeFromAgsKey("11")).toBe("BE");
    expect(resolveBundeslandCodeFromAgsKey(" 16 ")).toBe("TH");
    expect(resolveBundeslandCodeFromAgsKey("99")).toBeUndefined();
    expect(resolveBundeslandCodeFromAgsKey("")).toBeUndefined();

    expect(resolveBundeslandCodeFromName("Bayern")).toBe("BY");
    expect(resolveBundeslandCodeFromName("bavaria")).toBe("BY");
    expect(resolveBundeslandCodeFromName("  North Rhine-Westphalia ")).toBe("NW");
    expect(resolveBundeslandCodeFromName("THÜRINGEN")).toBe("TH");
    expect(resolveBundeslandCodeFromName("Unknown State")).toBeUndefined();
    expect(resolveBundeslandCodeFromName("   ")).toBeUndefined();
  });
});

describe("de_lookup_postcode via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_lookup_postcode with read-only MCP annotations", async () => {
    const harness = await createOpenPlzHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_lookup_postcode");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
    } finally {
      await harness.close();
    }
  });

  it("queries /de/Localities for exact 5-digit postcodes and normalizes city-states with null district", async () => {
    const berlinFixture = loadJsonFixture("geo-calendar/openplz-localities-berlin.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "10115" },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://openplzapi.org/de/Localities");
      expect(calledUrl.searchParams.get("postalCode")).toBe("10115");
      expect(calledUrl.searchParams.get("page")).toBe("1");
      expect(calledUrl.searchParams.get("pageSize")).toBe("15");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.source).toBe("openplzapi.org");
      expect(payload.cached).toBe(false);
      expect(typeof payload.retrievedAt).toBe("string");
      expect(payload.data).toEqual({
        count: 1,
        results: [
          {
            postalCode: "10115",
            locality: "Berlin",
            municipality: "Berlin, Stadt",
            district: null,
            federalState: { code: "BE", name: "Berlin" },
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("anchors 2–4 digit postcode prefixes, URL-encodes umlauts, respects limit, and handles omitted district", async () => {
    const munichFixture = loadJsonFixture("geo-calendar/openplz-localities-munich.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(munichFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "803", locality: "München", limit: 1 },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const rawUrl = String(fetchMock.mock.calls[0]?.[0]);
      const calledUrl = new URL(rawUrl);
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://openplzapi.org/de/Localities");
      expect(calledUrl.searchParams.get("postalCode")).toBe("^803");
      expect(calledUrl.searchParams.get("name")).toBe("München");
      expect(rawUrl).toContain("M%C3%BCnchen");
      expect(calledUrl.searchParams.get("pageSize")).toBe("1");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        count: 1,
        results: [
          {
            postalCode: "80331",
            locality: "München",
            municipality: "München, Landeshauptstadt",
            district: null,
            federalState: { code: "BY", name: "Bayern" },
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("routes to /de/Streets when street is supplied and includes normalized street and district", async () => {
    const streetsFixture = loadJsonFixture("geo-calendar/openplz-streets.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(streetsFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { street: "Torstraße", locality: "Berlin", postalCode: "101" },
      });

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe("https://openplzapi.org/de/Streets");
      expect(calledUrl.searchParams.get("name")).toBe("Torstraße");
      expect(calledUrl.searchParams.get("locality")).toBe("Berlin");
      expect(calledUrl.searchParams.get("postalCode")).toBe("^101");

      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        count: 2,
        results: [
          {
            postalCode: "10119",
            locality: "Berlin",
            municipality: "Berlin, Stadt",
            district: null,
            federalState: { code: "BE", name: "Berlin" },
            street: "Torstraße",
          },
          {
            postalCode: "50670",
            locality: "Köln",
            municipality: "Köln, Stadt",
            district: "Köln",
            federalState: { code: "NW", name: "Nordrhein-Westfalen" },
            street: "Torstraße",
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("falls back to state name lookup and handles null municipality cleanly", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse([
        {
          name: "CustomTown",
          postalCode: "99998",
          municipality: null,
          district: null,
          federalState: { key: "unknown-key", name: "Thüringen" },
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "99998" },
      });

      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload(
        result as { content: Array<{ type: string; text?: string }> },
      );
      expect(payload.data).toEqual({
        count: 1,
        results: [
          {
            postalCode: "99998",
            locality: "CustomTown",
            municipality: null,
            district: null,
            federalState: { code: "TH", name: "Thüringen" },
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("rejects calls with no filter fields or malformed filters before touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const emptyArgsResult = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: {},
      });

      expect(emptyArgsResult.isError).toBe(true);
      const payload = parseToolPayload(
        emptyArgsResult as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string; issues: Array<{ message: string }> } };
      expect(payload.source).toBe("openplzapi.org");
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.issues.length).toBeGreaterThan(0);

      const badPostalCodeResult = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "ABC12" },
      });
      expect(badPostalCodeResult.isError).toBe(true);
      expect(
        (badPostalCodeResult as { content: Array<{ type: string; text?: string }> }).content[0]
          ?.text,
      ).toContain("postalCode");

      const shortLocalityResult = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { locality: "B" },
      });
      expect(shortLocalityResult.isError).toBe(true);
      expect(
        (shortLocalityResult as { content: Array<{ type: string; text?: string }> }).content[0]
          ?.text,
      ).toContain("locality");

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("caches responses for 24 hours (86400s) and re-fetches after TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));

    const berlinFixture = loadJsonFixture("geo-calendar/openplz-localities-berlin.json");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(berlinFixture))
      .mockResolvedValueOnce(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const first = parseToolPayload(
        (await harness.client.callTool({
          name: "de_lookup_postcode",
          arguments: { postalCode: "10115" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-12-13T12:00:00.000Z");

      vi.advanceTimersByTime(86_399_000);
      const second = parseToolPayload(
        (await harness.client.callTool({
          name: "de_lookup_postcode",
          arguments: { postalCode: "10115" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(second.cached).toBe(true);
      expect(second.retrievedAt).toBe("2026-12-13T12:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const third = parseToolPayload(
        (await harness.client.callTool({
          name: "de_lookup_postcode",
          arguments: { postalCode: "10115" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      expect(third.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("returns a normal empty result when OpenPLZ returns [] and converts upstream 4xx, 5xx, and schema errors cleanly", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse({ title: "Bad Request" }, 400))
      .mockResolvedValueOnce(jsonResponse({ title: "Internal Error" }, 500))
      .mockResolvedValueOnce(jsonResponse({ unexpected: "object-not-array" }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness();
    try {
      const emptyCall = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "99999" },
      });
      expect(emptyCall.isError).toBeUndefined();
      const emptyPayload = parseToolPayload(
        emptyCall as { content: Array<{ type: string; text?: string }> },
      );
      expect(emptyPayload.data).toEqual({ count: 0, results: [] });

      const clientErrCall = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "10116" },
      });
      expect(clientErrCall.isError).toBe(true);
      const clientErrPayload = parseToolPayload(
        clientErrCall as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(clientErrPayload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
      expect(clientErrPayload.error.status).toBe(400);

      const serverErrCall = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "10117" },
      });
      expect(serverErrCall.isError).toBe(true);
      const serverErrPayload = parseToolPayload(
        serverErrCall as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string; status: number } };
      expect(serverErrPayload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(serverErrPayload.error.status).toBe(500);

      const schemaErrCall = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "10118" },
      });
      expect(schemaErrCall.isError).toBe(true);
      const schemaErrPayload = parseToolPayload(
        schemaErrCall as { content: Array<{ type: string; text?: string }> },
      ) as { error: { code: string } };
      expect(schemaErrPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
    } finally {
      await harness.close();
    }
  });

  it("reuses the registry default HttpClient cache across calls when options.http is omitted", async () => {
    const berlinFixture = loadJsonFixture("geo-calendar/openplz-localities-berlin.json");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(berlinFixture));
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createOpenPlzHarness({ omitHttp: true });
    try {
      const first = parseToolPayload(
        (await harness.client.callTool({
          name: "de_lookup_postcode",
          arguments: { postalCode: "10115" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      const second = parseToolPayload(
        (await harness.client.callTool({
          name: "de_lookup_postcode",
          arguments: { postalCode: "10115" },
        })) as { content: Array<{ type: string; text?: string }> },
      );

      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.close();
    }
  });
});
