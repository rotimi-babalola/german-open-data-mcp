import { request as httpRequest } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startHttpServer, type StartedHttpServer } from "../../src/cli.js";
import { KEY_HEADERS, resolveRequestConfig } from "../../src/core/config.js";
import { DEFAULT_VERSION } from "../../src/core/http.js";
import { HostRateLimiter } from "../../src/core/rate-limiter.js";
import { SERVER_NAME, STATUS_RESOURCE_URI } from "../../src/server.js";
import {
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
  readStatusResource,
} from "../helpers/mcp-tool-harness.js";

const realFetch = globalThis.fetch;

const EXPECTED_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Tankerkoenig-Api-Key, X-Bundestag-Dip-Api-Key, X-Lobbyregister-Api-Key, X-Mcp-Packs",
  "access-control-expose-headers": "Mcp-Session-Id",
};

function expectCorsHeaders(headers: Headers): void {
  for (const [name, expected] of Object.entries(EXPECTED_CORS_HEADERS)) {
    expect(headers.get(name)).toBe(expected);
  }
}

async function connectHttpClient(
  mcpUrl: string | URL,
  headers?: Record<string, string>,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    fetch: realFetch,
    ...(headers !== undefined ? { requestInit: { headers } } : {}),
  });
  const client = new Client({ name: "http-transport-test-client", version: "0.1.0" });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
    },
  };
}

function stubUpstreamFetch(
  localBaseUrl: string,
  handler: (url: string) => Response | Promise<Response>,
): { upstreamUrls: string[] } {
  const upstreamUrls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(localBaseUrl)) {
      return realFetch(input, init);
    }
    upstreamUrls.push(url);
    return handler(url);
  });
  return { upstreamUrls };
}

function sendChunkedPost(
  host: string,
  port: number,
  path: string,
  chunks: readonly Buffer[],
): Promise<{
  statusCode: number | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host,
        port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "Transfer-Encoding": "chunked",
        },
      },
      (res) => {
        const bodyChunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => bodyChunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(bodyChunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", (err) => {
      // Ignore EPIPE/ECONNRESET if server closed socket after sending 413
      if (
        (err as NodeJS.ErrnoException).code === "EPIPE" ||
        (err as NodeJS.ErrnoException).code === "ECONNRESET"
      ) {
        return;
      }
      reject(err);
    });
    for (const chunk of chunks) {
      if (!req.destroyed) {
        req.write(chunk);
      }
    }
    if (!req.destroyed) {
      req.end();
    }
  });
}

describe("local stateless Streamable HTTP transport", () => {
  const serversToClose: StartedHttpServer[] = [];

  async function launchServer(
    overrides: Parameters<typeof resolveRequestConfig>[0] = {},
    options?: Parameters<typeof startHttpServer>[1],
  ): Promise<StartedHttpServer> {
    const config = resolveRequestConfig({
      ...overrides,
      baseConfig: {
        host: "127.0.0.1",
        port: 0,
        ...overrides.baseConfig,
      },
    });
    const started = await startHttpServer(config, options);
    serversToClose.push(started);
    return started;
  }

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    while (serversToClose.length > 0) {
      const started = serversToClose.pop();
      if (started) {
        await started.close();
      }
    }
  });

  it("binds on ephemeral port 0, serves GET /healthz with default 16 tools, and closes cleanly", async () => {
    const started = await launchServer();

    expect(started.host).toBe("127.0.0.1");
    expect(started.port).toBeGreaterThan(0);
    expect(started.url).toBe(`http://127.0.0.1:${started.port}`);
    expect(started.baseToolCount).toBe(16);

    const response = await realFetch(`${started.url}/healthz`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      status: "ok",
      version: DEFAULT_VERSION,
      tools: 16,
    });

    // Idempotent close should succeed cleanly even with keep-alive connections
    await started.close();
    await started.close();
  });

  it("reflects filtered base packs and configured base keys in GET /healthz", async () => {
    const filtered = await launchServer({
      baseEnv: { DE_MCP_PACKS: "geo,mobility" },
    });

    expect(filtered.baseToolCount).toBe(6);

    const filteredResponse = await realFetch(`${filtered.url}/healthz`);
    expect(filteredResponse.status).toBe(200);
    expect(await filteredResponse.json()).toEqual({
      status: "ok",
      version: DEFAULT_VERSION,
      tools: 6,
    });

    const baseSecret = "tk-base-healthz-secret-123";
    const keyed = await launchServer({
      baseEnv: { TANKERKOENIG_API_KEY: baseSecret },
    });

    expect(keyed.baseToolCount).toBe(17);

    const keyedResponse = await realFetch(`${keyed.url}/healthz`);
    expect(keyedResponse.status).toBe(200);
    const keyedText = await keyedResponse.text();
    expect(keyedText).not.toContain(baseSecret);
    expect(JSON.parse(keyedText)).toEqual({
      status: "ok",
      version: DEFAULT_VERSION,
      tools: 17,
    });
  });

  it.each(["POST", "PUT", "DELETE", "OPTIONS"])(
    "returns 405 with Allow: GET for %s /healthz",
    async (method) => {
      const started = await launchServer();

      const response = await realFetch(`${started.url}/healthz`, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ error: "Method Not Allowed" });
    },
  );

  it("returns 404 JSON { error: 'Not Found' } for unknown paths", async () => {
    const started = await launchServer();

    const response = await realFetch(`${started.url}/does-not-exist`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Not Found" });
  });

  it("handles OPTIONS /mcp with HTTP 204 and required CORS preflight headers", async () => {
    const started = await launchServer();

    const response = await realFetch(`${started.url}/mcp`, { method: "OPTIONS" });
    expect(response.status).toBe(204);
    expectCorsHeaders(response.headers);
    expect(await response.text()).toBe("");
  });

  it.each(["GET", "DELETE"])(
    "returns 405 with Allow: POST, OPTIONS, CORS headers, and stateless JSON-RPC error for %s /mcp",
    async (method) => {
      const started = await launchServer();

      const response = await realFetch(`${started.url}/mcp`, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
      expectCorsHeaders(response.headers);
      expect(response.headers.get("content-type")).toContain("application/json");
      const payload = (await response.json()) as {
        jsonrpc: string;
        error: { code: number; message: string };
        id: null;
      };
      expect(payload.jsonrpc).toBe("2.0");
      expect(payload.id).toBeNull();
      expect(payload.error.message.toLowerCase()).toContain("stateless");
    },
  );

  it("returns 400 JSON-RPC error with CORS headers on malformed JSON POST /mcp", async () => {
    const started = await launchServer();

    const response = await realFetch(`${started.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: "{not valid json",
    });

    expect(response.status).toBe(400);
    expectCorsHeaders(response.headers);
    const payload = (await response.json()) as {
      jsonrpc: string;
      error: { code: number; message: string };
      id: null;
    };
    expect(payload.jsonrpc).toBe("2.0");
    expect(payload.error.code).toBe(-32700);
  });

  it.each([
    ["invalid ?packs= query", "/mcp?packs=geo,bogus", {}],
    ["empty ?packs= query", "/mcp?packs=", {}],
    ["invalid X-Mcp-Packs header", "/mcp", { "X-Mcp-Packs": "geo,bogus" }],
    ["empty X-Mcp-Packs header", "/mcp", { "X-Mcp-Packs": "   " }],
  ])(
    "returns 400 with CORS headers and validation message on %s",
    async (_label, path, extraHeaders) => {
      const started = await launchServer();

      const response = await realFetch(`${started.url}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...extraHeaders,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });

      expect(response.status).toBe(400);
      expectCorsHeaders(response.headers);
      const payload = (await response.json()) as {
        jsonrpc: string;
        error: { message: string };
      };
      expect(payload.error.message).toMatch(/pack/i);
    },
  );

  it("redacts caller API key header values from 400 validation errors", async () => {
    const started = await launchServer();
    const secret = "tk-http-validation-secret-999";

    const response = await realFetch(`${started.url}/mcp?packs=${encodeURIComponent(secret)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Tankerkoenig-Api-Key": secret,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });

    expect(response.status).toBe(400);
    const bodyText = await response.text();
    expect(bodyText).not.toContain(secret);
    expect(bodyText).toContain("[REDACTED]");
  });

  it("allows POST /mcp payloads at the exact 64 KB (65,536-byte) boundary", async () => {
    const started = await launchServer();
    const basePrefix = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"';
    const baseSuffix = '"}}';
    const exact64Kb =
      basePrefix + "x".repeat(65_536 - basePrefix.length - baseSuffix.length) + baseSuffix;
    expect(Buffer.byteLength(exact64Kb, "utf8")).toBe(65_536);

    const response = await realFetch(`${started.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: exact64Kb,
    });
    expect(response.status).toBe(200);
    await response.text();
  });

  it("rejects POST /mcp payloads exceeding 64 KB by Content-Length with HTTP 413 and CORS headers", async () => {
    const started = await launchServer();
    const basePrefix = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"';
    const baseSuffix = '"}}';
    const overByOne =
      basePrefix + "x".repeat(65_537 - basePrefix.length - baseSuffix.length) + baseSuffix;
    expect(Buffer.byteLength(overByOne, "utf8")).toBe(65_537);

    const response = await realFetch(`${started.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: overByOne,
    });
    expect(response.status).toBe(413);
    expectCorsHeaders(response.headers);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toMatch(/65536|64\s*KB|large/i);
  });

  it("aborts oversized chunked POST /mcp streams exceeding 64 KB with HTTP 413 and CORS headers", async () => {
    const started = await launchServer();

    const chunkedResponse = await sendChunkedPost(started.host, started.port, "/mcp", [
      Buffer.alloc(40_000, "a"),
      Buffer.alloc(30_000, "b"),
    ]);
    expect(chunkedResponse.statusCode).toBe(413);
    expect(chunkedResponse.headers["access-control-allow-origin"]).toBe("*");
  });

  it("serves stateless Streamable HTTP MCP (tools/list, resources/list, de://status) with CORS headers", async () => {
    const started = await launchServer();

    // Verify raw POST /mcp response carries CORS headers
    const rawInit = await realFetch(`${started.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "raw-cors-check", version: "0.1.0" },
        },
      }),
    });
    expect(rawInit.status).toBe(200);
    expectCorsHeaders(rawInit.headers);
    expect(rawInit.headers.get("mcp-session-id")).toBeNull();
    await rawInit.text();

    // Verify full MCP SDK StreamableHTTPClientTransport handshake
    const conn = await connectHttpClient(`${started.url}/mcp`);
    try {
      expect(conn.client.getServerVersion()).toEqual({
        name: SERVER_NAME,
        version: DEFAULT_VERSION,
      });

      const { tools } = await conn.client.listTools();
      expect(tools).toHaveLength(16);

      const { resources } = await conn.client.listResources();
      expect(resources.map((resource) => resource.uri)).toContain(STATUS_RESOURCE_URI);

      const { payload } = await readStatusResource(conn.client);
      expect(payload.name).toBe(SERVER_NAME);
      expect(payload.version).toBe(DEFAULT_VERSION);
      expect(payload.toolCount).toBe(16);
      expect(payload.activePacks).toEqual(["geo", "weather", "mobility", "business", "civic"]);
      expect(payload.skippedPacks).toEqual(["keyed"]);
      expect(payload.availableWithKey).toHaveLength(3);
    } finally {
      await conn.close();
    }
  });

  it("shares the process-wide TtlLruCache across separate stateless HTTP tool calls", async () => {
    const started = await launchServer();
    const feiertageFixture = loadJsonFixture("geo-calendar/feiertage-by-2026.json");
    const { upstreamUrls } = stubUpstreamFetch(started.url, () => jsonResponse(feiertageFixture));

    const client1 = await connectHttpClient(`${started.url}/mcp`);
    try {
      const firstResult = await client1.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });
      expect(firstResult.isError).toBeUndefined();
      const firstPayload = parseToolPayload<{ source: string; cached: boolean }>(firstResult);
      expect(firstPayload.source).toBe("feiertage-api.de");
      expect(firstPayload.cached).toBe(false);
    } finally {
      await client1.close();
    }

    const client2 = await connectHttpClient(`${started.url}/mcp`);
    try {
      const secondResult = await client2.client.callTool({
        name: "de_public_holidays",
        arguments: { year: 2026, state: "BY" },
      });
      expect(secondResult.isError).toBeUndefined();
      const secondPayload = parseToolPayload<{ source: string; cached: boolean }>(secondResult);
      expect(secondPayload.source).toBe("feiertage-api.de");
      expect(secondPayload.cached).toBe(true);

      const { payload: status } = await readStatusResource(client2.client);
      expect(status.cache?.size).toBeGreaterThanOrEqual(1);
      expect(status.cache?.hits).toBeGreaterThanOrEqual(1);
    } finally {
      await client2.close();
    }

    expect(upstreamUrls).toHaveLength(1);
  });

  it("shares the process-wide HostRateLimiter across separate stateless HTTP requests", async () => {
    const rateLimiter = new HostRateLimiter();
    for (let i = 0; i < 49; i += 1) {
      rateLimiter.consume("www.tagesschau.de");
    }

    const started = await launchServer({}, { rateLimiter });
    const newsFixture = loadJsonFixture("business-civic/tagesschau-news.json");
    const { upstreamUrls } = stubUpstreamFetch(started.url, () => jsonResponse(newsFixture));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const client1 = await connectHttpClient(`${started.url}/mcp`);
    try {
      const ok = await client1.client.callTool({
        name: "de_news",
        arguments: { mode: "news", ressort: "inland" },
      });
      expect(ok.isError).toBeUndefined();
    } finally {
      await client1.close();
    }

    const client2 = await connectHttpClient(`${started.url}/mcp`);
    try {
      const limited = await client2.client.callTool({
        name: "de_news",
        arguments: { mode: "news", ressort: "wirtschaft" },
      });
      expect(limited.isError).toBe(true);
      const errPayload = parseToolPayload<{ error: { code: string; host: string } }>(limited);
      expect(errPayload.error.code).toBe("RATE_LIMITED");
      expect(errPayload.error.host).toBe("www.tagesschau.de");
    } finally {
      await client2.close();
    }

    expect(upstreamUrls).toHaveLength(1);
  });

  it.each([
    [KEY_HEADERS.tankerkoenig, "de_fuel_prices", "tk-per-request-secret-1"],
    [KEY_HEADERS.bundestagDip, "de_bundestag_bills", "dip-per-request-secret-2"],
    [KEY_HEADERS.lobbyregister, "de_lobbyregister", "lobby-per-request-secret-3"],
  ])(
    "unlocks only %s -> %s for that request without leaking the secret or affecting unauthenticated requests",
    async (headerName, expectedTool, secret) => {
      const started = await launchServer();

      const [authedClient, unauthedClient] = await Promise.all([
        connectHttpClient(`${started.url}/mcp`, { [headerName]: secret }),
        connectHttpClient(`${started.url}/mcp`),
      ]);

      try {
        const [authedTools, unauthedTools, authedStatus] = await Promise.all([
          authedClient.client.listTools(),
          unauthedClient.client.listTools(),
          readStatusResource(authedClient.client),
        ]);

        expect(authedTools.tools).toHaveLength(17);
        expect(authedTools.tools.map((tool) => tool.name)).toContain(expectedTool);
        expect(authedStatus.payload.toolCount).toBe(17);
        expect(authedStatus.payload.activePacks).toContain("keyed");
        expect(authedStatus.payload.availableWithKey.map((item) => item.tool)).not.toContain(
          expectedTool,
        );
        expect(authedStatus.payload.availableWithKey).toHaveLength(2);
        expect(authedStatus.rawText).not.toContain(secret);

        expect(unauthedTools.tools).toHaveLength(16);
        expect(unauthedTools.tools.map((tool) => tool.name)).not.toContain(expectedTool);
      } finally {
        await Promise.all([authedClient.close(), unauthedClient.close()]);
      }
    },
  );

  it("isolates keyed tool cache entries per caller API key fingerprint and redacts secrets on errors and logs", async () => {
    const started = await launchServer();
    const keyAlpha = "tk-caller-alpha-secret-111";
    const keyBeta = "tk-caller-beta-invalid-222";
    const stationsFixture = loadJsonFixture("keyed-optional/tankerkoenig-list-e10.json");

    const { upstreamUrls } = stubUpstreamFetch(started.url, (url) =>
      url.includes(keyAlpha)
        ? jsonResponse(stationsFixture)
        : new Response(`Unauthorized for ${keyBeta}`, { status: 401 }),
    );
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const queryArgs = { lat: 52.52, lon: 13.405, radiusKm: 5, fuelType: "e10" };

    // Caller Alpha fetches live data
    const alphaFirst = await connectHttpClient(`${started.url}/mcp`, {
      [KEY_HEADERS.tankerkoenig]: keyAlpha,
    });
    try {
      const res = await alphaFirst.client.callTool({
        name: "de_fuel_prices",
        arguments: queryArgs,
      });
      expect(res.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(res).cached).toBe(false);
    } finally {
      await alphaFirst.close();
    }

    // Caller Alpha hits its own fingerprinted cache on a new stateless HTTP connection
    const alphaSecond = await connectHttpClient(`${started.url}/mcp`, {
      [KEY_HEADERS.tankerkoenig]: keyAlpha,
    });
    try {
      const res = await alphaSecond.client.callTool({
        name: "de_fuel_prices",
        arguments: queryArgs,
      });
      expect(res.isError).toBeUndefined();
      expect(parseToolPayload<{ cached: boolean }>(res).cached).toBe(true);
    } finally {
      await alphaSecond.close();
    }

    // Caller Beta with a different/invalid key MUST miss Alpha's cache and get a redacted error
    const betaClient = await connectHttpClient(`${started.url}/mcp`, {
      [KEY_HEADERS.tankerkoenig]: keyBeta,
    });
    try {
      const res = await betaClient.client.callTool({
        name: "de_fuel_prices",
        arguments: queryArgs,
      });
      expect(res.isError).toBe(true);
      const text = getToolText(res);
      expect(text).not.toContain(keyBeta);
      expect(text).not.toContain(keyAlpha);
      expect(JSON.parse(text).error.code).toBe("UPSTREAM_AUTH_ERROR");
    } finally {
      await betaClient.close();
    }

    // Follow-up unauthenticated caller still sees strictly 16 tools
    const unauthedFollowUp = await connectHttpClient(`${started.url}/mcp`);
    try {
      const { tools } = await unauthedFollowUp.client.listTools();
      expect(tools).toHaveLength(16);
      expect(tools.map((tool) => tool.name)).not.toContain("de_fuel_prices");
    } finally {
      await unauthedFollowUp.close();
    }

    expect(upstreamUrls).toHaveLength(2);
    const loggedStderr = stderrSpy.mock.calls.flat().join(" ");
    expect(loggedStderr).not.toContain(keyAlpha);
    expect(loggedStderr).not.toContain(keyBeta);
  });

  it.each([
    ["?packs=geo,mobility query parameter", "/mcp?packs=geo,mobility", undefined],
    ["X-Mcp-Packs: geo,mobility header", "/mcp", { "X-Mcp-Packs": "geo,mobility" }],
  ])(
    "narrows tools to 6 via %s without mutating base /healthz count or subsequent default requests",
    async (_label, path, headers) => {
      const started = await launchServer();

      const filteredClient = await connectHttpClient(`${started.url}${path}`, headers);
      try {
        const { tools } = await filteredClient.client.listTools();
        expect(tools).toHaveLength(6);
        expect(tools.map((tool) => tool.name)).toEqual([
          "de_lookup_postcode",
          "de_geocode",
          "de_public_holidays",
          "de_school_holidays",
          "de_autobahn_status",
          "de_electricity_grid",
        ]);
      } finally {
        await filteredClient.close();
      }

      const healthz = await realFetch(`${started.url}/healthz`);
      expect(healthz.status).toBe(200);
      expect(await healthz.json()).toEqual({
        status: "ok",
        version: DEFAULT_VERSION,
        tools: 16,
      });

      const defaultClient = await connectHttpClient(`${started.url}/mcp`);
      try {
        const { tools } = await defaultClient.client.listTools();
        expect(tools).toHaveLength(16);
      } finally {
        await defaultClient.close();
      }
    },
  );
});
