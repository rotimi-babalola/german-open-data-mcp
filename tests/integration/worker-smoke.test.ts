import { describe, expect, it, vi } from "vitest";
import {
  FORBIDDEN_KEYED_TOOLS,
  WorkerSmokeError,
  formatSmokeError,
  formatSmokeSuccess,
  normalizeWorkerBaseUrl,
  verifyWorkerSmoke,
  type SmokeFetch,
} from "../../scripts/worker-smoke.js";
import { createWorkerHandler, type WorkerHandler } from "../../src/worker.js";
import { jsonResponse } from "../helpers/web-test-helpers.js";
import { EXPECTED_DEFAULT_TOOLS, WORKER_ORIGIN } from "../helpers/worker-test-harness.js";

function createWorkerFetchAdapter(
  worker: WorkerHandler,
  onRequest?: (request: Request) => void,
): SmokeFetch {
  return async (input, init) => {
    const request = new Request(input, init);
    onRequest?.(request);
    return worker.fetch(request);
  };
}

function okHealthzResponse(): Response {
  return jsonResponse({
    status: "ok",
    runtime: "cloudflare-workers",
    version: "0.1.0",
    defaultTools: 16,
  });
}

function okInitializeResponse(id: unknown = 1): Response {
  return jsonResponse({
    jsonrpc: "2.0",
    id,
    result: {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "german-open-data-mcp", version: "0.1.0" },
    },
  });
}

function okToolsListResponse(
  toolNames: readonly string[] = EXPECTED_DEFAULT_TOOLS,
  id: unknown = 2,
): Response {
  return jsonResponse({
    jsonrpc: "2.0",
    id,
    result: {
      tools: toolNames.map((name) => ({ name })),
    },
  });
}

async function expectSmokeError(promise: Promise<unknown>): Promise<WorkerSmokeError> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(WorkerSmokeError);
    return error as WorkerSmokeError;
  }
  throw new Error("Expected verifyWorkerSmoke to throw WorkerSmokeError, but it resolved.");
}

describe("verifyWorkerSmoke (live Cloudflare Worker smoke verifier)", () => {
  describe("real Cloudflare Worker handler happy path", () => {
    it("verifies GET /healthz, POST /mcp initialize, and POST /mcp tools/list against createWorkerHandler().fetch with required headers and zero API keys", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const seenRequests: Request[] = [];
      const sleep = vi.fn(async () => undefined);

      const result = await verifyWorkerSmoke(`${WORKER_ORIGIN}///`, {
        fetch: createWorkerFetchAdapter(worker, (req) => seenRequests.push(req)),
        sleep,
      });

      expect(result.baseUrl).toBe(WORKER_ORIGIN);
      expect(result.healthz).toMatchObject({
        status: "ok",
        runtime: "cloudflare-workers",
        defaultTools: 16,
        attempts: 1,
      });
      expect(result.initialize).toMatchObject({
        serverName: "german-open-data-mcp",
        attempts: 1,
      });
      expect(result.toolsList).toEqual({
        toolCount: 16,
        toolNames: [...EXPECTED_DEFAULT_TOOLS],
        attempts: 1,
      });
      expect(sleep).not.toHaveBeenCalled();

      expect(seenRequests).toHaveLength(3);
      const [healthzReq, initReq, toolsReq] = seenRequests;
      expect(healthzReq?.method).toBe("GET");
      expect(healthzReq?.url).toBe(`${WORKER_ORIGIN}/healthz`);
      expect(healthzReq?.headers.get("accept")).toBe("application/json");

      for (const mcpReq of [initReq, toolsReq]) {
        expect(mcpReq?.method).toBe("POST");
        expect(mcpReq?.url).toBe(`${WORKER_ORIGIN}/mcp`);
        expect(mcpReq?.headers.get("content-type")).toBe("application/json");
        expect(mcpReq?.headers.get("accept")).toBe("application/json, text/event-stream");
      }

      for (const req of seenRequests) {
        const keyHeaders = [...req.headers.keys()].filter((name) => /^x-.*-api-key$/i.test(name));
        expect(keyHeaders).toEqual([]);
      }
    });

    it("accepts http:// local dev Worker URLs with trailing slashes against createWorkerHandler().fetch", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const result = await verifyWorkerSmoke("  http://127.0.0.1:8787/  ", {
        fetch: createWorkerFetchAdapter(worker),
        sleep: async () => undefined,
      });

      expect(result.baseUrl).toBe("http://127.0.0.1:8787");
      expect(result.toolsList.toolCount).toBe(16);
    });
  });

  describe("URL and option validation", () => {
    it.each(["", "   "])(
      "rejects empty base URL %j before issuing any requests",
      async (rawUrl) => {
        const fetchMock = vi.fn<SmokeFetch>();
        const err = await expectSmokeError(verifyWorkerSmoke(rawUrl, { fetch: fetchMock }));

        expect(err.check).toBe("url");
        expect(err.reason).toContain("must not be empty");
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("rejects malformed URLs before issuing any requests", async () => {
      const fetchMock = vi.fn<SmokeFetch>();
      const err = await expectSmokeError(
        verifyWorkerSmoke("not-a-valid-url", { fetch: fetchMock }),
      );

      expect(err.check).toBe("url");
      expect(err.reason).toContain("Invalid Worker base URL");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["ftp://mcp.example.dev", "file:///tmp/worker", "ws://mcp.example.dev"])(
      "rejects non-HTTP(S) URL %s before issuing any requests",
      async (rawUrl) => {
        const fetchMock = vi.fn<SmokeFetch>();
        const err = await expectSmokeError(verifyWorkerSmoke(rawUrl, { fetch: fetchMock }));

        expect(err.check).toBe("url");
        expect(err.reason).toContain("Unsupported URL protocol");
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("rejects URLs containing embedded credentials without echoing the secret", async () => {
      const fetchMock = vi.fn<SmokeFetch>();
      const err = await expectSmokeError(
        verifyWorkerSmoke("https://admin:super-secret-pass@mcp.example.dev", { fetch: fetchMock }),
      );

      expect(err.check).toBe("url");
      expect(err.message).not.toContain("super-secret-pass");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ["https://admin:super-secret@bad host", "super-secret"],
      ["https://user:pass-secret@mcp.example.dev:badport", "pass-secret"],
    ])(
      "rejects malformed credentialed URL %s without leaking credentials",
      async (rawUrl, leakedSecret) => {
        const fetchMock = vi.fn<SmokeFetch>();
        const err = await expectSmokeError(verifyWorkerSmoke(rawUrl, { fetch: fetchMock }));

        expect(err.check).toBe("url");
        expect(err.reason).toContain("Invalid Worker base URL");
        expect(err.reason).not.toContain(leakedSecret);
        expect(err.message).not.toContain(leakedSecret);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("rejects URLs containing query strings without echoing query secrets", async () => {
      const fetchMock = vi.fn<SmokeFetch>();
      const err = await expectSmokeError(
        verifyWorkerSmoke("https://mcp.example.dev?apikey=secret-query-token", {
          fetch: fetchMock,
        }),
      );

      expect(err.check).toBe("url");
      expect(err.message).not.toContain("secret-query-token");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      "https:no-slashes.example.com",
      "https:///missing-host",
      "http:///missing-host",
      "https://example.com\\@evil.example.com",
      "https://a.example.com\nhttps://b.example.com",
      "https://a.example.com\u0000evil",
    ])("rejects ambiguous or unsafe URL syntax %j", (rawUrl) => {
      expect(() => normalizeWorkerBaseUrl(rawUrl)).toThrow(WorkerSmokeError);
    });

    it("rejects http:// URLs when requireHttps is true while allowing https://", () => {
      expect(() => normalizeWorkerBaseUrl("http://127.0.0.1:8787", { requireHttps: true })).toThrow(
        WorkerSmokeError,
      );
      expect(
        normalizeWorkerBaseUrl("  https://mcp.example.dev/base///  ", { requireHttps: true }),
      ).toBe("https://mcp.example.dev/base");
    });

    it("rejects invalid maxAttempts, retryDelayMs, and timeoutMs options", async () => {
      const fetchMock = vi.fn<SmokeFetch>();

      const badAttempts = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 0 }),
      );
      expect(badAttempts.check).toBe("config");

      const badDelay = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, retryDelayMs: -1 }),
      );
      expect(badDelay.check).toBe("config");

      const overflowDelay = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, retryDelayMs: 2_147_483_648 }),
      );
      expect(overflowDelay.check).toBe("config");

      const badTimeout = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, timeoutMs: 0 }),
      );
      expect(badTimeout.check).toBe("config");

      const fractionalTimeout = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, timeoutMs: 1.5 }),
      );
      expect(fractionalTimeout.check).toBe("config");

      const overflowTimeout = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, timeoutMs: 2_147_483_648 }),
      );
      expect(overflowTimeout.check).toBe("config");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("GET /healthz contract regressions", () => {
    it("fails immediately without retrying on non-200 4xx /healthz response", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValue(new Response("Missing", { status: 404 }));
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 4 }),
      );

      expect(err.check).toBe("healthz");
      expect(err.httpStatus).toBe(404);
      expect(err.attempts).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("fails immediately on non-JSON /healthz content-type", async () => {
      const fetchMock = vi.fn<SmokeFetch>().mockResolvedValue(
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
      );
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 4 }),
      );

      expect(err.check).toBe("healthz");
      expect(err.httpStatus).toBe(200);
      expect(err.reason).toContain("JSON content-type");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("fails immediately on invalid JSON in /healthz", async () => {
      const fetchMock = vi.fn<SmokeFetch>().mockResolvedValue(
        new Response("{not-json", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("healthz");
      expect(err.httpStatus).toBe(200);
      expect(err.reason).toContain("not valid JSON");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        label: "wrong status",
        body: { status: "degraded", runtime: "cloudflare-workers", defaultTools: 16 },
        expectedFragment: 'status === "ok"',
      },
      {
        label: "wrong runtime",
        body: { status: "ok", runtime: "node", defaultTools: 16 },
        expectedFragment: 'runtime === "cloudflare-workers"',
      },
      {
        label: "wrong defaultTools",
        body: { status: "ok", runtime: "cloudflare-workers", defaultTools: 15 },
        expectedFragment: "defaultTools === 16",
      },
    ])("fails immediately on /healthz $label", async ({ body, expectedFragment }) => {
      const fetchMock = vi.fn<SmokeFetch>().mockResolvedValue(jsonResponse(body));
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 3 }),
      );

      expect(err.check).toBe("healthz");
      expect(err.httpStatus).toBe(200);
      expect(err.reason).toContain(expectedFragment);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });
  });

  describe("POST /mcp initialize contract regressions", () => {
    it("fails immediately without retrying on HTTP 406 from /mcp initialize", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(jsonResponse({ error: "Not Acceptable" }, 406));
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 4 }),
      );

      expect(err.check).toBe("initialize");
      expect(err.httpStatus).toBe(406);
      expect(err.attempts).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("fails immediately when /mcp initialize returns text/event-stream instead of JSON", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(
          new Response("event: message\ndata: {}\n\n", {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 4 }),
      );

      expect(err.check).toBe("initialize");
      expect(err.httpStatus).toBe(200);
      expect(err.attempts).toBe(1);
      expect(err.reason).toContain("JSON content-type");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("fails immediately on JSON-RPC error during initialize and redacts any secret in the message", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(
          jsonResponse({
            jsonrpc: "2.0",
            id: 1,
            error: {
              code: -32600,
              message: "Denied with X-Tankerkoenig-Api-Key: secret-tk-value",
            },
          }),
        );

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("initialize");
      expect(err.httpStatus).toBe(200);
      expect(err.reason).toContain("JSON-RPC error");
      expect(err.reason).toContain("[REDACTED]");
      expect(err.reason).not.toContain("secret-tk-value");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("fails immediately when initialize JSON-RPC id does not match", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse(999));

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("initialize");
      expect(err.reason).toContain("JSON-RPC id === 1");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("fails immediately when initialize serverInfo.name mismatches", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(
          jsonResponse({
            jsonrpc: "2.0",
            id: 1,
            result: {
              capabilities: { tools: {} },
              serverInfo: { name: "wrong-server" },
            },
          }),
        );

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("initialize");
      expect(err.reason).toContain('serverInfo.name === "german-open-data-mcp"');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      { label: "missing capabilities.tools", capabilities: {} },
      { label: "null capabilities.tools", capabilities: { tools: null } },
    ])("fails immediately when initialize has $label", async ({ capabilities }) => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(
          jsonResponse({
            jsonrpc: "2.0",
            id: 1,
            result: {
              capabilities,
              serverInfo: { name: "german-open-data-mcp" },
            },
          }),
        );

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("initialize");
      expect(err.reason).toContain("capabilities.tools");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("POST /mcp tools/list contract regressions", () => {
    it("fails immediately on HTTP 406 from /mcp tools/list without retrying", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(jsonResponse({ error: "Not Acceptable" }, 406));
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 4 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.httpStatus).toBe(406);
      expect(err.attempts).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("fails immediately on JSON-RPC error during tools/list", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(
          jsonResponse({
            jsonrpc: "2.0",
            id: 2,
            error: { code: -32603, message: "Internal failure" },
          }),
        );

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.reason).toContain("JSON-RPC error");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("fails immediately when tools/list returns fewer than 16 tools", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse(EXPECTED_DEFAULT_TOOLS.slice(0, 15)));

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.httpStatus).toBe(200);
      expect(err.reason).toContain("strictly 16");
      expect(err.reason).toContain("15");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("fails immediately when tools/list returns more than 16 tools", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse([...EXPECTED_DEFAULT_TOOLS, "de_extra_tool"]));

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.reason).toContain("strictly 16");
      expect(err.reason).toContain("17");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("fails immediately when tools/list JSON-RPC id does not match", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse(EXPECTED_DEFAULT_TOOLS, 999));

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.reason).toContain("JSON-RPC id === 2");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("fails immediately when tools/list contains duplicate tool names even if total count is 16", async () => {
      const duplicatedTool = EXPECTED_DEFAULT_TOOLS[0]!;
      const duplicated16 = [...EXPECTED_DEFAULT_TOOLS.slice(0, 15), duplicatedTool];
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse(duplicated16));

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.httpStatus).toBe(200);
      expect(err.reason).toContain("Duplicate tool name");
      expect(err.reason).toContain(duplicatedTool);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("fails immediately when any tool entry has an empty name", async () => {
      const badTools = [...EXPECTED_DEFAULT_TOOLS.slice(0, 15), "   "];
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse(badTools));

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
      );

      expect(err.check).toBe("tools/list");
      expect(err.reason).toContain("non-empty string");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it.each(FORBIDDEN_KEYED_TOOLS)(
      "fails immediately when keyed tool %s leaks into unauthenticated tools/list (even when total length is 16)",
      async (keyedTool) => {
        const leaked16 = [...EXPECTED_DEFAULT_TOOLS.slice(0, 15), keyedTool];
        const fetchMock = vi
          .fn<SmokeFetch>()
          .mockResolvedValueOnce(okHealthzResponse())
          .mockResolvedValueOnce(okInitializeResponse())
          .mockResolvedValueOnce(okToolsListResponse(leaked16));

        const err = await expectSmokeError(
          verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, maxAttempts: 3 }),
        );

        expect(err.check).toBe("tools/list");
        expect(err.httpStatus).toBe(200);
        expect(err.reason).toContain(keyedTool);
        expect(fetchMock).toHaveBeenCalledTimes(3);
      },
    );
  });

  describe("bounded retries, backoff, timeouts, and secret-safe diagnostics", () => {
    it("retries transient 5xx responses and succeeds when a later attempt recovers", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }))
        .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse());
      const sleep = vi.fn(async () => undefined);

      const result = await verifyWorkerSmoke(WORKER_ORIGIN, {
        fetch: fetchMock,
        sleep,
        maxAttempts: 4,
        retryDelayMs: 250,
      });

      expect(result.healthz.attempts).toBe(3);
      expect(result.initialize.attempts).toBe(1);
      expect(result.toolsList.attempts).toBe(1);
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenNthCalledWith(1, 250);
      expect(sleep).toHaveBeenNthCalledWith(2, 250);
    });

    it("retries transient network and timeout errors and passes an AbortSignal on every call", async () => {
      const seenSignals: Array<AbortSignal | null | undefined> = [];
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockImplementationOnce(async (_url, init) => {
          seenSignals.push(init?.signal);
          throw new TypeError("fetch failed: ECONNRESET");
        })
        .mockImplementationOnce(async (_url, init) => {
          seenSignals.push(init?.signal);
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        })
        .mockImplementationOnce(async (_url, init) => {
          seenSignals.push(init?.signal);
          return okHealthzResponse();
        })
        .mockImplementationOnce(async (_url, init) => {
          seenSignals.push(init?.signal);
          return okInitializeResponse();
        })
        .mockImplementationOnce(async (_url, init) => {
          seenSignals.push(init?.signal);
          return okToolsListResponse();
        });
      const sleep = vi.fn(async () => undefined);

      const result = await verifyWorkerSmoke(WORKER_ORIGIN, {
        fetch: fetchMock,
        sleep,
        maxAttempts: 4,
        retryDelayMs: 100,
        timeoutMs: 5_000,
      });

      expect(result.healthz.attempts).toBe(3);
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(seenSignals).toHaveLength(5);
      for (const signal of seenSignals) {
        expect(signal).toBeInstanceOf(AbortSignal);
      }
    });

    it("fails cleanly once maxAttempts is exhausted on persistent 5xx errors", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValue(new Response("Service Unavailable", { status: 503 }));
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, {
          fetch: fetchMock,
          sleep,
          maxAttempts: 3,
          retryDelayMs: 50,
        }),
      );

      expect(err.check).toBe("healthz");
      expect(err.httpStatus).toBe(503);
      expect(err.attempts).toBe(3);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(sleep).toHaveBeenCalledTimes(2);
    });

    it("preserves nested error.cause details from Node fetch failures", async () => {
      const fetchMock = vi.fn<SmokeFetch>().mockRejectedValue(
        new TypeError("fetch failed", {
          cause: new Error("connect ECONNREFUSED 127.0.0.1:8787"),
        }),
      );
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 2 }),
      );

      expect(err.check).toBe("healthz");
      expect(err.attempts).toBe(2);
      expect(err.reason).toContain("TypeError: fetch failed");
      expect(err.reason).toContain("connect ECONNREFUSED 127.0.0.1:8787");
    });

    it("retries transient response body stream read errors and recovers", async () => {
      const brokenBodyResponse = new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("socket closed mid-stream"));
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockResolvedValueOnce(brokenBodyResponse)
        .mockResolvedValueOnce(okHealthzResponse())
        .mockResolvedValueOnce(okInitializeResponse())
        .mockResolvedValueOnce(okToolsListResponse());
      const sleep = vi.fn(async () => undefined);

      const result = await verifyWorkerSmoke(WORKER_ORIGIN, {
        fetch: fetchMock,
        sleep,
        maxAttempts: 3,
        retryDelayMs: 50,
      });

      expect(result.healthz.attempts).toBe(2);
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it("redacts sensitive headers, query parameters, and URL userinfo from network failure diagnostics", async () => {
      const fetchMock = vi
        .fn<SmokeFetch>()
        .mockRejectedValue(
          new Error(
            "Connect failed Authorization: Bearer secret-bearer-123 https://admin:top-secret-pw@x.test?apikey=secret-query-456",
          ),
        );
      const sleep = vi.fn(async () => undefined);

      const err = await expectSmokeError(
        verifyWorkerSmoke(WORKER_ORIGIN, { fetch: fetchMock, sleep, maxAttempts: 2 }),
      );

      expect(err.check).toBe("healthz");
      expect(err.attempts).toBe(2);
      expect(err.reason).toContain("[REDACTED]");
      expect(err.reason).not.toContain("secret-bearer-123");
      expect(err.reason).not.toContain("top-secret-pw");
      expect(err.reason).not.toContain("secret-query-456");

      const formatted = formatSmokeError(err);
      expect(formatted).toContain("check: healthz");
      expect(formatted).toContain("attempts: 2");
      expect(formatted).not.toContain("secret-bearer-123");
      expect(formatted).not.toContain("top-secret-pw");
      expect(formatted).not.toContain("secret-query-456");
    });

    it("formats concise success output summarizing all three verified checks", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const result = await verifyWorkerSmoke(WORKER_ORIGIN, {
        fetch: createWorkerFetchAdapter(worker),
      });

      const summary = formatSmokeSuccess(result);
      expect(summary).toContain(`PASS Worker live smoke checks succeeded for ${WORKER_ORIGIN}`);
      expect(summary).toContain("GET /healthz");
      expect(summary).toContain("POST /mcp initialize");
      expect(summary).toContain("16 zero-key tools verified, 0 keyed tools exposed");
    });
  });
});
