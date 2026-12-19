import { expect, vi } from "vitest";
import {
  ABGEORDNETENWATCH_SOURCE,
  politiciansVotesTool,
  type PoliticiansVotesResponseData,
} from "../../src/packs/business-civic/abgeordnetenwatch.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "./mcp-tool-harness.js";

export interface PoliticiansVotesEnvelope<T = PoliticiansVotesResponseData> {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: T;
}

export interface ErrorEnvelope {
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

interface PoliticianVotesFixture {
  meta: Record<string, unknown>;
  data: Array<{ id: number; poll?: { id?: number } } & Record<string, unknown>>;
}

export const ABGEORDNETENWATCH_FIXTURES = {
  politicians: loadJsonFixture("business-civic/abgeordnetenwatch-politicians.json"),
  politicianDetail: loadJsonFixture("business-civic/abgeordnetenwatch-politician-detail.json"),
  committees: loadJsonFixture("business-civic/abgeordnetenwatch-committees.json"),
  polls: loadJsonFixture("business-civic/abgeordnetenwatch-polls.json"),
  pollDetail: loadJsonFixture("business-civic/abgeordnetenwatch-poll-detail.json"),
  voteLookup: loadJsonFixture("business-civic/abgeordnetenwatch-votes-lookup.json"),
  politicianVotes: loadJsonFixture(
    "business-civic/abgeordnetenwatch-politician-votes.json",
  ) as PoliticianVotesFixture,
  apiError: loadJsonFixture("business-civic/abgeordnetenwatch-error.json"),
};

function createAbgeordnetenwatchHarness() {
  return createToolTestHarness({
    packId: "civic",
    tools: [politiciansVotesTool],
    serverName: "test-civic-abgeordnetenwatch",
  });
}

export type AbgeordnetenwatchHarness = Awaited<ReturnType<typeof createAbgeordnetenwatchHarness>>;

export function createAbgeordnetenwatchFetchMock(responder?: (url: URL) => Promise<Response>) {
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
      return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.politicians));
    }
    if (/^\/api\/v2\/politicians\/\d+$/.test(url.pathname)) {
      return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.politicianDetail));
    }
    if (url.pathname === "/api/v2/committees") {
      return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.committees));
    }
    if (url.pathname === "/api/v2/polls") {
      return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.polls));
    }
    if (/^\/api\/v2\/polls\/\d+$/.test(url.pathname)) {
      return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.pollDetail));
    }
    if (url.pathname === "/api/v2/votes") {
      if (url.searchParams.has("poll")) {
        return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.voteLookup));
      }
      return Promise.resolve(jsonResponse(ABGEORDNETENWATCH_FIXTURES.politicianVotes));
    }
    return Promise.resolve(jsonResponse({ message: "not found" }, 404));
  });

  return { fetchMock, requestedUrls };
}

export type AbgeordnetenwatchFetchMock = ReturnType<typeof createAbgeordnetenwatchFetchMock>;

export async function withAbgeordnetenwatchHarness(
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

export function callPoliticiansVotes(
  harness: AbgeordnetenwatchHarness,
  args: Record<string, unknown>,
) {
  return harness.client.callTool({ name: "de_politicians_votes", arguments: args });
}

export async function callPoliticiansVotesOk<T = PoliticiansVotesResponseData>(
  harness: AbgeordnetenwatchHarness,
  args: Record<string, unknown>,
): Promise<PoliticiansVotesEnvelope<T>> {
  const result = await callPoliticiansVotes(harness, args);
  expect(result.isError).toBeUndefined();
  return parseToolPayload<PoliticiansVotesEnvelope<T>>(result);
}

export function expectAbgeordnetenwatchError(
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
