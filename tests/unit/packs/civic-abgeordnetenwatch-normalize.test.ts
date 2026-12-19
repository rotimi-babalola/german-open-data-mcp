import { describe, expect, it } from "vitest";
import { UpstreamHttpError } from "../../../src/core/errors.js";
import {
  cleanAbgeordnetenwatchText,
  extractTotalAvailable,
  normalizeCommitteeList,
  normalizePoliticianDetail,
  normalizePoliticianList,
  politicianDetailEnvelopeSchema,
  politiciansListEnvelopeSchema,
  rawPoliticianDetailSchema,
} from "../../../src/packs/business-civic/abgeordnetenwatch-normalize.js";
import {
  normalizePollDetail,
  normalizePollList,
  normalizeVoteList,
  rawPollDetailSchema,
} from "../../../src/packs/business-civic/abgeordnetenwatch-polls-normalize.js";

function parseDetail(input: Record<string, unknown>) {
  return normalizePoliticianDetail(rawPoliticianDetailSchema.parse(input));
}

describe("abgeordnetenwatch-normalize helpers", () => {
  it("strips soft hyphens and collapses whitespace in cleanAbgeordnetenwatchText", () => {
    expect(cleanAbgeordnetenwatchText("  BÜNDNIS 90/\u00adDIE   GRÜNEN  ")).toBe(
      "BÜNDNIS 90/DIE GRÜNEN",
    );
    expect(cleanAbgeordnetenwatchText(" \u00ad \t ")).toBeUndefined();
    expect(cleanAbgeordnetenwatchText(null)).toBeUndefined();
    expect(cleanAbgeordnetenwatchText(undefined)).toBeUndefined();
  });

  it("resolves politician detail name from label or first_name/last_name and rejects nameless payloads", () => {
    const fromParts = parseDetail({
      id: 100,
      label: "   ",
      first_name: "Anna",
      last_name: "Beispiel",
      year_of_birth: 0,
      related_data: [],
    });
    expect(fromParts.politician).toEqual({
      id: 100,
      name: "Anna Beispiel",
      questionsAsked: 0,
      questionsAnswered: 0,
    });
    expect(fromParts.mandates).toEqual([]);

    const nameless = rawPoliticianDetailSchema.safeParse({
      id: 101,
      label: "   ",
      first_name: null,
      last_name: "",
    });
    expect(nameless.success).toBe(false);
  });

  it("sorts an active Landtag 2022 - 2027 mandate above an early-resigned Bundestag 2025 - 2029 mandate", () => {
    const result = parseDetail({
      id: 3001,
      label: "Früh Ausgeschieden",
      related_data: {
        all_candidacies_mandates: [
          {
            id: 10,
            type: "mandate",
            parliament_period: { id: 161, label: "Bundestag 2025 - 2029" },
            start_date: "2025-03-25",
            end_date: "2025-08-31",
          },
          {
            id: 20,
            type: "mandate",
            parliament_period: { id: 140, label: "Landtag 2022 - 2027" },
            start_date: "2022-06-01",
            end_date: null,
          },
        ],
      },
    });

    expect(result.mandates.map((m) => m.id)).toEqual([20, 10]);
  });

  it("sorts a full Bundestag 2021 - 2025 term above a brief resigned Landtag 2022 - 2027 mandate", () => {
    const result = parseDetail({
      id: 3002,
      label: "Kurz Mandat",
      related_data: {
        all_candidacies_mandates: [
          {
            id: 10,
            type: "mandate",
            parliament_period: { id: 140, label: "Landtag 2022 - 2027" },
            start_date: "2022-06-07",
            end_date: "2022-06-14",
          },
          {
            id: 20,
            type: "mandate",
            parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
            start_date: null,
            end_date: null,
          },
        ],
      },
    });

    expect(result.mandates.map((m) => m.id)).toEqual([20, 10]);
  });

  it("breaks same-year ties by periodYear and active status so newer-legislature resignations stay above prior full terms", () => {
    const result = parseDetail({
      id: 3003,
      label: "Übergangsjahr",
      related_data: {
        all_candidacies_mandates: [
          {
            id: 1,
            type: "mandate",
            parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
            end_date: "2025-01-15",
          },
          {
            id: 2,
            type: "mandate",
            parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
            end_date: null,
          },
          {
            id: 3,
            type: "mandate",
            parliament_period: { id: 161, label: "Bundestag 2025 - 2029" },
            start_date: "2025-03-25",
            end_date: "2025-08-31",
          },
        ],
      },
    });

    expect(result.mandates.map((m) => m.id)).toEqual([3, 2, 1]);
  });

  it("never vaults undated periods above dated mandates and falls back to startDate year then periodId", () => {
    const result = parseDetail({
      id: 3004,
      label: "Undatiert Beispiel",
      related_data: {
        all_candidacies_mandates: [
          {
            id: 1,
            type: "mandate",
            parliament_period: { id: 50, label: "Bundestag ohne Jahr Alt" },
            start_date: null,
            end_date: null,
          },
          {
            id: 2,
            type: "mandate",
            parliament_period: { id: 90, label: "Bundestag ohne Jahr Neu" },
            start_date: null,
            end_date: null,
          },
          {
            id: 3,
            type: "mandate",
            parliament_period: { id: 40, label: "Landtag ohne Jahr mit Start" },
            start_date: "2024-03-01",
            end_date: null,
          },
          {
            id: 4,
            type: "mandate",
            parliament_period: { id: 161, label: "Bundestag 2025 - 2029" },
            start_date: null,
            end_date: null,
          },
        ],
      },
    });

    expect(result.mandates.map((m) => m.id)).toEqual([4, 3, 2, 1]);
  });

  it("defaults null or blank mandate type to 'unknown' (sorted below 'mandate') and ignores unrequested related_data keys", () => {
    const unknownTypeResult = parseDetail({
      id: 3005,
      label: "Typ Beispiel",
      related_data: {
        all_candidacies_mandates: [
          {
            id: 10,
            type: null,
            parliament_period: { id: 161, label: "Bundestag 2025 - 2029" },
          },
          {
            id: 20,
            type: "   ",
            parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
          },
          {
            id: 30,
            type: "mandate",
            parliament_period: { id: 111, label: "Bundestag 2017 - 2021" },
          },
        ],
      },
    });

    expect(unknownTypeResult.mandates.map((m) => ({ id: m.id, type: m.type }))).toEqual([
      { id: 30, type: "mandate" },
      { id: 10, type: "unknown" },
      { id: 20, type: "unknown" },
    ]);

    const legacyKeyOnly = parseDetail({
      id: 3006,
      label: "Legacy Key Ignored",
      related_data: {
        candidacies_mandates: [
          {
            id: 99,
            type: "mandate",
            parliament_period: { id: 161, label: "Bundestag 2025 - 2029" },
          },
        ],
      },
    });
    expect(legacyKeyOnly.mandates).toEqual([]);
  });

  it("applies intra-period tie-breakers, deduplicates mandate IDs, and selects the preferred fraction membership", () => {
    const result = parseDetail({
      id: 2002,
      label: "Tie-Breaker Beispiel",
      related_data: {
        all_candidacies_mandates: [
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
              { label: "Alt", valid_from: "2021-10-26", valid_until: "2022-01-01" },
              { label: "Fraktionslos", valid_from: "2022-01-02", valid_until: "2024-06-30" },
            ],
          },
          {
            id: 30,
            type: "mandate",
            parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
            start_date: "2022-02-01",
            end_date: "2024-06-30",
            fraction_membership: [
              null,
              { label: "  ", fraction: { label: "  " } },
              {
                label: null,
                fraction: { label: "SPD" },
                valid_from: "2022-02-01",
                valid_until: null,
              },
              { label: "Früher", valid_from: "2021-10-26", valid_until: null },
            ],
          },
          {
            id: 30,
            type: "mandate",
            parliament_period: { id: 132, label: "Bundestag 2021 - 2025" },
          },
          {
            id: 50,
            type: "mandate",
            parliament_period: null,
          },
        ],
      },
    });

    expect(result.mandates).toEqual([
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
  });

  it("maps parameter and related_data errors to HTTP 400 before not-found patterns, and maps unknown errors to 502", () => {
    const parseEnvelopeError = (statusMessage: string | null): UpstreamHttpError => {
      try {
        politicianDetailEnvelopeSchema.parse({
          meta: { status: "error", status_message: statusMessage },
          data: [],
        });
      } catch (error) {
        expect(error).toBeInstanceOf(UpstreamHttpError);
        return error as UpstreamHttpError;
      }
      throw new Error("Expected UpstreamHttpError");
    };

    expect(parseEnvelopeError("Parameter 'foo' not found").status).toBe(400);
    expect(parseEnvelopeError("Related data 'candidacies_mandates' does not exist").status).toBe(
      400,
    );
    expect(parseEnvelopeError("There is no politician entity with id 999999").status).toBe(404);
    expect(parseEnvelopeError("Entity not found").status).toBe(404);
    expect(parseEnvelopeError(null).status).toBe(502);
    expect(parseEnvelopeError("Temporary upstream outage").status).toBe(502);
  });

  it("extracts totalAvailable and drops nameless list entries cleanly", () => {
    const parsed = politiciansListEnvelopeSchema.parse({
      meta: { status: "ok", status_message: "", result: { total: 15, count: 2 } },
      data: [
        { id: 1, label: "   ", first_name: null, last_name: null },
        { id: 2, first_name: "Max", last_name: "Muster", statistic_questions: "7" },
      ],
    });
    expect(extractTotalAvailable(parsed.meta)).toBe(15);
    expect(normalizePoliticianList(parsed.data)).toEqual([
      { id: 2, name: "Max Muster", questionsAsked: 7, questionsAnswered: 0 },
    ]);

    expect(
      normalizeCommitteeList([
        { id: 1, label: "  " },
        {
          id: 2,
          label: "Finanz\u00adausschuss",
          field_topics: [{ label: "Finanzen" }, { label: "Finanzen" }],
        },
      ]),
    ).toEqual([{ id: 2, name: "Finanzausschuss", topics: ["Finanzen"] }]);
  });

  it("normalizes poll lists and poll detail tallies, skipping blank titles and unknown embedded vote values", () => {
    expect(
      normalizePollList([
        { id: 1, label: "   " },
        {
          id: 2,
          label: "Haushalts\u00adgesetz",
          field_poll_date: "2026-11-10",
          field_accepted: true,
          field_intro: "<p>   </p>",
          abgeordnetenwatch_url: "javascript:alert(1)",
        },
      ]),
    ).toEqual([
      {
        id: 2,
        title: "Haushaltsgesetz",
        date: "2026-11-10",
        accepted: true,
        topics: [],
      },
    ]);

    const detail = normalizePollDetail(
      rawPollDetailSchema.parse({
        id: 10,
        label: "Test Poll",
        related_data: {
          votes: [
            null,
            { id: 1, vote: "YES" },
            { id: 2, vote: "no" },
            { id: 3, vote: "abstain" },
            { id: 4, vote: "no_show" },
            { id: 5, vote: "unexpected" },
            { id: 6, vote: null },
          ],
        },
      }),
    );
    expect(detail.reachedVoteCap).toBe(false);
    expect(detail.poll.tallies).toEqual({
      yes: 1,
      no: 1,
      abstain: 1,
      noShow: 1,
      total: 4,
    });
  });

  it("deduplicates votes by id, applies fallbackPollId, skips votes without pollId, and falls back across non-http URLs", () => {
    const normalized = normalizeVoteList(
      [
        {
          id: 100,
          vote: "yes",
          poll: null,
          abgeordnetenwatch_url: "ftp://invalid.example.com/poll",
        },
        {
          id: 100,
          vote: "no",
          poll: { id: 500, label: "Duplicate Ignored" },
        },
        {
          id: 101,
          vote: "abstain",
          abgeordnetenwatch_url: "ftp://invalid.example.com/vote-101",
          poll: {
            id: 501,
            label: "Zweite Abstimmung",
            abgeordnetenwatch_url: "https://www.abgeordnetenwatch.de/poll/501",
          },
        },
      ],
      500,
    );
    expect(normalized).toEqual([
      { id: 100, vote: "yes", pollId: 500 },
      {
        id: 101,
        vote: "abstain",
        pollId: 501,
        pollTitle: "Zweite Abstimmung",
        url: "https://www.abgeordnetenwatch.de/poll/501",
      },
    ]);

    expect(normalizeVoteList([{ id: 200, vote: "yes", poll: null }])).toEqual([]);
  });
});
