import { afterEach, describe, expect, it, vi } from "vitest";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type ToolPack,
} from "../../../src/core/registry.js";
import {
  TRAVEL_ADVISORY_INDEX_URL,
  TRAVEL_ADVISORY_SOURCE,
  travelAdvisoryTool,
  weatherSafetyPack,
  type NormalizedTravelAdvisory,
} from "../../../src/packs/weather-safety/index.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

interface TravelAdvisoryEnvelope {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: NormalizedTravelAdvisory;
}

function createWeatherPackHarness(options?: {
  enabledPacks?: string;
  extraPacks?: readonly ToolPack[];
}) {
  return createToolTestHarness({
    packs: [weatherSafetyPack, ...(options?.extraPacks ?? [])],
    serverName: "test-weather-pack",
    ...(options?.enabledPacks !== undefined ? { enabledPacks: options.enabledPacks } : {}),
  });
}

function createTravelFetchMock(options?: {
  indexBody?: unknown;
  detailBodies?: Record<string, unknown>;
}) {
  const indexBody =
    options?.indexBody ?? loadJsonFixture("weather-safety/auswaertiges-amt-index.json");
  const detailBodies = options?.detailBodies ?? {
    "213032": loadJsonFixture("weather-safety/auswaertiges-amt-detail-jp.json"),
  };

  return vi.fn().mockImplementation((input: string | URL) => {
    const url = String(input);
    if (url === TRAVEL_ADVISORY_INDEX_URL) {
      return Promise.resolve(jsonResponse(indexBody));
    }
    for (const [contentId, body] of Object.entries(detailBodies)) {
      if (url === `${TRAVEL_ADVISORY_INDEX_URL}/${contentId}`) {
        return Promise.resolve(jsonResponse(body));
      }
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("weatherSafetyPack assembly & registration", () => {
  it("registers all 6 zero-key weather tools with read-only MCP annotations", async () => {
    const harness = await createWeatherPackHarness();
    try {
      expect(weatherSafetyPack.id).toBe("weather");
      expect(harness.summary.activePacks).toEqual(["weather"]);
      expect(harness.summary.registeredTools).toEqual([
        "de_weather",
        "de_official_warnings",
        "de_river_levels",
        "de_air_quality",
        "de_food_recalls",
        "de_travel_advisory",
      ]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "de_weather",
        "de_official_warnings",
        "de_river_levels",
        "de_air_quality",
        "de_food_recalls",
        "de_travel_advisory",
      ]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }
    } finally {
      await harness.close();
    }
  });

  it("skips all 6 weather tools cleanly when weather is disabled in enabledPacks", async () => {
    const geoStubPack: ToolPack = {
      id: "geo",
      description: "Stub geo pack for pack-gating test",
      tools: [
        defineTool({
          name: "de_stub_geo",
          pack: "geo",
          title: "Stub Geo",
          description: "Stub tool used to verify weather pack gating.",
          inputSchema: {},
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute() {
            return formatToolResult({ source: "stub", data: { ok: true } });
          },
        }),
      ],
    };

    const harness = await createWeatherPackHarness({
      enabledPacks: "geo",
      extraPacks: [geoStubPack],
    });
    try {
      expect(harness.summary.activePacks).toEqual(["geo"]);
      expect(harness.summary.skippedPacks).toEqual(["weather"]);
      expect(harness.summary.registeredTools).toEqual(["de_stub_geo"]);
      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
    } finally {
      await harness.close();
    }
  });
});

describe("de_travel_advisory via assembled weatherSafetyPack + McpServer + InMemoryTransport", () => {
  it("looks up a country by case-insensitive ISO-2 code without fetching details by default", async () => {
    const fetchMock = createTravelFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "jp" },
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const payload = parseToolPayload<TravelAdvisoryEnvelope>(result);
      expect(payload.source).toBe(TRAVEL_ADVISORY_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        contentId: "213032",
        countryCode: "JP",
        iso3CountryCode: "JPN",
        countryName: "Japan",
        title: "Japan: Reise- und Sicherheitshinweise",
        warning: false,
        partialWarning: true,
        situationWarning: false,
        situationPartWarning: false,
        lastModified: "2026-10-13T09:41:06.000Z",
        effective: "2026-07-07T13:30:00.000Z",
      });
    } finally {
      await harness.close();
    }
  });

  it("resolves ISO-3 country codes", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "FRA" },
      });
      expect(result.isError).toBeUndefined();
      expect(parseToolPayload<TravelAdvisoryEnvelope>(result).data.countryCode).toBe("FR");
    } finally {
      await harness.close();
    }
  });

  it("resolves German country names including umlaut/diacritic folding", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      const exact = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Frankreich" },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(exact).data.countryCode).toBe("FR");

      const folded = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Tuerkei" },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(folded).data.countryCode).toBe("TR");
    } finally {
      await harness.close();
    }
  });

  it("resolves English country names via Intl.DisplayNames and everyday German/English aliases", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      for (const [query, expected] of [
        ["France", "FR"],
        ["United States", "US"],
        ["USA", "US"],
        ["UK", "GB"],
        ["Großbritannien", "GB"],
        ["Grossbritannien", "GB"],
        ["Turkey", "TR"],
      ] as const) {
        const result = await harness.client.callTool({
          name: "de_travel_advisory",
          arguments: { country: query },
        });
        expect(result.isError).toBeUndefined();
        expect(parseToolPayload<TravelAdvisoryEnvelope>(result).data.countryCode).toBe(expected);
      }
    } finally {
      await harness.close();
    }
  });

  it("does not fall through to substring matching for 1- or 2-character unrecognized codes", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      // 'AI' appears inside 'Ukraine' and 'AP' inside 'Japan'; neither should silently match them
      for (const shortCode of ["AI", "AP", "UX", "J"]) {
        const result = await harness.client.callTool({
          name: "de_travel_advisory",
          arguments: { country: shortCode },
        });
        expect(result.isError).toBe(true);
        expect(parseToolPayload<{ error: { code: string } }>(result).error.code).toBe(
          "INVALID_INPUT",
        );
      }
    } finally {
      await harness.close();
    }
  });

  it("resolves a unique prefix/substring country match without matching generic advisory titles", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      const uniqueMatch = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Vereinigte St" },
      });
      expect(uniqueMatch.isError).toBeUndefined();
      expect(parseToolPayload<TravelAdvisoryEnvelope>(uniqueMatch).data.countryCode).toBe("US");

      const genericTitleWord = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Reise" },
      });
      expect(genericTitleWord.isError).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("handles uppercase CountryCode/CountryName variants and millisecond timestamps", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      const ua = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "UA" },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(ua).data).toMatchObject({
        countryCode: "UA",
        countryName: "Ukraine",
        warning: true,
        situationWarning: true,
      });

      const gb = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "GB" },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(gb).data.lastModified).toBe(
        "2026-12-15T15:53:20.000Z",
      );
    } finally {
      await harness.close();
    }
  });

  it("fetches /travelwarning/{contentId} when includeDetails is true and strips HTML into plain-text section summaries", async () => {
    const fetchMock = createTravelFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Japan", includeDetails: true },
      });
      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]?.[0])).toBe(`${TRAVEL_ADVISORY_INDEX_URL}/213032`);

      const payload = parseToolPayload<TravelAdvisoryEnvelope>(result);
      expect(payload.data.detailsTruncated).toBe(false);
      expect(payload.data.sections).toEqual([
        {
          heading: "Overview",
          summary: "Registrieren Sie sich in der Krisenvorsorgeliste.",
        },
        {
          heading: "Sicherheit - Teilreisewarnung",
          summary:
            "Kernkraftwerk Fukushima\n\nVor Reisen in die Sperrzone wird gewarnt.\n\n- Anweisungen der Behörden beachten\n- Aktuelle Meldungen prüfen",
        },
        {
          heading: "Natur und Klima",
          summary: "Erdbeben und Taifune treten regelmäßig auf.",
        },
        {
          heading: "Einreise und Zoll",
          summary: "Für deutsche Staatsangehörige gilt ein visumfreier Kurzaufenthalt bis 90 Tage.",
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("caps oversized detail documents cleanly within maxResponseChars and marks detailsTruncated", async () => {
    const hugeSectionsHtml = Array.from(
      { length: 12 },
      (_, idx) =>
        `<h2>Abschnitt ${idx + 1}</h2><p>${"Detaillierte Sicherheitshinweise für Reisende in dieser Region ohne Auslassung. ".repeat(35)}</p>`,
    ).join("");

    const hugeDetailFixture = {
      response: {
        "213032": {
          lastModified: 1791884466,
          effective: 1783431000,
          title: "Japan: Reise- und Sicherheitshinweise",
          countryCode: "JP",
          iso3CountryCode: "JPN",
          countryName: "Japan",
          warning: false,
          partialWarning: true,
          situationWarning: false,
          situationPartWarning: false,
          content: hugeSectionsHtml,
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      createTravelFetchMock({ detailBodies: { "213032": hugeDetailFixture } }),
    );

    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP", includeDetails: true },
      });
      expect(result.isError).toBeUndefined();
      const payload = parseToolPayload<TravelAdvisoryEnvelope>(result);
      expect(payload.data.detailsTruncated).toBe(true);
      expect(payload.data.sections?.length).toBeLessThanOrEqual(8);
      expect(JSON.stringify(payload).length).toBeLessThanOrEqual(
        harness.ctx.config.maxResponseChars,
      );
    } finally {
      await harness.close();
    }
  });

  it("caches both index and detail responses for 1 hour (3600s) and re-fetches after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00.000Z"));
    const fetchMock = createTravelFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherPackHarness();
    try {
      const first = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP", includeDetails: true },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(first).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(3599_000);
      const second = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Japan", includeDetails: true },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(second).cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(2_000);
      const third = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP", includeDetails: true },
      });
      expect(parseToolPayload<TravelAdvisoryEnvelope>(third).cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      await harness.close();
    }
  });

  it("returns candidate suggestions in isError when a country query is ambiguous", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      const ambiguous = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Kongo" },
      });
      expect(ambiguous.isError).toBe(true);
      const payload = parseToolPayload<{ error: { code: string; message: string } }>(ambiguous);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.message).toContain("CG");
      expect(payload.error.message).toContain("CD");
    } finally {
      await harness.close();
    }
  });

  it("returns actionable ISO-2 guidance in isError for an unknown country", async () => {
    vi.stubGlobal("fetch", createTravelFetchMock());
    const harness = await createWeatherPackHarness();
    try {
      const unknown = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "Atlantis" },
      });
      expect(unknown.isError).toBe(true);
      const payload = parseToolPayload<{ error: { code: string; message: string } }>(unknown);
      expect(payload.error.code).toBe("INVALID_INPUT");
      expect(payload.error.message).toContain("ISO-2");
    } finally {
      await harness.close();
    }
  });

  it("handles an empty/deactivated {} index response with UPSTREAM_SERVER_ERROR and does not cache it", async () => {
    const validIndex = loadJsonFixture("weather-safety/auswaertiges-amt-index.json");
    let calls = 0;
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      if (String(input) === TRAVEL_ADVISORY_INDEX_URL) {
        calls += 1;
        return Promise.resolve(jsonResponse(calls === 1 ? {} : validIndex));
      }
      return Promise.reject(new Error(`Unexpected URL: ${String(input)}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherPackHarness();
    try {
      const first = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP" },
      });
      expect(first.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(first).error.code).toBe(
        "UPSTREAM_SERVER_ERROR",
      );

      // Recovery on the next request proves {} was not poisoned into the 1-hour cache
      const second = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP" },
      });
      expect(second.isError).toBeUndefined();
      const payload = parseToolPayload<TravelAdvisoryEnvelope>(second);
      expect(payload.cached).toBe(false);
      expect(payload.data.countryCode).toBe("JP");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await harness.close();
    }
  });

  it("handles an empty/deactivated {} detail response with fallback advice and does not cache it", async () => {
    const validIndex = loadJsonFixture("weather-safety/auswaertiges-amt-index.json");
    const validDetail = loadJsonFixture("weather-safety/auswaertiges-amt-detail-jp.json");
    let detailCalls = 0;
    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = String(input);
      if (url === TRAVEL_ADVISORY_INDEX_URL) {
        return Promise.resolve(jsonResponse(validIndex));
      }
      if (url === `${TRAVEL_ADVISORY_INDEX_URL}/213032`) {
        detailCalls += 1;
        return Promise.resolve(jsonResponse(detailCalls === 1 ? {} : validDetail));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherPackHarness();
    try {
      const first = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP", includeDetails: true },
      });
      expect(first.isError).toBe(true);
      const firstPayload = parseToolPayload<{ error: { code: string; message: string } }>(first);
      expect(firstPayload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(firstPayload.error.message).toContain("includeDetails: false");

      const second = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP", includeDetails: true },
      });
      expect(second.isError).toBeUndefined();
      expect(
        parseToolPayload<TravelAdvisoryEnvelope>(second).data.sections?.length,
      ).toBeGreaterThan(0);
      expect(detailCalls).toBe(2);
    } finally {
      await harness.close();
    }
  });

  it("rejects a detail payload that omits the requested contentId instead of serving another country", async () => {
    vi.stubGlobal(
      "fetch",
      createTravelFetchMock({
        detailBodies: {
          "213032": {
            response: {
              "200466": {
                lastModified: 1797254623,
                effective: 0,
                title: "China: Reise- und Sicherheitshinweise",
                countryCode: "CN",
                countryName: "China",
                content: "<p>Wrong country document.</p>",
              },
            },
          },
        },
      }),
    );
    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP", includeDetails: true },
      });
      expect(result.isError).toBe(true);
      expect(parseToolPayload<{ error: { code: string } }>(result).error.code).toBe(
        "UPSTREAM_SERVER_ERROR",
      );
    } finally {
      await harness.close();
    }
  });

  it("normalizes zero timestamp sentinels to lastModified: null and omits effective", async () => {
    vi.stubGlobal(
      "fetch",
      createTravelFetchMock({
        indexBody: {
          response: {
            "213032": {
              lastModified: 0,
              effective: 0,
              title: "Japan: Reise- und Sicherheitshinweise",
              countryCode: "JP",
              countryName: "Japan",
            },
          },
        },
      }),
    );
    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP" },
      });
      expect(result.isError).toBeUndefined();
      const data = parseToolPayload<TravelAdvisoryEnvelope>(result).data;
      expect(data.lastModified).toBeNull();
      expect(data).not.toHaveProperty("effective");
    } finally {
      await harness.close();
    }
  });

  it("rejects blank country and invalid argument types with INVALID_INPUT before network calls", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const harness = await createWeatherPackHarness();
    try {
      for (const badArgs of [
        { country: "   " },
        { country: "" },
        { country: "JP", includeDetails: "yes" },
      ]) {
        const directResult = await travelAdvisoryTool.execute(badArgs, harness.ctx);
        expect(directResult.isError).toBe(true);
        expect(parseToolPayload<{ error: { code: string } }>(directResult).error.code).toBe(
          "INVALID_INPUT",
        );
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it("converts upstream 429 rate limits into structured UPSTREAM_RATE_LIMITED isError", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "45" } }),
        ),
    );
    const harness = await createWeatherPackHarness();
    try {
      const result = await harness.client.callTool({
        name: "de_travel_advisory",
        arguments: { country: "JP" },
      });
      expect(result.isError).toBe(true);
      const payload = parseToolPayload<{
        error: { code: string; retryAfterSeconds?: number };
      }>(result);
      expect(payload.error.code).toBe("UPSTREAM_RATE_LIMITED");
      expect(payload.error.retryAfterSeconds).toBe(45);
    } finally {
      await harness.close();
    }
  });

  it("converts upstream HTTP 4xx/5xx, timeout, and schema errors into structured isError responses", async () => {
    const scenarios: Array<[() => Promise<Response>, string]> = [
      [() => Promise.resolve(new Response("Not Found", { status: 404 })), "UPSTREAM_CLIENT_ERROR"],
      [
        () => Promise.resolve(new Response("Bad Gateway", { status: 502 })),
        "UPSTREAM_SERVER_ERROR",
      ],
      [
        () => {
          const err = new Error("Aborted due to timeout");
          err.name = "TimeoutError";
          return Promise.reject(err);
        },
        "UPSTREAM_TIMEOUT",
      ],
      [() => Promise.resolve(jsonResponse({ response: "not-an-object" })), "UPSTREAM_SCHEMA_ERROR"],
    ];

    for (const [responder, expectedCode] of scenarios) {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(responder));
      const harness = await createWeatherPackHarness();
      try {
        const result = await harness.client.callTool({
          name: "de_travel_advisory",
          arguments: { country: "JP" },
        });
        expect(result.isError).toBe(true);
        expect(parseToolPayload<{ error: { code: string } }>(result).error.code).toBe(expectedCode);
      } finally {
        await harness.close();
      }
    }
  });
});
