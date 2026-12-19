import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY_TOOL_ANNOTATIONS } from "../../../src/core/registry.js";
import {
  EU_VIES_COUNTRY_CODES,
  VIES_ENDPOINT_URL,
  VIES_SOURCE,
  checkVatTool,
  type CheckVatResponseData,
} from "../../../src/packs/business-civic/vies.js";
import {
  createToolTestHarness,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
} from "../../helpers/mcp-tool-harness.js";

interface CheckVatEnvelope {
  source: string;
  cached: boolean;
  retrievedAt: string;
  truncated?: boolean;
  data: CheckVatResponseData;
}

interface ErrorEnvelope {
  source?: string;
  retrievedAt: string;
  error: {
    code: string;
    message: string;
    hint: string;
    status?: number;
    retryAfterSeconds?: number;
    issues?: Array<{ path: string; message: string }>;
  };
}

interface RecordedRequest {
  url: string;
  method: string;
  contentType: string | null;
  body: unknown;
}

const FIXTURES = {
  validDe: loadJsonFixture("business-civic/vies-valid-de.json"),
  validAt: loadJsonFixture("business-civic/vies-valid-at.json"),
  validNl: loadJsonFixture("business-civic/vies-valid-nl.json"),
  invalidDe: loadJsonFixture("business-civic/vies-invalid-de.json"),
  msUnavailable: loadJsonFixture("business-civic/vies-error-ms-unavailable.json"),
  rateLimited: loadJsonFixture("business-civic/vies-error-rate-limited.json"),
};

type ViesResponder = (payload: { countryCode: string; vatNumber: string }) => Promise<Response>;

function createViesHarness() {
  return createToolTestHarness({
    packId: "business",
    tools: [checkVatTool],
    serverName: "test-business-vies",
  });
}

type ViesHarness = Awaited<ReturnType<typeof createViesHarness>>;

function createViesFetchMock(responder?: ViesResponder) {
  const requests: RecordedRequest[] = [];

  const fetchMock = vi.fn().mockImplementation((input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    const parsedBody: unknown =
      rawBody !== undefined ? (JSON.parse(rawBody) as unknown) : undefined;

    requests.push({
      url,
      method,
      contentType: headers.get("content-type"),
      body: parsedBody,
    });

    if (url !== VIES_ENDPOINT_URL) {
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }

    const bodyObj = parsedBody as { countryCode: string; vatNumber: string };
    if (responder !== undefined) {
      return responder(bodyObj);
    }

    if (bodyObj.countryCode === "AT" && bodyObj.vatNumber === "U18522105") {
      return Promise.resolve(jsonResponse(FIXTURES.validAt));
    }
    if (bodyObj.countryCode === "NL" && bodyObj.vatNumber === "123456789B01") {
      return Promise.resolve(jsonResponse(FIXTURES.validNl));
    }
    if (bodyObj.countryCode === "DE" && bodyObj.vatNumber === "129274202") {
      return Promise.resolve(jsonResponse(FIXTURES.validDe));
    }
    if (bodyObj.countryCode === "DE" && bodyObj.vatNumber === "123456789") {
      return Promise.resolve(jsonResponse(FIXTURES.invalidDe));
    }

    return Promise.resolve(
      jsonResponse({
        countryCode: bodyObj.countryCode,
        vatNumber: bodyObj.vatNumber,
        requestDate: "2026-12-19T10:15:00.000Z",
        valid: true,
        requestIdentifier: "",
        name: "---",
        address: "---",
      }),
    );
  });

  return { fetchMock, requests };
}

type ViesFetchMock = ReturnType<typeof createViesFetchMock>;

async function withViesHarness(
  fn: (harness: ViesHarness, net: ViesFetchMock) => Promise<void>,
  responder?: ViesResponder,
): Promise<void> {
  const net = createViesFetchMock(responder);
  vi.stubGlobal("fetch", net.fetchMock);
  const harness = await createViesHarness();
  try {
    await fn(harness, net);
  } finally {
    await harness.close();
  }
}

function callCheckVat(harness: ViesHarness, args: Record<string, unknown>) {
  return harness.client.callTool({ name: "eu_check_vat", arguments: args });
}

async function callCheckVatOk(
  harness: ViesHarness,
  args: Record<string, unknown>,
): Promise<CheckVatEnvelope> {
  const result = await callCheckVat(harness, args);
  expect(result.isError).toBeUndefined();
  return parseToolPayload<CheckVatEnvelope>(result);
}

function expectCheckVatError(
  result:
    Awaited<ReturnType<typeof callCheckVat>> | Awaited<ReturnType<typeof checkVatTool.execute>>,
  expectedCode: string,
): ErrorEnvelope["error"] {
  expect(result.isError).toBe(true);
  const payload = parseToolPayload<ErrorEnvelope>(result);
  expect(payload.source).toBe(VIES_SOURCE);
  expect(payload.error.code).toBe(expectedCode);
  return payload.error;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("eu_check_vat via real McpServer + InMemoryTransport + createHttpClient", () => {
  it("registers eu_check_vat with read-only annotations and flat vatId input schema", async () => {
    await withViesHarness(async (harness) => {
      expect(harness.summary.activePacks).toEqual(["business"]);
      expect(harness.summary.registeredTools).toEqual(["eu_check_vat"]);

      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe("eu_check_vat");
      expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);

      const props = tools[0]?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {})).toEqual(["vatId"]);
    });
  });

  it.each<[string, string, string]>([
    ["DE 123 456 789", "DE", "123456789"],
    ["de-123.456.789", "DE", "123456789"],
    ["de–123—456.789", "DE", "123456789"],
    ["AT U18522105", "AT", "U18522105"],
    ["at-u185.221.05", "AT", "U18522105"],
    ["NL 123456789B01", "NL", "123456789B01"],
    ["EL 094014201", "EL", "094014201"],
    ["XI 123456789", "XI", "123456789"],
    ["IE 6433435+W", "IE", "6433435+W"],
    ["IE 6433435*W", "IE", "6433435*W"],
  ])(
    "normalizes formatted vatId %s and sends POST JSON { countryCode: %s, vatNumber: %s }",
    async (vatId, expectedCountryCode, expectedVatNumber) => {
      await withViesHarness(async (harness, { requests }) => {
        const payload = await callCheckVatOk(harness, { vatId });
        expect(payload.source).toBe(VIES_SOURCE);
        expect(payload.cached).toBe(false);
        expect(payload.data.countryCode).toBe(expectedCountryCode);
        expect(payload.data.vatNumber).toBe(expectedVatNumber);

        expect(requests).toHaveLength(1);
        expect(requests[0]).toEqual({
          url: VIES_ENDPOINT_URL,
          method: "POST",
          contentType: "application/json",
          body: {
            countryCode: expectedCountryCode,
            vatNumber: expectedVatNumber,
          },
        });
      });
    },
  );

  it("returns normalized traderName and single-line traderAddress for valid AT lookup without note", async () => {
    await withViesHarness(async (harness) => {
      const payload = await callCheckVatOk(harness, { vatId: "AT U18522105" });
      expect(payload.source).toBe(VIES_SOURCE);
      expect(payload.cached).toBe(false);
      expect(payload.data).toEqual({
        countryCode: "AT",
        vatNumber: "U18522105",
        valid: true,
        requestDate: "2026-12-19T10:12:37.238Z",
        requestIdentifier: "",
        traderName: "KSR Group GmbH",
        traderAddress: "Im Wirtschaftspark 15, AT-3494 Gedersdorf",
      });
      expect(payload.data).not.toHaveProperty("note");
      expect(payload.data).not.toHaveProperty("viesApproximate");
      expect(payload.data).not.toHaveProperty("originalVatNumber");
    });
  });

  it("normalizes multi-line whitespace-heavy NL isValid response and drops viesApproximate", async () => {
    await withViesHarness(async (harness) => {
      const payload = await callCheckVatOk(harness, { vatId: "NL 123456789B01" });
      expect(payload.data).toEqual({
        countryCode: "NL",
        vatNumber: "123456789B01",
        valid: true,
        requestDate: "2026-12-19T10:14:00.000Z",
        requestIdentifier: "WAPIAAAAZ1234567",
        traderName: "EXAMPLE LOGISTICS B.V.",
        traderAddress: "HERENGRACHT 420, 1017 BZ AMSTERDAM",
      });
      expect(payload.data).not.toHaveProperty("note");
      expect(payload.data).not.toHaveProperty("viesApproximate");
      expect(payload.data).not.toHaveProperty("originalVatNumber");
    });
  });

  it("accepts all 28 authoritative EU VIES jurisdiction prefixes (27 EU Member States with EL + XI)", async () => {
    expect(EU_VIES_COUNTRY_CODES).toHaveLength(28);

    await withViesHarness(async (harness, { requests }) => {
      for (const prefix of EU_VIES_COUNTRY_CODES) {
        const payload = await callCheckVatOk(harness, { vatId: `${prefix} 12345678` });
        expect(payload.data.countryCode).toBe(prefix);
        expect(payload.data.vatNumber).toBe("12345678");
      }
      expect(requests).toHaveLength(28);
    });
  });

  it("rejects GR prefix pre-network with a targeted hint pointing to EL", async () => {
    await withViesHarness(async (harness, { fetchMock }) => {
      const error = expectCheckVatError(
        await callCheckVat(harness, { vatId: "GR123456789" }),
        "INVALID_INPUT",
      );
      expect(error.hint).toContain("EL");
      expect(error.message).toContain("EL");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("rejects GB prefix pre-network with a targeted Brexit hint pointing to XI", async () => {
    await withViesHarness(async (harness, { fetchMock }) => {
      const error = expectCheckVatError(
        await callCheckVat(harness, { vatId: "GB123456789" }),
        "INVALID_INPUT",
      );
      expect(error.hint).toContain("XI");
      expect(error.message).toContain("XI");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it.each<[string, string]>([
    ["US non-EU prefix", "US123456789"],
    ["CH non-EU prefix", "CH123456789"],
    ["NO non-EU prefix", "NO999999999"],
    ["JP non-EU prefix", "JP123456789"],
    ["unknown XX prefix", "XX123456789"],
    ["empty string", ""],
    ["whitespace only", "   "],
    ["separators only", " - . – — "],
    ["bare country prefix", "DE"],
    ["bare prefix with separators", "DE - . "],
    ["missing country prefix", "123456789"],
    ["single letter only", "D"],
    ["body shorter than 2 chars", "DE1"],
    ["body longer than 15 chars", "DE1234567890123456"],
    ["slash punctuation", "DE 123/456789"],
    ["underscore punctuation", "DE_123456789"],
    ["exclamation mark", "DE 123!456789"],
    ["non-ASCII character", "DE 123ß456789"],
    ["Unicode ligature prefix", "ﬁ123456789"],
  ])("rejects invalid vatId (%s: %j) pre-network with INVALID_INPUT", async (_label, vatId) => {
    await withViesHarness(async (harness, { fetchMock }) => {
      const error = expectCheckVatError(await callCheckVat(harness, { vatId }), "INVALID_INPUT");
      expect(error.hint.length).toBeGreaterThan(0);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("omits '---' sentinels and attaches a Germany-specific privacy note for valid DE lookups", async () => {
    await withViesHarness(async (harness) => {
      const payload = await callCheckVatOk(harness, { vatId: "DE 129 274 202" });
      expect(payload.data.countryCode).toBe("DE");
      expect(payload.data.vatNumber).toBe("129274202");
      expect(payload.data.valid).toBe(true);
      expect(payload.data.requestDate).toBe("2026-12-19T10:13:14.465Z");
      expect(payload.data.requestIdentifier).toBe("");
      expect(payload.data).not.toHaveProperty("traderName");
      expect(payload.data).not.toHaveProperty("traderAddress");
      expect(payload.data.note).toBeDefined();
      expect(payload.data.note).toContain("Germany");
      expect(payload.data.note).toContain("DE");
      expect(payload.data.note?.toLowerCase()).toContain("privacy");
    });
  });

  it("attaches a Member State privacy/policy note when a non-DE Member State omits both trader fields", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "ES A12345674" });
        expect(payload.data.valid).toBe(true);
        expect(payload.data.requestIdentifier).toBe("");
        expect(payload.data).not.toHaveProperty("traderName");
        expect(payload.data).not.toHaveProperty("traderAddress");
        expect(payload.data.note).toBeDefined();
        expect(payload.data.note).toContain("ES");
        expect(payload.data.note).not.toContain("Germany");
        expect(payload.data.note?.toLowerCase()).toContain("privacy");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            isValid: true,
            requestDate: "2026-12-19T10:15:00.000Z",
            userError: "VALID",
            requestIdentifier: null,
            name: "  ---  ",
            address: "   \n  ",
          }),
        ),
    );
  });

  it("attaches a single-field omission note when only traderName is omitted on a valid lookup", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "FR 40303265045" });
        expect(payload.data.valid).toBe(true);
        expect(payload.data).not.toHaveProperty("traderName");
        expect(payload.data.traderAddress).toBe("10 RUE DE LA PAIX, 75002 PARIS");
        expect(payload.data.note).toBeDefined();
        expect(payload.data.note).toContain("FR");
        expect(payload.data.note?.toLowerCase()).toContain("name");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            requestDate: "2026-12-19T10:15:00.000Z",
            name: " --- ",
            address: "10 RUE DE LA PAIX\n75002 PARIS",
          }),
        ),
    );
  });

  it("attaches a single-field omission note when only traderAddress is omitted on a valid lookup", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "IT 00743110157" });
        expect(payload.data.valid).toBe(true);
        expect(payload.data.traderName).toBe("ESEMPIO S.P.A.");
        expect(payload.data).not.toHaveProperty("traderAddress");
        expect(payload.data.note).toBeDefined();
        expect(payload.data.note).toContain("IT");
        expect(payload.data.note?.toLowerCase()).toContain("address");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            requestDate: "2026-12-19T10:15:00.000Z",
            name: "ESEMPIO S.P.A.",
            address: "---\n---",
          }),
        ),
    );
  });

  it("omits traderName and traderAddress when upstream returns null or undefined values", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "BE 0123.456.789" });
        expect(payload.data.valid).toBe(true);
        expect(payload.data.requestIdentifier).toBe("");
        expect(payload.data).not.toHaveProperty("traderName");
        expect(payload.data).not.toHaveProperty("traderAddress");
        expect(payload.data.note).toContain("BE");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            requestDate: "2026-12-19T10:15:00.000Z",
            name: null,
            address: null,
          }),
        ),
    );
  });

  it("normalizes non-breaking spaces in multi-line traderAddress", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "AT U18522105" });
        expect(payload.data.traderName).toBe("MUSTER\u0020GMBH");
        expect(payload.data.traderAddress).toBe("HAUPTSTRASSE 12, 1010 WIEN");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            requestDate: "2026-12-19T10:15:00.000Z",
            name: "MUSTER\u00a0\u00a0GMBH",
            address: "HAUPTSTRASSE\u00a0\u00a012\r\n\u00a01010\u00a0WIEN\u00a0",
          }),
        ),
    );
  });

  it("accepts a payload containing matching valid and isValid booleans", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "AT U18522105" });
        expect(payload.data.valid).toBe(true);
        expect(payload.data.traderName).toBe("KSR Group GmbH");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            isValid: true,
            requestDate: "2026-12-19T10:15:00.000Z",
            name: "KSR Group GmbH",
            address: "Im Wirtschaftspark 15\nAT-3494 Gedersdorf",
          }),
        ),
    );
  });

  it("returns a non-error result with valid: false and no privacy note for invalid VAT IDs", async () => {
    await withViesHarness(async (harness) => {
      const payload = await callCheckVatOk(harness, { vatId: "DE123456789" });
      expect(payload.data).toEqual({
        countryCode: "DE",
        vatNumber: "123456789",
        valid: false,
        requestDate: "2026-12-19T10:12:02.242Z",
        requestIdentifier: "",
      });
      expect(payload.data).not.toHaveProperty("traderName");
      expect(payload.data).not.toHaveProperty("traderAddress");
      expect(payload.data).not.toHaveProperty("note");
    });
  });

  it("strips non-empty traderName and traderAddress when upstream returns valid: false", async () => {
    await withViesHarness(
      async (harness) => {
        const payload = await callCheckVatOk(harness, { vatId: "AT U18522105" });
        expect(payload.data.valid).toBe(false);
        expect(payload.data).not.toHaveProperty("traderName");
        expect(payload.data).not.toHaveProperty("traderAddress");
        expect(payload.data).not.toHaveProperty("note");
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: false,
            requestDate: "2026-12-19T10:15:00.000Z",
            name: "STALE COMPANY GMBH",
            address: "OLD STREET 1\n1010 WIEN",
          }),
        ),
    );
  });

  it("caches POST results for 900s under a canonical key across equivalent formats and re-fetches after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));

    await withViesHarness(async (harness, { fetchMock }) => {
      const first = await callCheckVatOk(harness, { vatId: "DE 123 456 789" });
      expect(first.cached).toBe(false);
      expect(first.retrievedAt).toBe("2026-12-19T10:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(899_000);
      const hit = await callCheckVatOk(harness, { vatId: "de-123.456.789" });
      expect(hit.cached).toBe(true);
      expect(hit.retrievedAt).toBe("2026-12-19T10:00:00.000Z");
      expect(hit.data.countryCode).toBe("DE");
      expect(hit.data.vatNumber).toBe("123456789");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      const refreshed = await callCheckVatOk(harness, { vatId: "DE123456789" });
      expect(refreshed.cached).toBe(false);
      expect(refreshed.retrievedAt).toBe("2026-12-19T10:15:01.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("maps VIES HTTP 200 actionSucceed: false (MS_UNAVAILABLE) to UPSTREAM_SERVER_ERROR without caching it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
    let attempts = 0;

    await withViesHarness(
      async (harness, { fetchMock }) => {
        const error = expectCheckVatError(
          await callCheckVat(harness, { vatId: "DE 129 274 202" }),
          "UPSTREAM_SERVER_ERROR",
        );
        expect(error.status).toBe(503);
        expect(error.message).toContain("MS_UNAVAILABLE");
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Retry within the 15-minute window must NOT serve a cached error and succeeds on recovery
        vi.advanceTimersByTime(30_000);
        const recovered = await callCheckVatOk(harness, { vatId: "de-129.274.202" });
        expect(recovered.cached).toBe(false);
        expect(recovered.data.valid).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
      () => {
        attempts += 1;
        return attempts === 1
          ? Promise.resolve(jsonResponse(FIXTURES.msUnavailable))
          : Promise.resolve(jsonResponse(FIXTURES.validDe));
      },
    );
  });

  it("maps VIES HTTP 200 userError MS_MAX_CONCURRENT_REQ to UPSTREAM_RATE_LIMITED without caching it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
    let attempts = 0;

    await withViesHarness(
      async (harness, { fetchMock }) => {
        const error = expectCheckVatError(
          await callCheckVat(harness, { vatId: "AT U18522105" }),
          "UPSTREAM_RATE_LIMITED",
        );
        expect(error.status).toBe(429);
        expect(error.message).toContain("MS_MAX_CONCURRENT_REQ");
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(60_000);
        const recovered = await callCheckVatOk(harness, { vatId: "AT U18522105" });
        expect(recovered.cached).toBe(false);
        expect(recovered.data.valid).toBe(true);
        expect(recovered.data.traderName).toBe("KSR Group GmbH");
        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
      () => {
        attempts += 1;
        return attempts === 1
          ? Promise.resolve(jsonResponse(FIXTURES.rateLimited))
          : Promise.resolve(jsonResponse(FIXTURES.validAt));
      },
    );
  });

  it.each<[string, string, number, unknown]>([
    [
      "actionSucceed: false with GLOBAL_MAX_CONCURRENT_REQ",
      "UPSTREAM_RATE_LIMITED",
      429,
      {
        actionSucceed: false,
        errorWrappers: [{ error: "GLOBAL_MAX_CONCURRENT_REQ" }],
      },
    ],
    [
      "userError SERVICE_UNAVAILABLE",
      "UPSTREAM_SERVER_ERROR",
      503,
      {
        isValid: false,
        requestDate: "2026-12-19T10:15:00.000Z",
        userError: "SERVICE_UNAVAILABLE",
      },
    ],
    [
      "userError TIMEOUT",
      "UPSTREAM_SERVER_ERROR",
      503,
      {
        isValid: false,
        requestDate: "2026-12-19T10:15:00.000Z",
        userError: "TIMEOUT",
      },
    ],
    [
      "actionSucceed: false with INVALID_INPUT",
      "UPSTREAM_CLIENT_ERROR",
      400,
      {
        actionSucceed: false,
        errorWrappers: [{ error: "INVALID_INPUT" }],
      },
    ],
    [
      "userError INVALID_REQUESTER_INFO",
      "UPSTREAM_CLIENT_ERROR",
      400,
      {
        isValid: false,
        requestDate: "2026-12-19T10:15:00.000Z",
        userError: "INVALID_REQUESTER_INFO",
      },
    ],
    [
      "actionSucceed: false with unknown SERVER_BUSY error code",
      "UPSTREAM_SERVER_ERROR",
      502,
      {
        actionSucceed: false,
        errorWrappers: [{ error: "SERVER_BUSY", message: "Try again later" }],
      },
    ],
    [
      "userError MS_UNAVAILABLE with empty requestDate",
      "UPSTREAM_SERVER_ERROR",
      503,
      {
        isValid: false,
        requestDate: "",
        userError: "MS_UNAVAILABLE",
      },
    ],
    [
      "userError MS_MAX_CONCURRENT_REQ with null requestDate and omitted valid flag",
      "UPSTREAM_RATE_LIMITED",
      429,
      {
        requestDate: null,
        userError: "MS_MAX_CONCURRENT_REQ",
      },
    ],
    [
      "userError TIMEOUT with null isValid and null requestDate",
      "UPSTREAM_SERVER_ERROR",
      503,
      {
        valid: null,
        isValid: null,
        requestDate: null,
        userError: "TIMEOUT",
      },
    ],
    [
      "actionSucceed: false with earlier message-only wrapper and later MS_UNAVAILABLE error wrapper",
      "UPSTREAM_SERVER_ERROR",
      503,
      {
        actionSucceed: false,
        errorWrappers: [
          { message: "General gateway notice" },
          { error: "MS_UNAVAILABLE", message: "Member State service unavailable" },
        ],
      },
    ],
    [
      "actionSucceed: false with message-only errorWrapper",
      "UPSTREAM_SERVER_ERROR",
      502,
      {
        actionSucceed: false,
        errorWrappers: [{ message: "Unexpected upstream failure" }],
      },
    ],
    [
      "actionSucceed: false with empty errorWrappers",
      "UPSTREAM_SERVER_ERROR",
      502,
      {
        actionSucceed: false,
        errorWrappers: [],
      },
    ],
  ])(
    "maps VIES HTTP 200 error envelope (%s) to %s (HTTP %d)",
    async (_label, expectedCode, expectedStatus, body) => {
      await withViesHarness(
        async (harness) => {
          const error = expectCheckVatError(
            await callCheckVat(harness, { vatId: "DE 129 274 202" }),
            expectedCode,
          );
          expect(error.status).toBe(expectedStatus);
        },
        () => Promise.resolve(jsonResponse(body)),
      );
    },
  );

  it.each<[string, string, () => Promise<Response>, number | undefined]>([
    [
      "HTTP 503 server failure",
      "UPSTREAM_SERVER_ERROR",
      () => Promise.resolve(new Response("Service Unavailable", { status: 503 })),
      undefined,
    ],
    [
      "HTTP 429 rate limit with Retry-After",
      "UPSTREAM_RATE_LIMITED",
      () =>
        Promise.resolve(
          new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "45" } }),
        ),
      45,
    ],
    [
      "upstream timeout",
      "UPSTREAM_TIMEOUT",
      () => {
        const err = new Error("Aborted due to timeout");
        err.name = "TimeoutError";
        return Promise.reject(err);
      },
      undefined,
    ],
    [
      "malformed non-JSON HTML payload",
      "UPSTREAM_SERVER_ERROR",
      () =>
        Promise.resolve(
          new Response("<html>bad gateway</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
      undefined,
    ],
    [
      "JSON payload missing both valid and isValid booleans",
      "UPSTREAM_SCHEMA_ERROR",
      () => Promise.resolve(jsonResponse({ requestDate: "2026-12-19T10:15:00.000Z" })),
      undefined,
    ],
    [
      "JSON payload with conflicting valid and isValid booleans",
      "UPSTREAM_SCHEMA_ERROR",
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            isValid: false,
            requestDate: "2026-12-19T10:15:00.000Z",
          }),
        ),
      undefined,
    ],
    [
      "JSON payload with null valid and isValid",
      "UPSTREAM_SCHEMA_ERROR",
      () =>
        Promise.resolve(
          jsonResponse({
            valid: null,
            isValid: null,
            requestDate: "2026-12-19T10:15:00.000Z",
          }),
        ),
      undefined,
    ],
    [
      "JSON payload missing requestDate",
      "UPSTREAM_SCHEMA_ERROR",
      () => Promise.resolve(jsonResponse({ valid: true })),
      undefined,
    ],
    [
      "JSON payload with empty requestDate",
      "UPSTREAM_SCHEMA_ERROR",
      () => Promise.resolve(jsonResponse({ valid: true, requestDate: "   " })),
      undefined,
    ],
    [
      "JSON payload with null requestDate",
      "UPSTREAM_SCHEMA_ERROR",
      () => Promise.resolve(jsonResponse({ valid: true, requestDate: null })),
      undefined,
    ],
  ])(
    "maps %s to structured %s error",
    async (_label, expectedCode, responder, expectedRetryAfter) => {
      await withViesHarness(async (harness) => {
        const error = expectCheckVatError(
          await callCheckVat(harness, { vatId: "DE 129 274 202" }),
          expectedCode,
        );
        if (expectedRetryAfter !== undefined) {
          expect(error.retryAfterSeconds).toBe(expectedRetryAfter);
        }
      }, responder);
    },
  );

  it("enforces maxResponseChars budget via formatToolResult", async () => {
    await withViesHarness(
      async (harness) => {
        const tightCtx = {
          ...harness.ctx,
          config: { ...harness.ctx.config, maxResponseChars: 350 },
        };
        const result = await checkVatTool.execute({ vatId: "AT U18522105" }, tightCtx);
        expect(result.isError).toBeUndefined();
        const firstBlock = result.content[0];
        expect(firstBlock?.type).toBe("text");
        if (firstBlock?.type === "text") {
          expect(firstBlock.text.length).toBeLessThanOrEqual(350);
          const payload = JSON.parse(firstBlock.text) as CheckVatEnvelope;
          expect(payload.truncated).toBe(true);
        }
      },
      () =>
        Promise.resolve(
          jsonResponse({
            valid: true,
            requestDate: "2026-12-19T10:12:37.238Z",
            name: "A".repeat(400),
            address: "B".repeat(400),
          }),
        ),
    );
  });
});
