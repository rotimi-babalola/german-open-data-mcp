import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  TAGESSCHAU_API_BASE_URL,
  TAGESSCHAU_SOURCE,
  newsTool,
  type NewsResponseData,
} from "../../../src/packs/business-civic/tagesschau.js";
import {
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

interface NewsEnvelope {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: NewsResponseData;
}

interface ErrorEnvelope {
  source?: string;
  retrievedAt: string;
  error: {
    code: string;
    message: string;
    hint: string;
    status?: number;
    host?: string;
    retryAfterSeconds?: number;
    issues?: Array<{ path: string; message: string }>;
  };
}

const FIXTURES = {
  homepage: loadJsonFixture("business-civic/tagesschau-homepage.json"),
  news: loadJsonFixture("business-civic/tagesschau-news.json"),
  newsRegional: loadJsonFixture("business-civic/tagesschau-news-regional.json"),
  search: loadJsonFixture("business-civic/tagesschau-search.json"),
};

function createTagesschauHarness() {
  return createToolTestHarness({
    packId: "civic",
    tools: [newsTool],
    serverName: "test-civic-tagesschau",
  });
}

type TagesschauHarness = Awaited<ReturnType<typeof createTagesschauHarness>>;

function createTagesschauFetchMock(responder?: (url: URL) => Promise<Response>) {
  const requestedUrls: string[] = [];

  const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
    const url = new URL(String(input));
    requestedUrls.push(url.toString());

    if (url.origin !== "https://www.tagesschau.de") {
      return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
    }
    if (responder !== undefined) {
      return responder(url);
    }
    if (url.pathname === "/api2u/homepage/") {
      return Promise.resolve(jsonResponse(FIXTURES.homepage));
    }
    if (url.pathname === "/api2u/news/") {
      if (url.searchParams.has("regions")) {
        return Promise.resolve(jsonResponse(FIXTURES.newsRegional));
      }
      return Promise.resolve(jsonResponse(FIXTURES.news));
    }
    if (url.pathname === "/api2u/search/") {
      return Promise.resolve(jsonResponse(FIXTURES.search));
    }
    return Promise.resolve(jsonResponse({ message: "not found" }, 404));
  });

  return { fetchMock, requestedUrls };
}

type TagesschauFetchMock = ReturnType<typeof createTagesschauFetchMock>;

async function withTagesschauHarness(
  fn: (harness: TagesschauHarness, net: TagesschauFetchMock) => Promise<void>,
  responder?: (url: URL) => Promise<Response>,
): Promise<void> {
  const net = createTagesschauFetchMock(responder);
  vi.stubGlobal("fetch", net.fetchMock);
  const harness = await createTagesschauHarness();
  try {
    await fn(harness, net);
  } finally {
    await harness.close();
  }
}

function callNews(harness: TagesschauHarness, args: Record<string, unknown> = {}) {
  return harness.client.callTool({ name: "de_news", arguments: args });
}

async function callNewsOk(
  harness: TagesschauHarness,
  args: Record<string, unknown> = {},
): Promise<NewsEnvelope> {
  const result = await callNews(harness, args);
  expect(result.isError).toBeUndefined();
  return parseToolPayload<NewsEnvelope>(result);
}

function expectNewsError(
  result: Awaited<ReturnType<typeof callNews>> | Awaited<ReturnType<typeof newsTool.execute>>,
  expectedCode: string,
): ErrorEnvelope["error"] {
  expect(result.isError).toBe(true);
  const payload = parseToolPayload<ErrorEnvelope>(result);
  expect(payload.source).toBe(TAGESSCHAU_SOURCE);
  expect(payload.error.code).toBe(expectedCode);
  return payload.error;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_news via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_news with read-only annotations and flat input schema", async () => {
    await withTagesschauHarness(async (harness) => {
      expect(harness.summary.activePacks).toEqual(["civic"]);
      expect(harness.summary.registeredTools).toEqual(["de_news"]);

      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_news");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);

      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual([
        "limit",
        "mode",
        "query",
        "regionId",
        "ressort",
      ]);
    });
  });

  it("defaults to mode 'news' when called with no arguments and skips items missing title or shareUrl", async () => {
    await withTagesschauHarness(async (harness, { requestedUrls }) => {
      const payload = await callNewsOk(harness, {});

      expect(requestedUrls).toEqual([`${TAGESSCHAU_API_BASE_URL}/news/`]);
      expect(payload.source).toBe(TAGESSCHAU_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data.mode).toBe("news");
      expect(payload.data.totalAvailable).toBe(3);
      expect(payload.data.count).toBe(3);
      expect(payload.data.items.map((item) => item.title)).toEqual([
        "Inflationsrate bleibt im Dezember stabil",
        "Bundestag berät über Haushalt 2027",
        "Fortschritt bei Festkörperbatterien",
      ]);
    });
  });

  it("routes mode 'homepage' to /api2u/homepage/, compacts media bloat, strips HTML, flattens tags, and surfaces breakingNews only when true", async () => {
    await withTagesschauHarness(async (harness, { requestedUrls }) => {
      const payload = await callNewsOk(harness, { mode: "homepage" });

      expect(requestedUrls).toEqual([`${TAGESSCHAU_API_BASE_URL}/homepage/`]);
      expect(payload.data.mode).toBe("homepage");
      expect(payload.data.totalAvailable).toBe(3);
      expect(payload.data.count).toBe(3);

      expect(payload.data.items).toEqual([
        {
          title: "Zwischen Trauer & Wut",
          topline: "Nach Anschlag am „Breitscheidplatz“",
          firstSentence:
            "Heute jährt sich der Anschlag auf den Berliner Weihnachtsmarkt zum 10. Mal.",
          date: "2026-12-19T05:00:25.412+01:00",
          ressort: "inland",
          tags: ["Breitscheidplatz", "Berlin", "Gedenken"],
          shareUrl:
            "https://www.tagesschau.de/inland/breitscheidplatz-anschlag-zehn-jahre-100.html",
          breakingNews: true,
        },
        {
          title: "EU-Gipfel berät über Stromnetze",
          date: "2026-12-19T08:15:00.000+01:00",
          ressort: "ausland",
          tags: ["EU", "Energie"],
          shareUrl: "https://www.tagesschau.de/ausland/europa/eu-gipfel-energie-102.html",
        },
        {
          title: "Wolken, Temperaturen, Wind und Aussichten",
          date: "2026-12-19T09:00:00.000+01:00",
          ressort: "unknown",
          tags: [],
          shareUrl:
            "https://www.tagesschau.de/wetter/deutschland/wettervorhersage-deutschland-100.html",
        },
      ]);

      const serialized = JSON.stringify(payload.data);
      for (const bloatKey of [
        "teaserImage",
        "imageVariants",
        "content",
        "streams",
        "media",
        "tracking",
        "geotags",
        "related",
        "comments",
      ]) {
        expect(serialized).not.toContain(bloatKey);
      }
      expect(payload.data.items[1]).not.toHaveProperty("breakingNews");
      expect(payload.data.items[1]).not.toHaveProperty("topline");
      expect(payload.data.items[1]).not.toHaveProperty("firstSentence");
    });
  });

  it("routes mode 'news' with ressort only using canonical query param and no limit param", async () => {
    const wirtschaftFeed = {
      news: [
        {
          sophoraId: "wirtschaft-1",
          title: "Inflationsrate bleibt im Dezember stabil",
          date: "2026-12-19T14:10:00.000+01:00",
          ressort: "wirtschaft",
          shareURL: "https://www.tagesschau.de/wirtschaft/wirtschaft-1.html",
        },
        {
          sophoraId: "wirtschaft-2",
          title: "Exportindustrie erwartet leichtes Plus",
          date: "2026-12-19T13:10:00.000+01:00",
          ressort: "wirtschaft",
          shareURL: "https://www.tagesschau.de/wirtschaft/wirtschaft-2.html",
        },
        {
          sophoraId: "wirtschaft-3",
          title: "Strompreise für Betriebe sinken leicht",
          date: "2026-12-19T12:10:00.000+01:00",
          ressort: "wirtschaft",
          shareURL: "https://www.tagesschau.de/wirtschaft/wirtschaft-3.html",
        },
      ],
      regional: [],
    };

    await withTagesschauHarness(
      async (harness, { requestedUrls }) => {
        const payload = await callNewsOk(harness, {
          mode: "news",
          ressort: "wirtschaft",
          limit: 2,
        });

        expect(requestedUrls).toEqual([`${TAGESSCHAU_API_BASE_URL}/news/?ressort=wirtschaft`]);
        expect(payload.data.mode).toBe("news");
        expect(payload.data.ressort).toBe("wirtschaft");
        expect(payload.data.regionId).toBeUndefined();
        expect(payload.data.regionName).toBeUndefined();
        expect(payload.data.totalAvailable).toBe(3);
        expect(payload.data.count).toBe(2);
        expect(payload.data.items).toHaveLength(2);
        expect(payload.data.items.every((item) => item.ressort === "wirtschaft")).toBe(true);
      },
      () => Promise.resolve(jsonResponse(wirtschaftFeed)),
    );
  });

  it("merges news and regional for regionId-only queries, resolves regionName, deduplicates by sophoraId/shareUrl/title+date, and retains items without region metadata", async () => {
    await withTagesschauHarness(async (harness, { requestedUrls }) => {
      const payload = await callNewsOk(harness, { regionId: 2 });

      expect(requestedUrls).toEqual([`${TAGESSCHAU_API_BASE_URL}/news/?regions=2`]);
      expect(payload.data.mode).toBe("news");
      expect(payload.data.regionId).toBe(2);
      expect(payload.data.regionName).toBe("Bayern");
      // From tagesschau-news-regional.json:
      // - br-bayerische-wirtschaft-102 (regionId: 2) -> KEPT (dedupes regional copy by sophoraId)
      // - national-wirtschaft-leak-200 (regionId: 0, no state) -> KEPT on regions-only query
      // - wdr-nrw-wirtschaft-300 (regionId: 10, explicitly NRW) -> EXCLUDED
      // - br-no-region-metadata-400 (from news, no regionId/regionIds) -> KEPT (dedupes regional copy by shareURL), ressort falls back to "unknown"
      // - br-regional-only-500 (from regional, regionId: 2) -> KEPT (dedupes mirror copy by title+date), ressort falls back to "regional"
      // - br-bayern-wirtschaft-multi-region-600 (regionIds: [1, 2], shareUrl camelCase) -> KEPT
      expect(payload.data.totalAvailable).toBe(5);
      expect(payload.data.count).toBe(5);
      expect(payload.data.items.map((item) => item.title)).toEqual([
        "Neue Milliardenaufträge für bayerische Firmen",
        "DAX schließt vor Weihnachten leichter",
        "Alpenbahnen melden starken Winterstart",
        "München erweitert S-Bahn-Takt am Wochenende",
        "Süddeutsche Zulieferer bauen Werk in Franken aus",
      ]);
      expect(payload.data.items[2]?.ressort).toBe("unknown");
      expect(payload.data.items[3]?.ressort).toBe("regional");
      expect(payload.data.items[4]?.shareUrl).toBe(
        "https://www.br.de/nachrichten/wirtschaft/franken-werk-600.html",
      );
    });
  });

  it("deduplicates title+date symmetrically regardless of sophoraId presence or order", async () => {
    await withTagesschauHarness(
      async (harness) => {
        const payload = await callNewsOk(harness, { regionId: 2 });
        expect(payload.data.totalAvailable).toBe(2);
        expect(payload.data.items.map((item) => item.shareUrl)).toEqual([
          "https://www.br.de/nachrichten/bayern/no-id-first.html",
          "https://www.tagesschau.de/inland/national-mirror-story.html",
        ]);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            news: [
              {
                title: "S-Bahn-Ausbau in München beschlossen",
                date: "2026-12-19T10:00:00.000+01:00",
                regionId: 2,
                shareURL: "https://www.br.de/nachrichten/bayern/no-id-first.html",
              },
              {
                sophoraId: "tagesschau-national-100",
                title: "Bundestag beschließt Bahnreform",
                date: "2026-12-19T11:00:00.000+01:00",
                ressort: "inland",
                regionId: 0,
                shareURL: "https://www.tagesschau.de/inland/national-mirror-story.html",
              },
            ],
            regional: [
              {
                sophoraId: "br-with-id-second",
                title: "S-Bahn-Ausbau in München beschlossen",
                date: "2026-12-19T10:00:00.000+01:00",
                regionId: 2,
                shareURL: "https://www.tagesschau.de/inland/regional/bayern/with-id-second.html",
              },
              {
                sophoraId: "br-distinct-id-mirror",
                title: "Bundestag beschließt Bahnreform",
                date: "2026-12-19T11:00:00.000+01:00",
                regionId: 2,
                shareURL: "https://www.br.de/nachrichten/bayern/regional-mirror-story.html",
              },
            ],
          }),
        ),
    );
  });

  it("avoids title-only collisions for undated items without sophoraId while still deduplicating by canonical shareUrl or sophoraId", async () => {
    await withTagesschauHarness(
      async (harness) => {
        const payload = await callNewsOk(harness, {});
        expect(payload.data.totalAvailable).toBe(2);
        expect(payload.data.items.map((item) => item.shareUrl)).toEqual([
          "https://www.tagesschau.de/inland/undated-one.html",
          "https://www.tagesschau.de/inland/undated-two.html",
        ]);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            news: [
              {
                title: "Eilmeldung",
                shareURL: "https://www.tagesschau.de/inland/undated-one.html",
              },
              {
                title: "Eilmeldung",
                shareURL: "https://WWW.TAGESSCHAU.DE/inland/undated-one.html",
              },
              {
                title: "Eilmeldung",
                shareURL: "https://www.tagesschau.de/inland/undated-two.html",
              },
            ],
          }),
        ),
    );
  });

  it("falls back ressort to 'regional' only for regional-feed or state-tagged items and to 'unknown' for regionId: 0 national items", async () => {
    await withTagesschauHarness(
      async (harness) => {
        const payload = await callNewsOk(harness, { regionId: 2 });
        expect(
          payload.data.items.map((item) => ({ title: item.title, ressort: item.ressort })),
        ).toEqual([
          { title: "Deutschlandwetter ohne Ressort", ressort: "unknown" },
          { title: "Landesmeldung im News-Feed ohne Ressort", ressort: "regional" },
          { title: "Regionalmeldung ohne Metadaten", ressort: "regional" },
        ]);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            news: [
              {
                sophoraId: "wetter-national-0",
                title: "Deutschlandwetter ohne Ressort",
                date: "2026-12-19T09:00:00.000+01:00",
                regionId: 0,
                regionIds: [],
                shareURL: "https://www.tagesschau.de/wetter/deutschland-0.html",
              },
              {
                sophoraId: "bayern-news-no-ressort",
                title: "Landesmeldung im News-Feed ohne Ressort",
                date: "2026-12-19T08:45:00.000+01:00",
                regionId: 2,
                shareURL: "https://www.tagesschau.de/inland/regional/bayern-news-2.html",
              },
            ],
            regional: [
              {
                sophoraId: "regional-feed-no-meta",
                title: "Regionalmeldung ohne Metadaten",
                date: "2026-12-19T08:30:00.000+01:00",
                shareURL: "https://www.br.de/nachrichten/regional-no-meta.html",
              },
            ],
          }),
        ),
    );
  });

  it("skips null tag entries without failing upstream schema validation", async () => {
    await withTagesschauHarness(
      async (harness) => {
        const payload = await callNewsOk(harness, {});
        expect(payload.data.totalAvailable).toBe(1);
        expect(payload.data.items[0]?.tags).toEqual(["Berlin", "Politik"]);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            news: [
              {
                sophoraId: "video-null-tag",
                title: "Video ohne URL",
                tags: [null],
              },
              {
                sophoraId: "story-null-tag",
                title: "Meldung mit gemischten Tags",
                date: "2026-12-19T10:15:00.000+01:00",
                ressort: "inland",
                tags: [null, { tag: "Berlin" }, { tag: null }, "Politik"],
                shareURL: "https://www.tagesschau.de/inland/story-null-tag.html",
              },
            ],
          }),
        ),
    );
  });

  it("sends canonical regions+ressort query order and applies defensive client-side filtering when both regionId and ressort are specified", async () => {
    await withTagesschauHarness(async (harness, { requestedUrls }) => {
      const payload = await callNewsOk(harness, {
        mode: "news",
        ressort: "wirtschaft",
        regionId: 2,
      });

      expect(requestedUrls).toEqual([
        `${TAGESSCHAU_API_BASE_URL}/news/?regions=2&ressort=wirtschaft`,
      ]);
      expect(payload.data.regionId).toBe(2);
      expect(payload.data.regionName).toBe("Bayern");
      expect(payload.data.ressort).toBe("wirtschaft");
      expect(payload.data.totalAvailable).toBe(2);
      expect(payload.data.count).toBe(2);
      expect(payload.data.items.map((item) => item.title)).toEqual([
        "Neue Milliardenaufträge für bayerische Firmen",
        "Süddeutsche Zulieferer bauen Werk in Franken aus",
      ]);
    });
  });

  it.each<[number, string]>([
    [1, "Baden-Württemberg"],
    [3, "Berlin"],
    [10, "Nordrhein-Westfalen"],
    [16, "Thüringen"],
  ])("resolves Bundesland regionId %i to %s", async (regionId, expectedName) => {
    await withTagesschauHarness(async (harness) => {
      const payload = await callNewsOk(harness, { regionId });
      expect(payload.data.regionId).toBe(regionId);
      expect(payload.data.regionName).toBe(expectedName);
    });
  });

  it("routes mode 'search' with trimmed query and fixed pageSize=25, stripping video items without URLs and honoring totalItemCount", async () => {
    await withTagesschauHarness(async (harness, { requestedUrls }) => {
      const payload = await callNewsOk(harness, {
        mode: "search",
        query: "  Bundestag  ",
        limit: 2,
      });

      expect(requestedUrls).toEqual([
        `${TAGESSCHAU_API_BASE_URL}/search/?searchText=Bundestag&pageSize=25`,
      ]);
      expect(payload.data.mode).toBe("search");
      expect(payload.data.query).toBe("Bundestag");
      expect(payload.data.totalAvailable).toBe(180);
      expect(payload.data.count).toBe(2);
      expect(payload.data.items).toEqual([
        {
          title: "Neue Regel für Auslandsaufenthalte junger Männer",
          topline: "Wehrpflichtgesetz geändert",
          firstSentence:
            "Junge Männer brauchen bei langen Auslandsaufenthalten nur im Spannungsfall eine Genehmigung.",
          date: "2026-12-18T15:05:26.383+01:00",
          ressort: "inland",
          tags: ["Wehrpflicht", "Bundestag", "Bundeswehr"],
          shareUrl:
            "https://www.tagesschau.de/inland/innenpolitik/bundestag-aenderung-wehrpflichtgesetz-100.html",
        },
        {
          title: "Bundestag beschließt Digitalgesetz",
          topline: "Verwaltungsmodernisierung",
          firstSentence: "Behördengänge sollen bundesweit einheitlich digitalisiert werden.",
          date: "2026-12-17T16:40:00.000+01:00",
          ressort: "inland",
          tags: ["Bundestag", "Digitalisierung"],
          shareUrl:
            "https://www.tagesschau.de/inland/innenpolitik/bundestag-digitalgesetz-102.html",
        },
      ]);
    });
  });

  it("infers effective mode 'search' when mode is omitted and a non-empty query is provided", async () => {
    await withTagesschauHarness(async (harness, { requestedUrls }) => {
      const payload = await callNewsOk(harness, { query: "Bundestag" });

      expect(requestedUrls).toEqual([
        `${TAGESSCHAU_API_BASE_URL}/search/?searchText=Bundestag&pageSize=25`,
      ]);
      expect(payload.data.mode).toBe("search");
      expect(payload.data.query).toBe("Bundestag");
      expect(payload.data.count).toBe(3);
      expect(payload.data.items[2]?.shareUrl).toBe(
        "https://www.tagesschau.de/inland/bundestag-klima-104.html",
      );
      expect(payload.data.items[2]?.ressort).toBe("unknown");
    });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["mode 'search' without query", { mode: "search" }, "query"],
    ["blank whitespace query with mode 'search'", { mode: "search", query: "   " }, "query"],
    ["blank whitespace query with omitted mode", { query: "   " }, "query"],
    ["query over 200 characters", { query: "a".repeat(201) }, "200"],
    ["query with explicit mode 'homepage'", { mode: "homepage", query: "Bundestag" }, "search"],
    ["query with explicit mode 'news'", { mode: "news", query: "Bundestag" }, "search"],
    ["ressort with mode 'homepage'", { mode: "homepage", ressort: "inland" }, "news"],
    ["regionId with mode 'homepage'", { mode: "homepage", regionId: 2 }, "news"],
    [
      "ressort with explicit mode 'search'",
      { mode: "search", query: "Bundestag", ressort: "inland" },
      "news",
    ],
    [
      "regionId with explicit mode 'search'",
      { mode: "search", query: "Bundestag", regionId: 2 },
      "news",
    ],
    ["ressort with inferred mode 'search'", { query: "Bundestag", ressort: "inland" }, "news"],
    ["regionId with inferred mode 'search'", { query: "Bundestag", regionId: 2 }, "news"],
    ["regionId below range (0)", { regionId: 0 }, "regionId"],
    ["regionId above range (17)", { regionId: 17 }, "regionId"],
    ["non-integer regionId (2.5)", { regionId: 2.5 }, "regionId"],
    ["limit below range (0)", { limit: 0 }, "limit"],
    ["limit above range (26)", { limit: 26 }, "limit"],
    ["non-integer limit (4.5)", { limit: 4.5 }, "limit"],
    ["unknown mode", { mode: "channels" }, "mode"],
    ["unknown ressort", { ressort: "politik" }, "ressort"],
  ])("rejects invalid input (%s) pre-network with INVALID_INPUT", async (_label, args, token) => {
    await withTagesschauHarness(async (harness, { fetchMock }) => {
      const error = expectNewsError(await callNews(harness, args), "INVALID_INPUT");
      expect(error.hint.length).toBeGreaterThan(0);
      const detail = `${error.hint} ${error.issues?.map((i) => `${i.path}:${i.message}`).join(" ") ?? ""}`;
      expect(detail.toLowerCase()).toContain(token.toLowerCase());
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["NaN regionId", { regionId: Number.NaN }],
    ["Infinity limit", { limit: Number.POSITIVE_INFINITY }],
  ])("rejects non-finite numeric input (%s) pre-network", async (_label, args) => {
    await withTagesschauHarness(async (harness, { fetchMock }) => {
      expectNewsError(await newsTool.execute(args, harness.ctx), "INVALID_INPUT");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("enforces default limit of 10 and handles items with missing dates or non-http URLs", async () => {
    const manyItems = Array.from({ length: 15 }, (_, idx) => ({
      sophoraId: `story-${idx + 1}`,
      title: `Meldung Nummer ${idx + 1}`,
      ...(idx === 0 ? {} : { date: `2026-12-19T10:${String(idx).padStart(2, "0")}:00.000+01:00` }),
      ressort: "inland",
      shareURL:
        idx === 0
          ? "javascript:alert(1)"
          : `https://www.tagesschau.de/inland/story-${idx + 1}.html`,
      detailsweb: `https://www.tagesschau.de/inland/story-${idx + 1}.html`,
    }));

    await withTagesschauHarness(
      async (harness) => {
        const payload = await callNewsOk(harness, {});
        expect(payload.data.totalAvailable).toBe(15);
        expect(payload.data.count).toBe(10);
        expect(payload.data.items).toHaveLength(10);
        expect(payload.data.items[0]).toEqual({
          title: "Meldung Nummer 1",
          date: "",
          ressort: "inland",
          tags: [],
          shareUrl: "https://www.tagesschau.de/inland/story-1.html",
        });
      },
      () => Promise.resolve(jsonResponse({ news: manyItems })),
    );
  });

  it("falls back to normalized item count when search totalItemCount is omitted", async () => {
    await withTagesschauHarness(
      async (harness) => {
        const payload = await callNewsOk(harness, { mode: "search", query: "Energie" });
        expect(payload.data.totalAvailable).toBe(1);
        expect(payload.data.count).toBe(1);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            searchResults: [
              {
                sophoraId: "energie-1",
                title: "Energiebericht 2026",
                date: "2026-12-19T12:00:00.000+01:00",
                ressort: "wirtschaft",
                shareURL: "https://www.tagesschau.de/wirtschaft/energie-1.html",
              },
            ],
          }),
        ),
    );
  });

  it("caches responses for 600s and reuses the same cache entry across different limit values", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withTagesschauHarness(async (harness, { fetchMock }) => {
      const firstSearch = await callNewsOk(harness, {
        mode: "search",
        query: "Bundestag",
        limit: 1,
      });
      expect(firstSearch.cached).toBe(false);
      expect(firstSearch.data.count).toBe(1);

      const firstNews = await callNewsOk(harness, {
        mode: "news",
        ressort: "wirtschaft",
        limit: 1,
      });
      expect(firstNews.cached).toBe(false);
      expect(firstNews.data.count).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(599_000);
      const cachedSearch = await callNewsOk(harness, {
        mode: "search",
        query: "Bundestag",
        limit: 3,
      });
      expect(cachedSearch.cached).toBe(true);
      expect(cachedSearch.data.count).toBe(3);

      const cachedNews = await callNewsOk(harness, {
        mode: "news",
        ressort: "wirtschaft",
        limit: 3,
      });
      expect(cachedNews.cached).toBe(true);
      expect(cachedNews.data.count).toBe(3);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(2_000);
      const refreshedSearch = await callNewsOk(harness, {
        mode: "search",
        query: "Bundestag",
        limit: 2,
      });
      expect(refreshedSearch.cached).toBe(false);
      expect(refreshedSearch.data.count).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  it("enforces the 50 req/60 min fair-use rate limit on www.tagesschau.de while still serving cached queries and recovering after refill", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withTagesschauHarness(async (harness, { fetchMock }) => {
      for (let i = 1; i <= 50; i += 1) {
        const res = await callNewsOk(harness, { mode: "search", query: `thema-${i}`, limit: 1 });
        expect(res.cached).toBe(false);
      }
      expect(fetchMock).toHaveBeenCalledTimes(50);

      const limited = expectNewsError(
        await callNews(harness, { mode: "search", query: "thema-51" }),
        "RATE_LIMITED",
      );
      expect(limited.host).toBe("www.tagesschau.de");
      expect(limited.retryAfterSeconds).toBeGreaterThan(0);
      expect(fetchMock).toHaveBeenCalledTimes(50);

      const cachedHit = await callNewsOk(harness, {
        mode: "search",
        query: "thema-1",
        limit: 2,
      });
      expect(cachedHit.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(50);

      vi.advanceTimersByTime((limited.retryAfterSeconds ?? 72) * 1000);
      const recovered = await callNewsOk(harness, {
        mode: "search",
        query: "thema-51",
        limit: 1,
      });
      expect(recovered.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(51);
    });
  });

  it.each<[string, string, number | undefined, () => Promise<Response>]>([
    [
      "HTTP 400 client error",
      "UPSTREAM_CLIENT_ERROR",
      400,
      () => Promise.resolve(new Response("Bad Request", { status: 400 })),
    ],
    [
      "HTTP 404 not found",
      "UPSTREAM_CLIENT_ERROR",
      404,
      () => Promise.resolve(new Response("Not Found", { status: 404 })),
    ],
    [
      "HTTP 429 rate limited",
      "UPSTREAM_RATE_LIMITED",
      429,
      () =>
        Promise.resolve(
          new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "45" } }),
        ),
    ],
    [
      "HTTP 503 server error",
      "UPSTREAM_SERVER_ERROR",
      503,
      () => Promise.resolve(new Response("Service Unavailable", { status: 503 })),
    ],
    [
      "invalid JSON body",
      "UPSTREAM_SERVER_ERROR",
      502,
      () =>
        Promise.resolve(
          new Response("<html>Gateway Error</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
    ],
  ])(
    "maps upstream %s to structured isError (%s)",
    async (_label, expectedCode, expectedStatus, respond) => {
      await withTagesschauHarness(async (harness) => {
        const error = expectNewsError(await callNews(harness, {}), expectedCode);
        expect(error.hint.length).toBeGreaterThan(0);
        if (expectedStatus !== undefined) {
          expect(error.status).toBe(expectedStatus);
        }
        if (expectedCode === "UPSTREAM_RATE_LIMITED") {
          expect(error.retryAfterSeconds).toBe(45);
        }
      }, respond);
    },
  );

  it("maps upstream timeout errors to UPSTREAM_TIMEOUT with actionable hint", async () => {
    const timeoutErr = new Error("The operation was aborted due to timeout");
    timeoutErr.name = "TimeoutError";

    await withTagesschauHarness(
      async (harness) => {
        const error = expectNewsError(
          await callNews(harness, { mode: "homepage" }),
          "UPSTREAM_TIMEOUT",
        );
        expect(error.hint.length).toBeGreaterThan(0);
      },
      () => Promise.reject(timeoutErr),
    );
  });

  it.each<[string, Record<string, unknown>, unknown]>([
    ["feed payload missing news and regional arrays", { mode: "news" }, { type: "news" }],
    [
      "homepage payload with null news and regional",
      { mode: "homepage" },
      { news: null, regional: null },
    ],
    [
      "search payload missing searchResults",
      { mode: "search", query: "Bundestag" },
      { totalItemCount: 0 },
    ],
    [
      "search payload with negative totalItemCount",
      { mode: "search", query: "Bundestag" },
      { searchResults: [], totalItemCount: -1 },
    ],
  ])("maps malformed %s to UPSTREAM_SCHEMA_ERROR", async (_label, args, badPayload) => {
    await withTagesschauHarness(
      async (harness) => {
        const error = expectNewsError(await callNews(harness, args), "UPSTREAM_SCHEMA_ERROR");
        expect(error.hint.length).toBeGreaterThan(0);
      },
      () => Promise.resolve(jsonResponse(badPayload)),
    );
  });

  it("keeps oversized responses strictly within maxResponseChars with synchronized count", async () => {
    const longSentence =
      "Ausführliche Zusammenfassung der aktuellen parlamentarischen Debatte. ".repeat(14);
    const oversizedNews = Array.from({ length: 25 }, (_, idx) => ({
      sophoraId: `oversized-${idx + 1}`,
      title: `Sehr ausführliche Schlagzeile Nummer ${idx + 1} zur bundesweiten Infrastrukturreform`,
      topline: `Hintergrundbericht Folge ${idx + 1}`,
      firstSentence: longSentence,
      date: `2026-12-19T12:${String(idx).padStart(2, "0")}:00.000+01:00`,
      ressort: "inland",
      tags: [{ tag: "Bundestag" }, { tag: "Infrastruktur" }, { tag: "Verkehr" }],
      shareURL: `https://www.tagesschau.de/inland/oversized-story-${idx + 1}.html`,
    }));

    await withTagesschauHarness(
      async (harness) => {
        const result = await callNews(harness, { limit: 25 });
        expect(result.isError).toBeUndefined();
        const text = getToolText(result);
        expect(text.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);

        const payload = parseToolPayload<NewsEnvelope>(result);
        expect(payload.truncated).toBe(true);
        expect(payload.data.totalAvailable).toBe(25);
        expect(payload.data.items.length).toBeGreaterThan(0);
        expect(payload.data.items.length).toBeLessThan(25);
        expect(payload.data.count).toBe(payload.data.items.length);
      },
      () => Promise.resolve(jsonResponse({ news: oversizedNews })),
    );
  });
});
