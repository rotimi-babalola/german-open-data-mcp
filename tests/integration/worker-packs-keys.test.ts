import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY_HEADERS } from "../../src/core/config.js";
import { createWorkerHandler } from "../../src/worker.js";
import tankerkoenigListE10Fixture from "../fixtures/keyed-optional/tankerkoenig-list-e10.json" with { type: "json" };
import {
  createMockEdgeCache,
  createSpyLogger,
  expectCorsHeaders,
  getToolText,
  jsonResponse,
  parseToolPayload,
  readStatusResource,
} from "../helpers/web-test-helpers.js";
import {
  EXPECTED_DEFAULT_TOOLS,
  EXPECTED_GEO_MOBILITY_TOOLS,
  WORKER_HEALTHZ_URL,
  WORKER_MCP_URL,
  listToolNames,
  makeToolsListPost,
  withWorkerClient,
} from "../helpers/worker-test-harness.js";

describe("Cloudflare Worker per-request packs, API keys, and cross-user isolation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("per-request pack filtering (?packs= and X-Mcp-Packs)", () => {
    it.each([
      ["?packs=geo,mobility query parameter", `${WORKER_MCP_URL}?packs=geo,mobility`, undefined],
      ["X-Mcp-Packs: geo,mobility header", WORKER_MCP_URL, { "X-Mcp-Packs": "geo,mobility" }],
    ])(
      "registers strictly the 6 tools from geo and mobility via %s without affecting /healthz or subsequent requests",
      async (_label, url, headers) => {
        const worker = createWorkerHandler({ edgeCache: null });

        await withWorkerClient(
          worker,
          async (client) => {
            const { tools } = await client.listTools();
            expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_GEO_MOBILITY_TOOLS]);

            const { payload } = await readStatusResource(client);
            expect(payload.activePacks).toEqual(["geo", "mobility"]);
            expect(payload.skippedPacks).toEqual(["weather", "business", "civic", "keyed"]);
            expect(payload.toolCount).toBe(6);
            expect(payload.registeredTools).toEqual([...EXPECTED_GEO_MOBILITY_TOOLS]);
          },
          { url, ...(headers !== undefined ? { headers } : {}) },
        );

        const healthz = await worker.fetch(new Request(WORKER_HEALTHZ_URL));
        expect(healthz.status).toBe(200);
        expect(await healthz.json()).toMatchObject({ status: "ok", defaultTools: 16 });
        expect(await listToolNames(worker)).toEqual([...EXPECTED_DEFAULT_TOOLS]);
      },
    );

    it("gives ?packs= precedence over X-Mcp-Packs when both are provided", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const names = await listToolNames(worker, {
        url: `${WORKER_MCP_URL}?packs=geo,mobility`,
        headers: { "X-Mcp-Packs": "weather" },
      });
      expect(names).toEqual([...EXPECTED_GEO_MOBILITY_TOOLS]);
    });

    it.each([
      ["invalid ?packs= query", `${WORKER_MCP_URL}?packs=geo,bogus`, undefined],
      ["empty ?packs= query", `${WORKER_MCP_URL}?packs=`, undefined],
      [
        "empty ?packs= query overriding valid X-Mcp-Packs",
        `${WORKER_MCP_URL}?packs=`,
        { "X-Mcp-Packs": "geo" },
      ],
      ["invalid X-Mcp-Packs header", WORKER_MCP_URL, { "X-Mcp-Packs": "geo,bogus" }],
      ["empty X-Mcp-Packs header", WORKER_MCP_URL, { "X-Mcp-Packs": "" }],
      ["whitespace-only X-Mcp-Packs header", WORKER_MCP_URL, { "X-Mcp-Packs": "   " }],
    ])(
      "returns 400 JSON-RPC 2.0 validation error with full CORS headers on %s without affecting other callers",
      async (_label, url, extraHeaders) => {
        const worker = createWorkerHandler({ edgeCache: null });
        const response = await worker.fetch(makeToolsListPost(url, extraHeaders));

        expect(response.status).toBe(400);
        expect(response.headers.get("content-type")).toContain("application/json");
        expectCorsHeaders(response.headers);
        const payload = (await response.json()) as {
          jsonrpc: string;
          error: { code: number; message: string };
          id: null;
        };
        expect(payload).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32602 } });
        expect(payload.error.message).toMatch(/pack/i);
        expect(await listToolNames(worker)).toHaveLength(16);
      },
    );

    it("keeps keyed tools excluded when ?packs= omits the keyed pack even if X-*-Api-Key is supplied", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const secret = "tk-filtered-out-secret-123";

      await withWorkerClient(
        worker,
        async (client) => {
          expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
            ...EXPECTED_GEO_MOBILITY_TOOLS,
          ]);
          const { rawText, payload } = await readStatusResource(client);
          expect(payload.toolCount).toBe(6);
          expect(payload.activePacks).toEqual(["geo", "mobility"]);
          expect(payload.availableWithKey).toEqual([]);
          expect(rawText).not.toContain(secret);
        },
        {
          url: `${WORKER_MCP_URL}?packs=geo,mobility`,
          headers: { [KEY_HEADERS.tankerkoenig]: secret },
        },
      );
    });
  });

  describe("per-request X-*-Api-Key unlocking", () => {
    it.each([
      [
        KEY_HEADERS.tankerkoenig,
        "x-tankerkoenig-api-key",
        "de_fuel_prices",
        ["de_bundestag_bills", "de_lobbyregister"],
        "tk-worker-key-1",
      ],
      [
        KEY_HEADERS.bundestagDip,
        "X-BUNDESTAG-DIP-API-KEY",
        "de_bundestag_bills",
        ["de_fuel_prices", "de_lobbyregister"],
        "dip-worker-key-2",
      ],
      [
        KEY_HEADERS.lobbyregister,
        "x-Lobbyregister-Api-Key",
        "de_lobbyregister",
        ["de_fuel_prices", "de_bundestag_bills"],
        "lobby-worker-key-3",
      ],
    ])(
      "unlocks strictly %s (%s) -> %s (17 tools) and updates de://status availableWithKey without leaking the key",
      async (_canonicalHeader, variedCaseHeader, expectedTool, remainingLocked, secret) => {
        const worker = createWorkerHandler({ edgeCache: null });

        await withWorkerClient(
          worker,
          async (client) => {
            const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
            expect(toolNames).toHaveLength(17);
            expect(toolNames).toContain(expectedTool);
            for (const locked of remainingLocked) {
              expect(toolNames).not.toContain(locked);
            }

            const { rawText, payload } = await readStatusResource(client);
            expect(payload.toolCount).toBe(17);
            expect(payload.activePacks).toContain("keyed");
            expect(payload.skippedPacks).toEqual([]);
            expect(payload.availableWithKey.map((item) => item.tool)).toEqual(remainingLocked);
            expect(rawText).not.toContain(secret);
          },
          { headers: { [variedCaseHeader]: secret } },
        );
      },
    );

    it("unlocks all 19 tools with an empty availableWithKey array when all three X-*-Api-Key headers are provided", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const secrets = {
        tk: "tk-all-three-secret-1",
        dip: "dip-all-three-secret-2",
        lobby: "lobby-all-three-secret-3",
      };

      await withWorkerClient(
        worker,
        async (client) => {
          expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
            ...EXPECTED_DEFAULT_TOOLS,
            "de_fuel_prices",
            "de_bundestag_bills",
            "de_lobbyregister",
          ]);
          const { rawText, payload } = await readStatusResource(client);
          expect(payload.toolCount).toBe(19);
          expect(payload.activePacks).toEqual([
            "geo",
            "weather",
            "mobility",
            "business",
            "civic",
            "keyed",
          ]);
          expect(payload.skippedPacks).toEqual([]);
          expect(payload.availableWithKey).toEqual([]);
          expect(rawText).not.toContain(secrets.tk);
          expect(rawText).not.toContain(secrets.dip);
          expect(rawText).not.toContain(secrets.lobby);
        },
        {
          headers: {
            [KEY_HEADERS.tankerkoenig]: secrets.tk,
            [KEY_HEADERS.bundestagDip]: secrets.dip,
            [KEY_HEADERS.lobbyregister]: secrets.lobby,
          },
        },
      );
    });

    it("ignores blank or whitespace-only X-*-Api-Key headers and keeps keyed tools locked", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const names = await listToolNames(worker, {
        headers: {
          [KEY_HEADERS.tankerkoenig]: "   ",
          [KEY_HEADERS.bundestagDip]: "",
          [KEY_HEADERS.lobbyregister]: "\t",
        },
      });
      expect(names).toEqual([...EXPECTED_DEFAULT_TOOLS]);
    });
  });

  describe("secret redaction and cross-user isolation", () => {
    it.each([
      [
        "lowercase secret echoed via ?packs=",
        (secret: string) => `${WORKER_MCP_URL}?packs=${encodeURIComponent(secret)}`,
        (secret: string) => ({ [KEY_HEADERS.tankerkoenig]: secret }),
        "tk-validation-secret-999",
      ],
      [
        "mixed-case secret echoed via ?packs=",
        (secret: string) => `${WORKER_MCP_URL}?packs=${encodeURIComponent(secret)}`,
        (secret: string) => ({ [KEY_HEADERS.bundestagDip]: secret }),
        "Dip-MixedCase-Secret-777",
      ],
      [
        "secret echoed via X-Mcp-Packs header",
        () => WORKER_MCP_URL,
        (secret: string) => ({
          "X-Mcp-Packs": secret,
          [KEY_HEADERS.lobbyregister]: secret,
        }),
        "lobby-header-secret-555",
      ],
    ])(
      "redacts caller API key values from 400 ConfigValidationError responses (%s)",
      async (_label, buildUrl, buildHeaders, secret) => {
        const worker = createWorkerHandler({ edgeCache: null });
        const response = await worker.fetch(
          makeToolsListPost(buildUrl(secret), buildHeaders(secret)),
        );

        expect(response.status).toBe(400);
        expectCorsHeaders(response.headers);
        const bodyText = await response.text();
        expect(bodyText.toLowerCase()).not.toContain(secret.toLowerCase());
        expect(bodyText).toContain("[REDACTED]");
      },
    );

    it("redacts raw caller X-*-Api-Key header values from unexpected 500 logs on custom loggers", async () => {
      const secrets = [
        "raw-tk-secret-token-alpha",
        "raw-dip-secret-token-beta",
        "raw-lobby-secret-token-gamma",
      ] as const;
      const customLogger = createSpyLogger();
      vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "handleRequest",
      ).mockRejectedValueOnce(new Error(`Unexpected failure involving ${secrets.join(", ")}`));

      const response = await createWorkerHandler({
        edgeCache: null,
        logger: customLogger,
      }).fetch(
        makeToolsListPost(WORKER_MCP_URL, {
          [KEY_HEADERS.tankerkoenig]: secrets[0],
          [KEY_HEADERS.bundestagDip]: secrets[1],
          [KEY_HEADERS.lobbyregister]: secrets[2],
        }),
      );

      expect(response.status).toBe(500);
      expectCorsHeaders(response.headers);
      const body = await response.text();
      const logged = JSON.stringify(vi.mocked(customLogger.error).mock.calls);
      expect(logged).toContain("[REDACTED]");
      for (const secret of secrets) {
        expect(body).not.toContain(secret);
        expect(logged).not.toContain(secret);
      }
    });

    it("redacts raw caller X-*-Api-Key header values from unexpected 500 logs on default stderr logger", async () => {
      const secrets = [
        "raw-tk-stderr-token-alpha",
        "raw-dip-stderr-token-beta",
        "raw-lobby-stderr-token-gamma",
      ] as const;
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        "handleRequest",
      ).mockRejectedValueOnce(new Error(`Unexpected failure involving ${secrets.join(", ")}`));

      const response = await createWorkerHandler({ edgeCache: null }).fetch(
        makeToolsListPost(WORKER_MCP_URL, {
          [KEY_HEADERS.tankerkoenig]: secrets[0],
          [KEY_HEADERS.bundestagDip]: secrets[1],
          [KEY_HEADERS.lobbyregister]: secrets[2],
        }),
      );

      expect(response.status).toBe(500);
      const loggedStderr = stderrSpy.mock.calls.flat().join(" ");
      expect(loggedStderr).toContain("[REDACTED]");
      for (const secret of secrets) {
        expect(loggedStderr).not.toContain(secret);
      }
    });

    it("catches synchronous errors during per-request McpServer setup inside the 500 CORS error boundary and redacts secrets", async () => {
      const secret = "tk-setup-crash-secret-42";
      const customLogger = createSpyLogger();
      vi.spyOn(McpServer.prototype, "registerResource").mockImplementationOnce(() => {
        throw new Error(`Setup crashed for ${secret}`);
      });

      const response = await createWorkerHandler({
        edgeCache: null,
        logger: customLogger,
      }).fetch(makeToolsListPost(WORKER_MCP_URL, { [KEY_HEADERS.tankerkoenig]: secret }));

      expect(response.status).toBe(500);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
      const logged = JSON.stringify(vi.mocked(customLogger.error).mock.calls);
      expect(logged).toContain("[REDACTED]");
      expect(logged).not.toContain(secret);
    });

    it("keeps concurrent and subsequent unauthenticated callers at strictly 16 tools while other callers send X-*-Api-Key headers", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const [authedNames, unauthedNames] = await Promise.all([
        listToolNames(worker, {
          headers: {
            [KEY_HEADERS.tankerkoenig]: "tk-concurrent-secret",
            [KEY_HEADERS.bundestagDip]: "dip-concurrent-secret",
            [KEY_HEADERS.lobbyregister]: "lobby-concurrent-secret",
          },
        }),
        listToolNames(worker),
      ]);

      expect(authedNames).toHaveLength(19);
      expect(unauthedNames).toEqual([...EXPECTED_DEFAULT_TOOLS]);
      expect(await listToolNames(worker)).toEqual([...EXPECTED_DEFAULT_TOOLS]);
    });

    it("isolates keyed de_fuel_prices cache entries by API key fingerprint, redacts upstream errors, and never touches edgeCache", async () => {
      const fixedNow = Date.parse("2026-03-15T10:00:00.000Z");
      const mockEdge = createMockEdgeCache();
      const logger = createSpyLogger();
      const keyAlpha = "tk-worker-alpha-secret-111";
      const keyBetaInvalid = "tk-worker-beta-invalid-222";
      const keyGamma = "tk-worker-gamma-valid-333";

      const upstreamFetch = vi.fn<typeof fetch>(async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes(keyAlpha) || url.includes(keyGamma)) {
          return jsonResponse(tankerkoenigListE10Fixture);
        }
        return new Response(`Unauthorized for ${keyBetaInvalid}`, { status: 401 });
      });
      vi.stubGlobal("fetch", upstreamFetch);

      const worker = createWorkerHandler({
        edgeCache: mockEdge.cache,
        now: () => fixedNow,
        logger,
      });
      const queryArgs = { lat: 52.52, lon: 13.405, radiusKm: 5, fuelType: "e10" };
      const callFuelPrices = (apiKey: string) =>
        withWorkerClient(
          worker,
          (client) => client.callTool({ name: "de_fuel_prices", arguments: queryArgs }),
          { headers: { [KEY_HEADERS.tankerkoenig]: apiKey } },
        );

      const alphaFirst = await callFuelPrices(keyAlpha);
      expect(alphaFirst.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(alphaFirst).cached).toBe(false);

      // Caller Alpha hits its own SHA-256-fingerprinted isolate L1 cache on a new stateless request
      const alphaSecond = await callFuelPrices(keyAlpha);
      expect(alphaSecond.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(alphaSecond).cached).toBe(true);

      // Caller Beta with an invalid key MUST miss Alpha's cache and get a redacted auth error
      const betaResult = await callFuelPrices(keyBetaInvalid);
      expect(betaResult.isError).toBe(true);
      const betaText = getToolText(betaResult);
      expect(betaText).not.toContain(keyBetaInvalid);
      expect(betaText).not.toContain(keyAlpha);
      expect(parseToolPayload<{ error: { code: string } }>(betaResult).error.code).toBe(
        "UPSTREAM_AUTH_ERROR",
      );

      // Caller Gamma with a different valid key MUST also miss Alpha's cache
      const gammaResult = await callFuelPrices(keyGamma);
      expect(gammaResult.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(gammaResult).cached).toBe(false);

      // Subsequent unauthenticated caller still sees strictly 16 tools
      expect(await listToolNames(worker)).toEqual([...EXPECTED_DEFAULT_TOOLS]);

      expect(upstreamFetch).toHaveBeenCalledTimes(3);
      expect(mockEdge.match).not.toHaveBeenCalled();
      expect(mockEdge.put).not.toHaveBeenCalled();

      const allLogs = JSON.stringify([
        ...vi.mocked(logger.debug).mock.calls,
        ...vi.mocked(logger.info).mock.calls,
        ...vi.mocked(logger.warn).mock.calls,
        ...vi.mocked(logger.error).mock.calls,
      ]);
      expect(allLogs).not.toContain(keyAlpha);
      expect(allLogs).not.toContain(keyBetaInvalid);
      expect(allLogs).not.toContain(keyGamma);
    });
  });
});
