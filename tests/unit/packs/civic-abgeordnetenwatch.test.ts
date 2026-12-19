import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  ABGEORDNETENWATCH_API_BASE_URL,
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_SOURCE,
  MAX_POLL_LIST_INTRO_CHARS,
  politiciansVotesTool,
  type CommitteesListResponseData,
  type PollDetailResponseData,
  type PoliticianDetailResponseData,
  type PoliticianVotesResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
  type PollsListResponseData,
  type VoteLookupResponseData,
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
  polls: loadJsonFixture("business-civic/abgeordnetenwatch-polls.json"),
  pollDetail: loadJsonFixture("business-civic/abgeordnetenwatch-poll-detail.json"),
  voteLookup: loadJsonFixture("business-civic/abgeordnetenwatch-votes-lookup.json"),
  politicianVotes: loadJsonFixture("business-civic/abgeordnetenwatch-politician-votes.json"),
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
    if (url.pathname === "/api/v2/polls") {
      return Promise.resolve(jsonResponse(FIXTURES.polls));
    }
    if (/^\/api\/v2\/polls\/\d+$/.test(url.pathname)) {
      return Promise.resolve(jsonResponse(FIXTURES.pollDetail));
    }
    if (url.pathname === "/api/v2/votes") {
      if (url.searchParams.has("poll")) {
        return Promise.resolve(jsonResponse(FIXTURES.voteLookup));
      }
      return Promise.resolve(jsonResponse(FIXTURES.politicianVotes));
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
        "pollId",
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

  it("handles politician detail with empty PHP array related_data and result", async () => {
    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const emptyDetail = await callPoliticiansVotesOk<PoliticianDetailResponseData>(harness, {
          resource: "politicians",
          politicianId: 2001,
        });
        expect(emptyDetail.data.mandateCount).toBe(0);
        expect(emptyDetail.data.mandates).toEqual([]);
        expect(emptyDetail.data.politician).not.toHaveProperty("yearOfBirth");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "", result: [] },
            data: {
              id: 2001,
              label: "Ohne Mandate",
              year_of_birth: 0,
              related_data: [],
            },
          }),
        ),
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

        const badRelatedData = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "politicians", politicianId: 888888 }),
          "UPSTREAM_CLIENT_ERROR",
        );
        expect(badRelatedData.status).toBe(400);
        expect(badRelatedData.hint).not.toContain("No politician found");

        expect(fetchMock).toHaveBeenCalledTimes(3);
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
        if (url.pathname === "/api/v2/politicians/888888") {
          return Promise.resolve(
            jsonResponse({
              meta: {
                status: "error",
                status_message: "Related data 'x' does not exist",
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
    ["unknown resource", { resource: "parties" }, "resource"],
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
    ["pollId 0", { resource: "polls", pollId: 0 }, "pollId"],
    ["negative pollId", { resource: "polls", pollId: -1 }, "pollId"],
    ["non-integer pollId", { resource: "polls", pollId: 1.5 }, "pollId"],
    ["pollId passed with committees", { resource: "committees", pollId: 6844 }, "committees"],
    [
      "politicianId and pollId passed with committees",
      { resource: "committees", politicianId: 139064, pollId: 6844 },
      "committees",
    ],
    ["pollId passed alone with politicians", { resource: "politicians", pollId: 6844 }, "polls"],
    [
      "query combined with politicianId",
      { resource: "politicians", query: "Habeck", politicianId: 139064 },
      "query",
    ],
    ["query combined with pollId", { resource: "polls", query: "Rente", pollId: 6844 }, "query"],
    [
      "query combined with politicianId and pollId",
      { resource: "polls", query: "Rente", politicianId: 139064, pollId: 6844 },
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
    ["NaN pollId", { resource: "polls", pollId: Number.NaN }],
    ["Infinity pollId", { resource: "polls", pollId: Number.POSITIVE_INFINITY }],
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
    [
      "polls list with non-array data",
      { resource: "polls" },
      { meta: { status: "ok", status_message: "" }, data: { id: 6844 } },
    ],
    [
      "poll detail missing usable title",
      { resource: "polls", pollId: 6844 },
      { meta: { status: "ok", status_message: "" }, data: { id: 6844, label: "   " } },
    ],
    [
      "votes list with unrecognized vote enum value",
      { resource: "polls", politicianId: 139064, pollId: 6170 },
      {
        meta: { status: "ok", status_message: "" },
        data: [{ id: 1, vote: "maybe", poll: { id: 6170 } }],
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

  it("lists and searches polls newest-first, strips HTML and bounds intros, deduplicates topics, and includes guidance note", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls }) => {
      const listPayload = await callPoliticiansVotesOk<PollsListResponseData>(harness, {
        resource: "polls",
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/polls?range_start=0&range_end=25&sort_by=field_poll_date&sort_direction=desc`,
      ]);
      expect(listPayload.source).toBe(ABGEORDNETENWATCH_SOURCE);
      expect(listPayload.cached).toBe(false);
      expect(listPayload.data.resource).toBe("polls");
      expect(listPayload.data.mode).toBe("list");
      expect(listPayload.data.totalAvailable).toBe(2003);
      expect(listPayload.data.count).toBe(3);
      expect(listPayload.data.note).toMatch(/pollId/i);
      expect(listPayload.data.note).toMatch(/politicianId/i);

      const [first, second, third] = listPayload.data.items;
      expect(first?.id).toBe(6844);
      expect(first?.title).toBe(
        "Ablehnung eines Antrags der Linken zur Altersteilzeit (Beschlussempfehlung)",
      );
      expect(first?.date).toBe("2026-12-18");
      expect(first?.accepted).toBe(true);
      expect(first?.legislature).toBe("Bundestag 2025 - 2029");
      expect(first?.topics).toEqual([
        "Arbeit und Beschäftigung",
        "Gesellschaftspolitik, soziale Gruppen",
      ]);
      expect(first?.intro).toBeDefined();
      expect(first?.intro).not.toMatch(/<\/?[a-z]/i);
      expect(first?.intro).not.toContain("&nbsp;");
      expect(first?.intro?.length).toBeLessThanOrEqual(MAX_POLL_LIST_INTRO_CHARS);
      expect(first?.intro?.endsWith("…")).toBe(true);
      expect(first?.url).toBe(
        "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/ablehnung-eines-antrags-der-linken-zur-altersteilzeit-beschlussempfehlung",
      );

      expect(second).toEqual({
        id: 6843,
        title: "Änderungsantrag zur Rentenversicherung",
        date: "2026-12-17",
        accepted: false,
        legislature: "Bundestag 2025 - 2029",
        topics: ["Öffentliche Finanzen, Steuern und Abgaben"],
        intro: "Kurzfassung zur Rentenreform — ohne Mehrheit im Plenum.",
        url: "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/aenderungsantrag-zur-rentenversicherung",
      });

      expect(third).toEqual({
        id: 6842,
        title: "Entschließungsantrag ohne Kurztext",
        date: "2026-12-10",
        accepted: null,
        topics: [],
      });

      const serialized = JSON.stringify(listPayload.data);
      for (const bloatKey of ["field_committees", "field_related_links", "api_url"]) {
        expect(serialized).not.toContain(bloatKey);
      }

      const searchPayload = await callPoliticiansVotesOk<PollsListResponseData>(harness, {
        resource: "polls",
        query: "  Altersteilzeit  ",
        limit: 1,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/polls?range_start=0&range_end=25&sort_by=field_poll_date&sort_direction=desc`,
        `${ABGEORDNETENWATCH_API_BASE_URL}/polls?range_start=0&range_end=25&sort_by=field_poll_date&sort_direction=desc&label%5Bcn%5D=Altersteilzeit`,
      ]);
      expect(searchPayload.data.query).toBe("Altersteilzeit");
      expect(searchPayload.data.count).toBe(1);
      expect(searchPayload.data.items.map((p) => p.id)).toEqual([6844]);
    });
  });

  it("fetches poll detail with aggregated vote tallies, strips HTML intro, and drops raw individual votes", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls }) => {
      const payload = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/polls/6844?related_data=votes`,
      ]);
      expect(payload.source).toBe(ABGEORDNETENWATCH_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        resource: "polls",
        mode: "detail",
        poll: {
          id: 6844,
          title: "Ablehnung eines Antrags der Linken zur Altersteilzeit (Beschlussempfehlung)",
          date: "2026-12-18",
          accepted: true,
          legislature: "Bundestag 2025 - 2029",
          topics: ["Arbeit und Beschäftigung", "Gesellschaftspolitik, soziale Gruppen"],
          intro:
            "Der Bundestag hat über mehrere Anträge zur Altersteilzeit abgestimmt. Die Beschlussempfehlung wurde mit Mehrheit angenommen.",
          tallies: {
            yes: 3,
            no: 2,
            abstain: 1,
            noShow: 1,
            total: 7,
          },
          url: "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/ablehnung-eines-antrags-der-linken-zur-altersteilzeit-beschlussempfehlung",
        },
      });
      expect(payload.data.note).toBeUndefined();

      const serialized = JSON.stringify(payload.data);
      for (const rawKey of ["Sanae Abdi", "Knut Abraham", "maternity_protection", "related_data"]) {
        expect(serialized).not.toContain(rawKey);
      }
    });
  });

  it("attaches an explicit note when poll detail related_data.votes reaches the 1,000-vote embed cap", async () => {
    const cappedVotes = Array.from({ length: ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP }, (_, i) => ({
      id: 700000 + i,
      vote: i < 500 ? "yes" : i < 800 ? "no" : i < 900 ? "abstain" : "no_show",
    }));

    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const payload = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
          resource: "polls",
          pollId: 9001,
        });

        expect(payload.data.poll.tallies).toEqual({
          yes: 500,
          no: 300,
          abstain: 100,
          noShow: 100,
          total: 1000,
        });
        expect(payload.data.note).toBeDefined();
        expect(payload.data.note).toContain("1,000");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "", result: { entity_id: "9001" } },
            data: {
              id: 9001,
              label: "Große Abstimmung am Embed-Limit",
              field_poll_date: "2026-12-01",
              field_accepted: true,
              related_data: { votes: cappedVotes },
            },
          }),
        ),
    );
  });

  it("returns an ID-specific search hint on HTTP 404 or meta not-found for pollId detail lookups", async () => {
    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const httpNotFound = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "polls", pollId: 404999 }),
          "UPSTREAM_CLIENT_ERROR",
        );
        expect(httpNotFound.status).toBe(404);
        expect(httpNotFound.hint).toContain("404999");
        expect(httpNotFound.hint.toLowerCase()).toContain("query");

        const metaNotFound = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, { resource: "polls", pollId: 404888 }),
          "UPSTREAM_CLIENT_ERROR",
        );
        expect(metaNotFound.status).toBe(404);
        expect(metaNotFound.hint).toContain("404888");
        expect(metaNotFound.hint.toLowerCase()).toContain("query");
      },
      (url) => {
        if (url.pathname === "/api/v2/polls/404888") {
          return Promise.resolve(
            jsonResponse({
              meta: {
                status: "error",
                status_message: "There is no poll entity with id 404888",
              },
              data: [],
            }),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
    );
  });

  it("looks up an individual politician vote when both politicianId and pollId are provided under either politicians or polls", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls, fetchMock }) => {
      const fromPoliticians = await callPoliticiansVotesOk<VoteLookupResponseData>(harness, {
        resource: "politicians",
        politicianId: 139064,
        pollId: 6170,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/votes?poll=6170&mandate%5Bentity.politician.entity.id%5D=139064&range_start=0&range_end=25`,
      ]);
      expect(fromPoliticians.cached).toBe(false);
      expect(fromPoliticians.data).toEqual({
        resource: "politicians",
        mode: "vote_lookup",
        politicianId: 139064,
        pollId: 6170,
        found: true,
        count: 1,
        votes: [
          {
            id: 610710,
            vote: "yes",
            mandate: "Robert Habeck (Bundestag 2025 - 2029)",
            fraction: "BÜNDNIS 90/DIE GRÜNEN (Bundestag 2025 - 2029)",
            pollId: 6170,
            pollTitle:
              "Keinen Untersuchungsausschuss zur Aufarbeitung der Corona-Pandemie einsetzen (Beschlussempfehlung)",
            url: "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/keinen-untersuchungsausschuss-zur-aufarbeitung-der-corona-pandemie-einsetzen-beschlussempfehlung",
          },
        ],
      });

      const fromPolls = await callPoliticiansVotesOk<VoteLookupResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        pollId: 6170,
      });
      expect(fromPolls.cached).toBe(true);
      expect(fromPolls.data.resource).toBe("polls");
      expect(fromPolls.data.mode).toBe("vote_lookup");
      expect(fromPolls.data.found).toBe(true);
      expect(fromPolls.data.votes).toEqual(fromPoliticians.data.votes);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("surfaces no_show reasons in vote lookups and returns a non-error found:false response when no vote matches", async () => {
    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const noShow = await callPoliticiansVotesOk<VoteLookupResponseData>(harness, {
          resource: "polls",
          politicianId: 139064,
          pollId: 6146,
        });
        expect(noShow.data.found).toBe(true);
        expect(noShow.data.count).toBe(1);
        expect(noShow.data.votes[0]).toEqual({
          id: 609793,
          vote: "no_show",
          reasonNoShow: "other",
          reasonNoShowOther: "Dienstreise im Ausland",
          mandate: "Robert Habeck (Bundestag 2025 - 2029)",
          fraction: "BÜNDNIS 90/DIE GRÜNEN (Bundestag 2025 - 2029)",
          pollId: 6146,
          pollTitle: "Fortsetzung des Bundeswehreinsatzes vor der libanesischen Küste (UNIFIL)",
          url: "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/fortsetzung-des-bundeswehreinsatzes-vor-der-libanesischen-kueste-unifil",
        });

        const empty = await callPoliticiansVotesOk<VoteLookupResponseData>(harness, {
          resource: "politicians",
          politicianId: 139064,
          pollId: 9999,
        });
        expect(empty.data).toEqual({
          resource: "politicians",
          mode: "vote_lookup",
          politicianId: 139064,
          pollId: 9999,
          found: false,
          count: 0,
          votes: [],
          note: expect.stringContaining("139064"),
        });
        expect(empty.data.note).toContain("9999");
      },
      (url) => {
        if (url.searchParams.get("poll") === "6146") {
          return Promise.resolve(
            jsonResponse({
              meta: { status: "ok", status_message: "", result: { count: 1, total: 1 } },
              data: [
                {
                  id: 609793,
                  mandate: { id: 68570, label: "Robert Habeck (Bundestag 2025 - 2029)" },
                  poll: {
                    id: 6146,
                    label:
                      "Fortsetzung des Bundeswehreinsatzes vor der libanesischen Küste (UNIFIL)",
                    abgeordnetenwatch_url:
                      "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/fortsetzung-des-bundeswehreinsatzes-vor-der-libanesischen-kueste-unifil",
                  },
                  vote: "no_show",
                  reason_no_show: "other",
                  reason_no_show_other: "Dienstreise im Ausland",
                  fraction: {
                    id: 420,
                    label: "BÜNDNIS 90/\u00adDIE GRÜNEN (Bundestag 2025 - 2029)",
                  },
                },
              ],
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "", result: { count: 0, total: 0 } },
            data: [],
          }),
        );
      },
    );
  });

  it("lists a politician's recent votes via resource: 'polls' + politicianId, slices locally, and shares cache across limits", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withAbgeordnetenwatchHarness(async (harness, { requestedUrls, fetchMock }) => {
      const first = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 2,
      });

      expect(requestedUrls).toEqual([
        `${ABGEORDNETENWATCH_API_BASE_URL}/votes?mandate%5Bentity.politician.entity.id%5D=139064&range_start=0&range_end=25`,
      ]);
      expect(first.cached).toBe(false);
      expect(first.data).toEqual({
        resource: "polls",
        mode: "politician_votes",
        politicianId: 139064,
        totalAvailable: 176,
        count: 2,
        votes: [
          {
            id: 610710,
            vote: "yes",
            mandate: "Robert Habeck (Bundestag 2025 - 2029)",
            fraction: "BÜNDNIS 90/DIE GRÜNEN (Bundestag 2025 - 2029)",
            pollId: 6170,
            pollTitle:
              "Keinen Untersuchungsausschuss zur Aufarbeitung der Corona-Pandemie einsetzen (Beschlussempfehlung)",
            url: "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/keinen-untersuchungsausschuss-zur-aufarbeitung-der-corona-pandemie-einsetzen-beschlussempfehlung",
          },
          {
            id: 609793,
            vote: "no_show",
            reasonNoShow: "other",
            reasonNoShowOther: "Dienstreise im Ausland",
            mandate: "Robert Habeck (Bundestag 2025 - 2029)",
            fraction: "BÜNDNIS 90/DIE GRÜNEN (Bundestag 2025 - 2029)",
            pollId: 6146,
            pollTitle: "Fortsetzung des Bundeswehreinsatzes vor der libanesischen Küste (UNIFIL)",
            url: "https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/fortsetzung-des-bundeswehreinsatzes-vor-der-libanesischen-kueste-unifil",
          },
        ],
      });

      vi.advanceTimersByTime(1_799_000);
      const second = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 4,
      });
      expect(second.cached).toBe(true);
      expect(second.data.count).toBe(4);
      expect(second.data.votes.map((v) => v.vote)).toEqual(["yes", "no_show", "no", "abstain"]);
      expect(second.data.votes[3]).toEqual({
        id: 608500,
        vote: "abstain",
        mandate: "Robert Habeck (Bundestag 2025 - 2029)",
        pollId: 6120,
        pollTitle: "Verlängerung der Mietpreisbremse",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const refreshed = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 1,
      });
      expect(refreshed.cached).toBe(false);
      expect(refreshed.data.count).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("caches poll list and poll detail for 1800s and shares poll list cache across different limit values", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      const list1 = await callPoliticiansVotesOk<PollsListResponseData>(harness, {
        resource: "polls",
        limit: 1,
      });
      expect(list1.cached).toBe(false);
      expect(list1.data.count).toBe(1);

      const detail1 = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });
      expect(detail1.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(1_799_000);
      const list2 = await callPoliticiansVotesOk<PollsListResponseData>(harness, {
        resource: "polls",
        limit: 3,
      });
      expect(list2.cached).toBe(true);
      expect(list2.data.count).toBe(3);

      const detail2 = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });
      expect(detail2.cached).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(2_000);
      const detail3 = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });
      expect(detail3.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  it("handles poll detail with empty PHP array related_data and does not cache meta.status error envelopes on polls or votes", async () => {
    let voteAttempts = 0;

    await withAbgeordnetenwatchHarness(
      async (harness, { fetchMock }) => {
        const emptyTallies = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
          resource: "polls",
          pollId: 7001,
        });
        expect(emptyTallies.data.poll.tallies).toEqual({
          yes: 0,
          no: 0,
          abstain: 0,
          noShow: 0,
          total: 0,
        });
        expect(emptyTallies.data.note).toBeUndefined();

        const firstVoteErr = expectAbgeordnetenwatchError(
          await callPoliticiansVotes(harness, {
            resource: "polls",
            politicianId: 139064,
            pollId: 6170,
          }),
          "UPSTREAM_SERVER_ERROR",
        );
        expect(firstVoteErr.status).toBe(502);

        const retryVoteOk = await callPoliticiansVotesOk<VoteLookupResponseData>(harness, {
          resource: "polls",
          politicianId: 139064,
          pollId: 6170,
        });
        expect(retryVoteOk.cached).toBe(false);
        expect(retryVoteOk.data.found).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(3);
      },
      (url) => {
        if (url.pathname === "/api/v2/polls/7001") {
          return Promise.resolve(
            jsonResponse({
              meta: { status: "ok", status_message: "", result: [] },
              data: {
                id: 7001,
                label: "Abstimmung ohne eingebettete Stimmen",
                field_poll_date: null,
                field_accepted: null,
                related_data: [],
              },
            }),
          );
        }
        voteAttempts += 1;
        return voteAttempts === 1
          ? Promise.resolve(jsonResponse(FIXTURES.apiError))
          : Promise.resolve(jsonResponse(FIXTURES.voteLookup));
      },
    );
  });

  it("gives an actionable hint referencing resource 'polls' and politicianId when pollId is passed alone with resource: 'politicians'", async () => {
    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      const error = expectAbgeordnetenwatchError(
        await callPoliticiansVotes(harness, { resource: "politicians", pollId: 6844 }),
        "INVALID_INPUT",
      );
      const detail = `${error.hint} ${error.issues?.map((i) => `${i.path}:${i.message}`).join(" ") ?? ""}`;
      expect(detail).toMatch(/polls/i);
      expect(detail).toMatch(/politicianId/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("keeps oversized politician_votes responses strictly within maxResponseChars with synchronized count", async () => {
    const longTitle = "Namentliche Abstimmung über ein umfangreiches Gesetzespaket ".repeat(15);
    const oversizedVotes = Array.from({ length: 25 }, (_, idx) => ({
      id: 900000 + idx,
      vote: "yes",
      mandate: { id: 68570, label: `Abgeordnete Person ${idx + 1} (Bundestag 2025 - 2029)` },
      fraction: { id: 420, label: "Fraktion Musterpartei (Bundestag 2025 - 2029)" },
      poll: {
        id: 8000 + idx,
        label: `${longTitle} #${idx + 1}`,
        abgeordnetenwatch_url: `https://www.abgeordnetenwatch.de/bundestag/21/abstimmungen/poll-${idx + 1}`,
      },
    }));

    await withAbgeordnetenwatchHarness(
      async (harness) => {
        const result = await callPoliticiansVotes(harness, {
          resource: "polls",
          politicianId: 139064,
          limit: 25,
        });
        expect(result.isError).toBeUndefined();
        const text = getToolText(result);
        expect(text.length).toBeLessThanOrEqual(harness.ctx.config.maxResponseChars);

        const payload =
          parseToolPayload<PoliticiansVotesEnvelope<PoliticianVotesResponseData>>(result);
        expect(payload.truncated).toBe(true);
        expect(payload.data.votes.length).toBeGreaterThan(0);
        expect(payload.data.votes.length).toBeLessThan(25);
        expect(payload.data.count).toBe(payload.data.votes.length);
      },
      () =>
        Promise.resolve(
          jsonResponse({
            meta: { status: "ok", status_message: "", result: { count: 25, total: 25 } },
            data: oversizedVotes,
          }),
        ),
    );
  });
});
