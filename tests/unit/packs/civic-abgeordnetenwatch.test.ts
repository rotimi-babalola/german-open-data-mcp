import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  ABGEORDNETENWATCH_API_BASE_URL,
  ABGEORDNETENWATCH_SOURCE,
  politiciansVotesTool,
  type CommitteesListResponseData,
  type PoliticianDetailResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
} from "../../../src/packs/business-civic/abgeordnetenwatch.js";
import {
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

interface PoliticiansVotesEnvelope<T = PoliticiansVotesResponseData> {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: T;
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
  politicians: loadJsonFixture("business-civic/abgeordnetenwatch-politicians.json"),
  politicianDetail: loadJsonFixture("business-civic/abgeordnetenwatch-politician-detail.json"),
  committees: loadJsonFixture("business-civic/abgeordnetenwatch-committees.json"),
  apiError: loadJsonFixture("business-civic/abgeordnetenwatch-error.json"),
};

function createAbgeordnetenwatchHarness() {
  return createToolTestHarness({
    packId: "civic",
    tools: [politiciansVotesTool],
    serverName: "test-civic-abgeordnetenwatch",
  });
}

type AbgeordnetenwatchHarness = Awaited<ReturnType<typeof createAbgeordnetenwatchHarness>>;

function createAbgeordnetenwatchFetchMock(responder?: (url: URL) => Promise<Response>) {
  const requestedUrls: string[] = [];

  const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
    const url = new URL(String(input));
    requestedUrls.push(url.toString());

    if (url.origin !== "https://www.abgeordnetenwatch.de") {
      return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
    }
    if (responder !== undefined) {
      return responder(url);
    }
    if (url.pathname === "/api/v2/politicians") {
      return Promise.resolve(jsonResponse(FIXTURES.politicians));
    }
    if (/^\/api\/v2\/politicians\/\d+$/.test(url.pathname)) {
      return Promise.resolve(jsonResponse(FIXTURES.politicianDetail));
    }
    if (url.pathname === "/api/v2/committees") {
      return Promise.resolve(jsonResponse(FIXTURES.committees));
    }
    return Promise.resolve(jsonResponse({ message: "not found" }, 404));
  });

  return { fetchMock, requestedUrls };
}

type AbgeordnetenwatchFetchMock = ReturnType<typeof createAbgeordnetenwatchFetchMock>;

async function withAbgeordnetenwatchHarness(
  fn: (harness: AbgeordnetenwatchHarness, net: AbgeordnetenwatchFetchMock) => Promise<void>,
  responder?: (url: URL) => Promise<Response>,
): Promise<void> {
  const net = createAbgeordnetenwatchFetchMock(responder);
  vi.stubGlobal("fetch", net.fetchMock);
  const harness = await createAbgeordnetenwatchHarness();
  try {
    await fn(harness, net);
  } finally {
    await harness.close();
  }
}

function callPoliticiansVotes(harness: AbgeordnetenwatchHarness, args: Record<string, unknown>) {
  return harness.client.callTool({ name: "de_politicians_votes", arguments: args });
}

async function callPoliticiansVotesOk<T = PoliticiansVotesResponseData>(
  harness: AbgeordnetenwatchHarness,
  args: Record<string, unknown>,
): Promise<PoliticiansVotesEnvelope<T>> {
  const result = await callPoliticiansVotes(harness, args);
  expect(result.isError).toBeUndefined();
  return parseToolPayload<PoliticiansVotesEnvelope<T>>(result);
}

function expectAbgeordnetenwatchError(
  result:
    | Awaited<ReturnType<typeof callPoliticiansVotes>>
    | Awaited<ReturnType<typeof politiciansVotesTool.execute>>,
  expectedCode: string,
): ErrorEnvelope["error"] {
  expect(result.isError).toBe(true);
  const payload = parseToolPayload<ErrorEnvelope>(result);
  expect(payload.source).toBe(ABGEORDNETENWATCH_SOURCE);
  expect(payload.error.code).toBe(expectedCode);
  return payload.error;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_politicians_votes via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers de_politicians_votes with read-only annotations and flat input schema", async () => {
    await withAbgeordnetenwatchHarness(async (harness) => {
      expect(harness.summary.activePacks).toEqual(["civic"]);
      expect(harness.summary.registeredTools).toEqual(["de_politicians_votes"]);

      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("de_politicians_votes");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);

      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual([
        "limit",
        "politicianId",
        "query",
        "resource",
      ]);
      expect(tools[0]?.inputSchema.required).toEqual(["resource"]);
    });
  });

  it("lists politicians with fixed range_start=0&range_end=25, normalizes concise summaries, and strips bloat", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls }) => {
      const payload = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
        resource: "politicians",
        limit: 4,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/politicians?range_start=0&range_end=25`,
      ]);
      expect(payload.source).toBe(ABGEORDNETENWATCH_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        resource: "politicians",
        mode: "list",
        totalAvailable: 42,
        count: 4,
        items: [
          {
            id: 139064,
            name: "Robert Habeck",
            party: "BÜNDNIS 90/DIE GRÜNEN",
            yearOfBirth: 1969,
            occupation: "Bundesminister für Wirtschaft und Klimaschutz & MdB",
            questionsAsked: 24,
            questionsAnswered: 18,
            url: "https://www.abgeordnetenwatch.de/profile/robert-habeck",
          },
          {
            id: 185737,
            name: "Stephan Weckmann",
            party: "parteilos",
            yearOfBirth: 1968,
            occupation: "Gastwirt, MdL",
            questionsAsked: 0,
            questionsAnswered: 0,
            url: "https://www.abgeordnetenwatch.de/profile/stephan-weckmann",
          },
          {
            id: 165894,
            name: "Maximilian Habeck",
            questionsAsked: 5,
            questionsAnswered: 0,
            url: "https://www.abgeordnetenwatch.de/profile/maximilian-habeck",
          },
          {
            id: 185736,
            name: "Sandra Brühl",
            party: "CDU",
            yearOfBirth: 1977,
            questionsAsked: 12,
            questionsAnswered: 9,
            url: "https://www.abgeordnetenwatch.de/profile/sandra-bruehl",
          },
        ],
      });

      const serialized = JSON.stringify(payload.data);
      for (const bloatKey of [
        "ext_id_bundestagsverwaltung",
        "qid_wikidata",
        "party_past",
        "api_url",
        "residence",
      ]) {
        expect(serialized).not.toContain(bloatKey);
      }
      expect(payload.data.items[0]).not.toHaveProperty("education");
    });
  });

  it("searches politicians with trimmed label[cn] query and slices results locally to limit", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls }) => {
      const payload = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
        resource: "politicians",
        query: "  Habeck  ",
        limit: 2,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/politicians?range_start=0&range_end=25&label%5Bcn%5D=Habeck`,
      ]);
      expect(payload.data.resource).toBe("politicians");
      expect(payload.data.mode).toBe("list");
      expect(payload.data.query).toBe("Habeck");
      expect(payload.data.totalAvailable).toBe(42);
      expect(payload.data.count).toBe(2);
      expect(payload.data.items.map((item) => item.id)).toEqual([139064, 185737]);
    });
  });

  it("enforces default limit of 10 on politician lists, skips nameless entries, and drops non-http URLs", async () => {
    const manyPoliticians = Array.from({ length: 14 }, (_, idx) => ({
      id: 1000 + idx,
      label: idx === 0 ? "   " : `Politiker ${idx}`,
      first_name: idx === 0 ? null : "Vorname",
      last_name: idx === 0 ? null : `Nachname ${idx}`,
      statistic_questions: idx === 1 ? -5 : idx,
      statistic_questions_answered: idx === 1 ? "not-a-number" : idx,
      abgeordnetenwatch_url:
        idx === 1 ? "javascript:alert(1)" : `https://www.abgeordnetenwatch.de/profile/p-${idx}`,
    }));

    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const payload = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
          resource: "politicians",
        });
        expect(payload.data.totalAvailable).toBeUndefined();
        expect(payload.data.count).toBe(10);
        expect(payload.data.items).toHaveLength(10);
        expect(payload.data.items[0]).toEqual({
          id: 1001,
          name: "Politiker 1",
          questionsAsked: 0,
          questionsAnswered: 0,
        });
        expect(payload.data.items[0]).not.toHaveProperty("url");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "", result: { count: 14, total: null } },
            data: manyPoliticians,
          }),
        ),
    );
  });

  it("fetches politician detail with mandates sorted active/most recent first, sliced to limit, and drops electoral bloat", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls }) => {
      const payload = await callPoliticiansVotesOk<PoliticianDetailResponseData>(harness, {
        resource: "politicians",
        politicianId: 139064,
        limit: 3,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/politicians/139064?related_data=all_candidacies_mandates`,
      ]);
      expect(payload.source).toBe(ABGEORDNETENWATCH_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        resource: "politicians",
        mode: "detail",
        politician: {
          id: 139064,
          name: "Robert Habeck",
          party: "BÜNDNIS 90/DIE GRÜNEN",
          yearOfBirth: 1969,
          education: "Philosoph & Schriftsteller",
          occupation: "Bundesminister für Wirtschaft und Klimaschutz & MdB",
          questionsAsked: 24,
          questionsAnswered: 18,
          url: "https://www.abgeordnetenwatch.de/profile/robert-habeck",
        },
        mandateCount: 5,
        mandates: [
          {
            id: 69999,
            type: "mandate",
            parliamentPeriod: "Bundestag 2025 - 2029",
            fraction: "BÜNDNIS 90/DIE GRÜNEN",
            startDate: "2025-09-01",
          },
          {
            id: 68570,
            type: "mandate",
            parliamentPeriod: "Bundestag 2025 - 2029",
            fraction: "BÜNDNIS 90/DIE GRÜNEN",
            startDate: "2025-03-25",
            endDate: "2025-08-31",
          },
          {
            id: 54125,
            type: "mandate",
            parliamentPeriod: "Bundestag 2021 - 2025",
            fraction: "BÜNDNIS 90/DIE GRÜNEN",
          },
        ],
      });

      const serialized = JSON.stringify(payload.data);
      for (const bloatKey of [
        "electoral_data",
        "electoral_list",
        "constituency",
        "list_position",
        "mandate_won",
        "ext_id_bundestagsverwaltung",
        "qid_wikidata",
      ]) {
        expect(serialized).not.toContain(bloatKey);
      }
    });
  });

  it("handles politician detail with empty related_data, candidacies_mandates alias, and mandate tie-breakers", async () => {
    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const emptyDetail = await callPoliticiansVotesOk<PoliticianDetailResponseData>(harness, {
          resource: "politicians",
          politicianId: 2001,
        });
        expect(emptyDetail.data.mandateCount).toBe(0);
        expect(emptyDetail.data.mandates).toEqual([]);
        expect(emptyDetail.data.politician).not.toHaveProperty("yearOfBirth");

        const aliasDetail = await callPoliticiansVotesOk<PoliticianDetailResponseData>(harness, {
          resource: "politicians",
          politicianId: 2002,
          limit: 10,
        });
        expect(aliasDetail.data.mandateCount).toBe(4);
        expect(aliasDetail.data.mandates).toEqual([
          {
            id: 40,
            type: "mandate",
            parliamentPeriod: "Bundestag ohne Jahr",
            fraction: "SPD-Fraktion",
          },
          {
            id: 30,
            type: "mandate",
            parliamentPeriod: "Bundestag 2021 - 2025",
            fraction: "SPD",
            startDate: "2022-02-01",
            endDate: "2024-06-30",
          },
          {
            id: 20,
            type: "mandate",
            parliamentPeriod: "Bundestag 2021 - 2025",
            fraction: "Fraktionslos",
            startDate: "2021-10-26",
            endDate: "2024-06-30",
          },
          {
            id: 10,
            type: "mandate",
            parliamentPeriod: "Bundestag 2021 - 2025",
            startDate: "2021-10-26",
            endDate: "2023-01-15",
          },
        ]);
      },
      (url) => {
        if (url.pathname === "/api/v2/politicians/2001") {
          return Promise.resolve(
            jsonResponse({
              meta: { status: "ok", status_message: "", result: [] },
              data: {
                id: 2001,
                label: "Ohne Mandate",
                year_of_birth: 0,
                related_data: [],
              },
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "" },
            data: {
              id: 2002,
              label: "Alias Beispiel",
              related_data: {
                candidacies_mandates: [
                  null,
                  {
                    id: 10,
                    type: "mandate",
                    parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
                    start_date: "2021-10-26",
                    end_date: "2023-01-15",
                    fraction_membership: [],
                  },
                  {
                    id: 20,
                    type: "mandate",
                    parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
                    start_date: "2021-10-26",
                    end_date: "2024-06-30",
                    fraction_membership: [
                      {
                        label: "Alt",
                        valid_from: "2021-10-26",
                        valid_until: "2022-01-01",
                      },
                      {
                        label: "Fraktionslos",
                        valid_from: "2022-01-02",
                        valid_until: "2024-06-30",
                      },
                    ],
                  },
                  {
                    id: 30,
                    type: "mandate",
                    parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
                    start_date: "2022-02-01",
                    end_date: "2024-06-30",
                    fraction_membership: [
                      {
                        label: null,
                        fraction: { label: "SPD" },
                        valid_from: "2022-02-01",
                        valid_until: null,
                      },
                    ],
                  },
                  {
                    id: 30,
                    type: "mandate",
                    parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
                  },
                  {
                    id: 40,
                    type: null,
                    parliament_period: { id: null, label: "Bundestag ohne Jahr" },
                    fraction_membership: [
                      {
                        label: "SPD-Fraktion",
                        valid_from: null,
                        valid_until: null,
                      },
                    ],
                  },
                  {
                    id: 50,
                    type: "mandate",
                    parliament_period: null,
                  },
                ],
              },
            },
          }),
        );
      },
    );
  });

  it("lists and searches committees with trimmed names, deduplicated topics, and local limit slicing", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls }) => {
      const listPayload = await callPoliticiansVotesOk<CommitteesListResponseData>(harness, {
        resource: "committees",
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/committees?range_start=0&range_end=25`,
      ]);
      expect(listPayload.source).toBe(ABGEORDNETENWATCH_SOURCE);
      expect(listPayload.cached).toBe(false);
      expect(listPayload.data).toEqual({
        resource: "committees",
        mode: "list",
        totalAvailable: 1024,
        count: 3,
        items: [
          {
            id: 6810,
            name: "Sozialausschuss",
            legislature: "Mecklenburg-Vorpommern 2026 - 2031",
            topics: ["Gesellschaftspolitik, soziale Gruppen", "Soziale Sicherung"],
            url: "https://www.abgeordnetenwatch.de/mecklenburg-vorpommern/9/ausschuesse/sozialausschuss",
          },
          {
            id: 6809,
            name: "Umweltausschuss",
            legislature: "Mecklenburg-Vorpommern 2026 - 2031",
            topics: ["Umwelt"],
            url: "https://www.abgeordnetenwatch.de/mecklenburg-vorpommern/9/ausschuesse/umweltausschuss",
          },
          {
            id: 6806,
            name: "Haushaltsausschuss",
            topics: [],
          },
        ],
      });

      const searchPayload = await callPoliticiansVotesOk<CommitteesListResponseData>(harness, {
        resource: "committees",
        query: "  Sozial  ",
        limit: 1,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/committees?range_start=0&range_end=25`,
        `${ABGEORDNETENWATCH_API_BASE_URL}/committees?range_start=0&range_end=25&label%5Bcn%5D=Sozial`,
      ]);
      expect(searchPayload.data.query).toBe("Sozial");
      expect(searchPayload.data.count).toBe(1);
      expect(searchPayload.data.items.map((c) => c.id)).toEqual([6810]);
    });
  });

  it("caches responses for 1800s and reuses the same cache entry across different limit values", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      const firstPoliticians = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
        resource: "politicians",
        query: "Habeck",
        limit: 1,
      });
      expect(firstPoliticians.cached).toBe(false);
      expect(firstPoliticians.data.count).toBe(1);

      const firstCommittees = await callPoliticiansVotesOk<CommitteesListResponseData>(harness, {
        resource: "committees",
        limit: 1,
      });
      expect(firstCommittees.cached).toBe(false);
      expect(firstCommittees.data.count).toBe(1);

      const firstDetail = await callPoliticiansVotesOk<PoliticianDetailResponseData>(harness, {
        resource: "politicians",
        politicianId: 139064,
        limit: 1,
      });
      expect(firstDetail.cached).toBe(false);
      expect(firstDetail.data.mandates).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      vi.advanceTimersByTime(1_799_000);
      const cachedPoliticians = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
        resource: "politicians",
        query: "Habeck",
        limit: 4,
      });
      expect(cachedPoliticians.cached).toBe(true);
      expect(cachedPoliticians.data.count).toBe(4);

      const cachedCommittees = await callPoliticiansVotesOk<CommitteesListResponseData>(harness, {
        resource: "committees",
        limit: 3,
      });
      expect(cachedCommittees.cached).toBe(true);
      expect(cachedCommittees.data.count).toBe(3);

      const cachedDetail = await callPoliticiansVotesOk<PoliticianDetailResponseData>(harness, {
        resource: "politicians",
        politicianId: 139064,
        limit: 5,
      });
      expect(cachedDetail.cached).toBe(true);
      expect(cachedDetail.data.mandates).toHaveLength(5);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      vi.advanceTimersByTime(2_000);
      const refreshedPoliticians = await callPoliticiansVotesOk<PoliticiansListResponseData>(
        harness,
        {
          resource: "politicians",
          query: "Habeck",
          limit: 2,
        },
      );
      expect(refreshedPoliticians.cached).toBe(false);
      expect(refreshedPoliticians.data.count).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
  });

  it("enforces the 25 req/1 min fair-use rate limit on www.abgeordnetenwatch.de while serving cached queries and recovering after refill", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      for (let i = 1; i <= 25; i += 1) {
        const res = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
          resource: "politicians",
          query: `person-${i}`,
          limit: 1,
        });
        expect(res.cached).toBe(false);
      }
      expect(fetchMock).toHaveBeenCalledTimes(25);

      const limited = expectAbgeordnetenwatchError(
        await callPoliticiansVotes(harness, {
          resource: "politicians",
          query: "person-26",
        }),
        "RATE_LIMITED",
      );
      expect(limited.host).toBe("www.abgeordnetenwatch.de");
      expect(limited.retryAfterSeconds).toBeGreaterThan(0);
      expect(fetchMock).toHaveBeenCalledTimes(25);

      const cachedHit = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
        resource: "politicians",
        query: "person-1",
        limit: 2,
      });
      expect(cachedHit.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(25);

      vi.advanceTimersByTime((limited.retryAfterSeconds ?? 3) * 1000);
      const recovered = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
        resource: "politicians",
        query: "person-26",
        limit: 1,
      });
      expect(recovered.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(26);
    });
  });

  it("maps meta.status !== 'ok' error envelopes to structured isError without caching and succeeds on subsequent retry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));
    let attempts = 0;

    await withAbgeordnetenwatchHarness(
      async (harness, { fetchMock }) => {
        const error = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "politicians", query: "Habeck" }),
          "UPSTREAM_SERVER_ERROR",
        );
        expect(error.status).toBe(502);
        expect(error.message).toContain("Temporary backend failure");
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(60_000);
        const recovered = await callPoliticiansVotesOk<PoliticiansListResponseData>(harness, {
          resource: "politicians",
          query: "Habeck",
        });
        expect(recovered.cached).toBe(false);
        expect(recovered.data.count).toBe(4);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
      () => {
        attempts += 1;
        return attempts === 1
          ? Promise.resolve(jsonResponse(FIXTURES.apiError))
          : Promise.resolve(jsonResponse(FIXTURES.politicians));
      },
    );
  });

  it("maps meta.status error messages for not-found to 404 (with ID search hint) and invalid parameters to 400 without caching", async () => {
    await withAbgeordnetenwatchHarness(
      async (harness, { fetchMock }) => {
        const notFound = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "politicians", politicianId: 999999 }),
          "UPSTREAM_CLIENT_ERROR",
        );
        expect(notFound.status).toBe(404);
        expect(notFound.hint).toContain("999999");
        expect(notFound.hint.toLowerCase()).toContain("query");

        const badParam = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "committees", query: "bad" }),
          "UPSTREAM_CLIENT_ERROR",
        );
        expect(badParam.status).toBe(400);
        expect(badParam.message).toContain("not valid");

        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
      (url) => {
        if (url.pathname === "/api/v2/politicians/999999") {
          return Promise.resolve(
            jsonResponse({
              meta: {
                status: "error",
                status_message: "There is no politician entity with id 999999",
              },
              data: [],
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({
            meta: {
              status: "error",
              status_message: "The following parameter(s) are not valid: foo",
            },
            data: [],
          }),
        );
      },
    );
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["unknown resource", { resource: "polls" }, "resource"],
    ["empty resource string", { resource: "" }, "resource"],
    ["blank whitespace query", { resource: "politicians", query: "   " }, "query"],
    ["query over 200 characters", { resource: "politicians", query: "a".repeat(201) }, "200"],
    ["politicianId 0", { resource: "politicians", politicianId: 0 }, "politicianId"],
    ["negative politicianId", { resource: "politicians", politicianId: -1 }, "politicianId"],
    ["non-integer politicianId", { resource: "politicians", politicianId: 1.5 }, "politicianId"],
    ["limit 0", { resource: "politicians", limit: 0 }, "limit"],
    ["limit above 25", { resource: "politicians", limit: 26 }, "limit"],
    ["non-integer limit", { resource: "politicians", limit: 4.5 }, "limit"],
    [
      "politicianId passed with committees",
      { resource: "committees", politicianId: 139064 },
      "committees",
    ],
    [
      "query combined with politicianId",
      { resource: "politicians", query: "Habeck", politicianId: 139064 },
      "query",
    ],
  ])("rejects invalid input (%s) pre-network with INVALID_INPUT", async (_label, args, token) => {
    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      const error = expectAbgeordnetenwatchError(
        await callPoliticiansVotes(harness, args),
        "INVALID_INPUT",
      );
      expect(error.hint.length).toBeGreaterThan(0);
      const detail = `${error.hint} ${error.issues?.map((i) => `${i.path}:${i.message}`).join(" ") ?? ""}`;
      expect(detail.toLowerCase()).toContain(token.toLowerCase());
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["missing resource", {}],
    ["NaN politicianId", { resource: "politicians", politicianId: Number.NaN }],
    ["Infinity limit", { resource: "politicians", limit: Number.POSITIVE_INFINITY }],
  ])("rejects %s pre-network via defineTool with INVALID_INPUT", async (_label, args) => {
    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      expectAbgeordnetenwatchError(
        await politiciansVotesTool.execute(args, harness.ctx),
        "INVALID_INPUT",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("rejects missing required resource at MCP protocol boundary before any network call", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      const result = await callPoliticiansVotes(harness, {});
      expect(result.isError).toBe(true);
      expect(getToolText(result)).toMatch(/resource/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("returns an ID-specific search hint on HTTP 404 for single-ID politicianId lookups", async () => {
    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const error = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "politicians", politicianId: 404123 }),
          "UPSTREAM_CLIENT_ERROR",
        );
        expect(error.status).toBe(404);
        expect(error.hint).toContain("404123");
        expect(error.hint.toLowerCase()).toContain("query");
      },
      () => Promise.resolve(new Response("Not Found", { status: 404 })),
    );
  });

  it.each<[string, string, number | undefined, () => Promise<Response>]>([
    [
      "HTTP 400 client error",
      "UPSTREAM_CLIENT_ERROR",
      400,
      () => Promise.resolve(new Response("Bad Request", { status: 400 })),
    ],
    [
      "HTTP 429 rate limited",
      "UPSTREAM_RATE_LIMITED",
      429,
      () =>
        Promise.resolve(
          new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "30" } }),
        ),
    ],
    [
      "HTTP 500 server error",
      "UPSTREAM_SERVER_ERROR",
      500,
      () => Promise.resolve(new Response("Internal Server Error", { status: 500 })),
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
          new Response("<html>Bad Gateway</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
    ],
  ])(
    "maps upstream %s to structured isError (%s)",
    async (_label, expectedCode, expectedStatus, respond) => {
      await withAbgeordnetenwatchHarness(async (harness) => {
        const error = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "politicians" }),
          expectedCode,
        );
        expect(error.hint.length).toBeGreaterThan(0);
        if (expectedStatus !== undefined) {
          expect(error.status).toBe(expectedStatus);
        }
        if (expectedCode === "UPSTREAM_RATE_LIMITED") {
          expect(error.retryAfterSeconds).toBe(30);
        }
      }, respond);
    },
  );

  it("maps upstream timeout errors to UPSTREAM_TIMEOUT with actionable hint", async () => {
    const timeoutErr = new Error("The operation was aborted due to timeout");
    timeoutErr.name = "TimeoutError";

    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const error = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "committees" }),
          "UPSTREAM_TIMEOUT",
        );
        expect(error.hint.length).toBeGreaterThan(0);
      },
      () => Promise.reject(timeoutErr),
    );
  });

  it.each<[string, Record<string, unknown>, unknown]>([
    ["envelope missing meta", { resource: "politicians" }, { data: [] }],
    ["envelope missing meta.status", { resource: "politicians" }, { meta: {}, data: [] }],
    [
      "politicians list with non-array data",
      { resource: "politicians" },
      { meta: { status: "ok", status_message: "" }, data: { id: 1 } },
    ],
    [
      "politician detail with array data",
      { resource: "politicians", politicianId: 139064 },
      { meta: { status: "ok", status_message: "" }, data: [] },
    ],
    [
      "politician detail missing usable name",
      { resource: "politicians", politicianId: 139064 },
      { meta: { status: "ok", status_message: "" }, data: { id: 139064, label: "   " } },
    ],
    [
      "committees list with invalid item id",
      { resource: "committees" },
      {
        meta: { status: "ok", status_message: "" },
        data: [{ id: "bad", label: "Umweltausschuss" }],
      },
    ],
  ])("maps malformed %s to UPSTREAM_SCHEMA_ERROR", async (_label, args, badPayload) => {
    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const error = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, args),
          "UPSTREAM_SCHEMA_ERROR",
        );
        expect(error.hint.length).toBeGreaterThan(0);
      },
      () => Promise.resolve(jsonResponse(badPayload)),
    );
  });

  it("keeps oversized responses strictly within maxResponseChars with synchronized count", async () => {
    const longOccupation = "Mitglied des Deutschen Bundestages und Ausschussvorsitz ".repeat(15);
    const oversizedPoliticians = Array.from({ length: 25 }, (_, idx) => ({
      id: 50000 + idx,
      label: `Abgeordnete Person Nummer ${idx + 1}`,
      party: { id: 1, label: "Demokratische Partei Deutschlands" },
      year_of_birth: 1965 + (idx % 25),
      occupation: longOccupation,
      statistic_questions: 100 + idx,
      statistic_questions_answered: 80 + idx,
      abgeordnetenwatch_url: `https://www.abgeordnetenwatch.de/profile/abgeordnete-person-${idx + 1}`,
    }));

    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const result = await callPoliticiansVotes(harness, {
          resource: "politicians",
          limit: 25,
        });
        expect(result.isError).toBeUndefined();
        const text = getToolText(result);
        expect(text.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);

        const payload =
          parseToolPayload<PoliticiansVotesEnvelope<PoliticiansListResponseData>>(result);
        expect(payload.truncated).toBe(true);
        expect(payload.data.totalAvailable).toBe(25);
        expect(payload.data.items.length).toBeGreaterThan(0);
        expect(payload.data.items.length).toBeLessThan(25);
        expect(payload.data.count).toBe(payload.data.items.length);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "", result: { count: 25, total: 25 } },
            data: oversizedPoliticians,
          }),
        ),
    );
  });
});
