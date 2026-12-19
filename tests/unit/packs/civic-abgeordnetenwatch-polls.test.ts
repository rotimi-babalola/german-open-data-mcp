import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ABGEORDNETENWATCH_API_BASE_URL,
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_SOURCE,
  MAX_POLL_LIST_INTRO_CHARS,
  type PollDetailResponseData,
  type PoliticianVotesResponseData,
  type PollsListResponseData,
  type VoteLookupResponseData,
} from "../../../src/packs/business-civic/abgeordnetenwatch.js";
import {
  ABGEORDNETENWATCH_FIXTURES,
  callPoliticiansVotes,
  callPoliticiansVotesOk,
  expectAbgeordnetenwatchError,
  withAbgeordnetenwatchHarness,
  type PoliticiansVotesEnvelope,
} from "../../helpers/abgeordnetenwatch-test-helpers.js";
import { getToolText, jsonResponse, parseToolPayload } from "../../helpers/mcp-tool-harness.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("de_politicians_votes polls, tallies, and votes via McpServer + InMemoryTransport", () => {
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
    const noShowFixtureEntries = ABGEORDNETENWATCH_FIXTURES.politicianVotes.data.filter(
      (entry) => entry.poll?.id === 6146,
    );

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
        const matching = url.searchParams.get("poll") === "6146" ? noShowFixtureEntries : [];
        return Promise.resolve(
          jsonResponse({
            meta: {
              status: "ok",
              status_message: "",
              result: { count: matching.length, total: matching.length },
            },
            data: matching,
          }),
        );
      },
    );
  });

  it("lists a politician's recent votes via resource: 'polls' + politicianId and slices locally", async () => {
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

      const expanded = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 4,
      });
      expect(expanded.cached).toBe(true);
      expect(expanded.data.count).toBe(4);
      expect(expanded.data.votes.map((v) => v.vote)).toEqual(["yes", "no_show", "no", "abstain"]);
      expect(expanded.data.votes[3]).toEqual({
        id: 608500,
        vote: "abstain",
        mandate: "Robert Habeck (Bundestag 2025 - 2029)",
        pollId: 6120,
        pollTitle: "Verlängerung der Mietpreisbremse",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("caches poll list, poll detail, and politician votes for 1800s and shares list caches across limit values", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));

    await withAbgeordnetenwatchHarness(async (harness, { fetchMock }) => {
      const list1 = await callPoliticiansVotesOk<PollsListResponseData>(harness, {
        resource: "polls",
        limit: 1,
      });
      const detail1 = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });
      const votes1 = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 1,
      });
      expect(list1.cached).toBe(false);
      expect(detail1.cached).toBe(false);
      expect(votes1.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      vi.advanceTimersByTime(1_799_000);
      const list2 = await callPoliticiansVotesOk<PollsListResponseData>(harness, {
        resource: "polls",
        limit: 3,
      });
      const detail2 = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });
      const votes2 = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 4,
      });
      expect(list2.cached).toBe(true);
      expect(list2.data.count).toBe(3);
      expect(detail2.cached).toBe(true);
      expect(votes2.cached).toBe(true);
      expect(votes2.data.count).toBe(4);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      vi.advanceTimersByTime(2_000);
      const detail3 = await callPoliticiansVotesOk<PollDetailResponseData>(harness, {
        resource: "polls",
        pollId: 6844,
      });
      const votes3 = await callPoliticiansVotesOk<PoliticianVotesResponseData>(harness, {
        resource: "polls",
        politicianId: 139064,
        limit: 1,
      });
      expect(detail3.cached).toBe(false);
      expect(votes3.cached).toBe(false);
      expect(votes3.data.count).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(5);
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
          ? Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.apiError))
          : Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.voteLookup));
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
