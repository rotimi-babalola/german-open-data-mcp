import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  KEY_ENV_VARS,
  KEY_HEADERS,
  parseCliConfig,
  resolveRequestConfig,
} from "../../../src/core/config.js";
import {
  RateLimitError,
  UpstreamHttpError,
  formatToolError,
  formatToolResult,
  redactHeaders,
  redactSecrets,
} from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  createStderrLogger,
  registerToolPacks,
  type ToolPack,
} from "../../../src/core/registry.js";

function parseTextPayload(result: {
  content: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  const first = result.content[0];
  expect(first?.type).toBe("text");
  expect(typeof first?.text).toBe("string");
  return JSON.parse(first!.text!) as Record<string, unknown>;
}

describe("redactSecrets", () => {
  it("redacts apikey, api_key, and key query parameters case-insensitively and when URL-encoded", () => {
    const raw =
      "GET https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5&apikey=tk-123&API_KEY=secret2&Key=secret3&rad=5 " +
      "encoded=https%3A%2F%2Fapi.test%2Flist%3Fapikey%3Denc-secret-1%26api%5Fkey%3Denc-secret-2%26key%3Denc-secret-3%26ok%3D1";
    const cleaned = redactSecrets(raw);

    for (const secret of [
      "tk-123",
      "secret2",
      "secret3",
      "enc-secret-1",
      "enc-secret-2",
      "enc-secret-3",
    ]) {
      expect(cleaned).not.toContain(secret);
    }
    expect(cleaned).toContain("lat=52.5");
    expect(cleaned).toContain("rad=5");
    expect(cleaned).toContain("apikey=[REDACTED]");
    expect(cleaned).toContain("API_KEY=[REDACTED]");
    expect(cleaned).toContain("Key=[REDACTED]");
  });

  it("redacts Authorization (including multi-clause values) and X-*-Api-Key headers and explicit runtime secrets", () => {
    const raw = [
      "Authorization: ApiKey dip-super-secret",
      "authorization: Bearer bearer-tok-999",
      'Authorization: Digest realm="api", response="digest-secret-888"',
      "X-Tankerkoenig-Api-Key: tk-header-secret",
      "x-bundestag-dip-api-key: dip-header-secret",
      "X-Lobbyregister-Api-Key: lobby-header-secret",
      "Upstream echoed raw-key-xyz in body",
    ].join("\n");

    const cleaned = redactSecrets(raw, ["raw-key-xyz"]);

    for (const secret of [
      "dip-super-secret",
      "bearer-tok-999",
      "digest-secret-888",
      "tk-header-secret",
      "dip-header-secret",
      "lobby-header-secret",
      "raw-key-xyz",
    ]) {
      expect(cleaned).not.toContain(secret);
    }
    expect(cleaned).toContain("[REDACTED]");
  });
});

describe("formatToolResult", () => {
  it("formats attributed CallToolResult JSON without mutating input", () => {
    const items = [{ id: 1, name: "Berlin" }];
    const result = formatToolResult({
      source: "openplzapi.org",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: true,
      data: { items },
    });

    expect(result.isError).toBeUndefined();
    const payload = parseTextPayload(result);
    expect(payload).toEqual({
      source: "openplzapi.org",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: true,
      data: { items: [{ id: 1, name: "Berlin" }] },
    });
    expect(payload["truncated"]).toBeUndefined();
  });

  it("truncates large array payloads cleanly within maxResponseChars while preserving valid JSON and Date fields", () => {
    const originalItems = Array.from({ length: 200 }, (_, idx) => ({
      id: idx + 1,
      title: `Roadwork segment ${idx + 1} along Autobahn A3`,
      description: "Lane closure and speed reduction between junctions.",
    }));
    const updatedAt = new Date("2026-12-12T09:30:00.000Z");
    const originalData = { roadId: "A3", updatedAt, roadworks: originalItems };

    const maxChars = 1500;
    const result = formatToolResult({
      source: "verkehr.autobahn.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: false,
      data: originalData,
      maxResponseChars: maxChars,
    });

    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(maxChars);

    const payload = JSON.parse(text) as {
      source: string;
      retrievedAt: string;
      cached: boolean;
      truncated: boolean;
      hint: string;
      data: { roadId: string; updatedAt: string; roadworks: unknown[] };
    };
    expect(payload.source).toBe("verkehr.autobahn.de");
    expect(payload.truncated).toBe(true);
    expect(typeof payload.hint).toBe("string");
    expect(payload.hint.length).toBeGreaterThan(0);
    expect(payload.data.roadId).toBe("A3");
    expect(payload.data.updatedAt).toBe("2026-12-12T09:30:00.000Z");
    expect(payload.data.roadworks.length).toBeGreaterThan(0);
    expect(payload.data.roadworks.length).toBeLessThan(originalItems.length);
    // Input must never be mutated
    expect(originalData.roadworks.length).toBe(200);
  });

  it("handles oversized non-array string payloads and tight budgets while keeping valid JSON", () => {
    const maxChars = 350;
    const result = formatToolResult({
      source: "auswaertiges-amt.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: {
        country: "DE",
        advisoryText: "A".repeat(5000),
      },
      maxResponseChars: maxChars,
    });

    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(maxChars);
    const payload = JSON.parse(text) as Record<string, unknown>;
    expect(payload["truncated"]).toBe(true);
    expect(payload["source"]).toBe("auswaertiges-amt.de");
  });
});

describe("formatToolError", () => {
  it("formats timeouts, HTTP 4xx/5xx, RateLimitError, and ZodError as isError: true with hints and secret redaction", () => {
    const timeoutErr = new DOMException(
      "Request timed out for ?apikey=leak-timeout",
      "TimeoutError",
    );
    const timeoutResult = formatToolError(timeoutErr, {
      source: "brightsky.dev",
      secrets: ["leak-timeout"],
    });
    expect(timeoutResult.isError).toBe(true);
    const timeoutPayload = parseTextPayload(timeoutResult) as {
      error: { code: string; message: string; hint: string };
    };
    expect(timeoutPayload.error.code).toBe("UPSTREAM_TIMEOUT");
    expect(timeoutPayload.error.message).not.toContain("leak-timeout");

    const authResult = formatToolError(
      new UpstreamHttpError(
        401,
        "Unauthorized calling https://search.dip.bundestag.de/api/v1/vorgang with Authorization: ApiKey super-secret-dip",
      ),
      { source: "dip.bundestag.de" },
    );
    expect(authResult.isError).toBe(true);
    const authPayload = parseTextPayload(authResult) as {
      error: { code: string; status: number; message: string; hint: string };
    };
    expect(authPayload.error.code).toBe("UPSTREAM_AUTH_ERROR");
    expect(authPayload.error.status).toBe(401);
    expect(authPayload.error.message).not.toContain("super-secret-dip");

    const serverResult = formatToolError(new UpstreamHttpError(503, "Service Unavailable"), {
      source: "smard.de",
    });
    expect(serverResult.isError).toBe(true);
    expect((parseTextPayload(serverResult) as { error: { code: string } }).error.code).toBe(
      "UPSTREAM_SERVER_ERROR",
    );

    const rateLimitResult = formatToolError(new RateLimitError("www.tagesschau.de", 42), {
      source: "tagesschau.de",
    });
    expect(rateLimitResult.isError).toBe(true);
    const rlPayload = parseTextPayload(rateLimitResult) as {
      error: { code: string; retryAfterSeconds: number; hint: string };
    };
    expect(rlPayload.error.code).toBe("RATE_LIMITED");
    expect(rlPayload.error.retryAfterSeconds).toBe(42);
    expect(rlPayload.error.hint).toContain("42");

    const parsed = z
      .object({ postalCode: z.string().regex(/^\d{5}$/) })
      .safeParse({ postalCode: "abc" });
    expect(parsed.success).toBe(false);
    if (parsed.success) {
      throw new Error("Expected Zod failure");
    }
    const zodResult = formatToolError(parsed.error, {
      source: "openplzapi.org",
      context: "upstream",
    });
    expect(zodResult.isError).toBe(true);
    const zodPayload = parseTextPayload(zodResult) as {
      error: { code: string; issues: Array<{ path: string; message: string }> };
    };
    expect(zodPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
    expect(zodPayload.error.issues[0]?.path).toBe("postalCode");
  });

  it("handles HTTP 404/429, input ZodError, nested Error.cause secret redaction, non-Error throws, and redactHeaders", () => {
    const notFound = formatToolError(new UpstreamHttpError(404, "Not found"));
    expect((parseTextPayload(notFound) as { error: { code: string } }).error.code).toBe(
      "UPSTREAM_CLIENT_ERROR",
    );

    const throttled = formatToolError(
      new UpstreamHttpError(429, "Too Many Requests", { retryAfterSeconds: 30 }),
    );
    const throttledPayload = parseTextPayload(throttled) as {
      error: { code: string; retryAfterSeconds: number; hint: string };
    };
    expect(throttledPayload.error.code).toBe("UPSTREAM_RATE_LIMITED");
    expect(throttledPayload.error.retryAfterSeconds).toBe(30);
    expect(throttledPayload.error.hint).toContain("30");

    const nested = new Error("Outer fetch failure", {
      cause: new Error("Failed GET https://api.test/v1?api_key=nested-secret-777"),
    });
    const nestedResult = formatToolError(nested);
    const nestedText = nestedResult.content[0]?.type === "text" ? nestedResult.content[0].text : "";
    expect(nestedText).not.toContain("nested-secret-777");
    expect(nestedText).toContain("[REDACTED]");

    const inputParsed = z.object({ limit: z.number().min(1) }).safeParse({ limit: 0 });
    expect(inputParsed.success).toBe(false);
    if (!inputParsed.success) {
      const inputErr = formatToolError(inputParsed.error, { context: "input" });
      expect((parseTextPayload(inputErr) as { error: { code: string } }).error.code).toBe(
        "INVALID_INPUT",
      );
    }

    const stringErr = formatToolError("raw throw with key=raw-throw-secret");
    const stringText = stringErr.content[0]?.type === "text" ? stringErr.content[0].text : "";
    expect(stringText).not.toContain("raw-throw-secret");
    expect(JSON.parse(stringText).error.code).toBe("TOOL_EXECUTION_ERROR");

    expect(
      redactHeaders({
        Authorization: "Bearer abc",
        "X-Lobbyregister-Api-Key": "lobby-999",
        "User-Agent": "german-open-data-mcp/0.1.0",
      }),
    ).toEqual({
      Authorization: "[REDACTED]",
      "X-Lobbyregister-Api-Key": "[REDACTED]",
      "User-Agent": "german-open-data-mcp/0.1.0",
    });
  });
});

function createFixturePacks(): ToolPack[] {
  return [
    {
      id: "geo",
      description: "Geo fixtures",
      tools: [
        {
          name: "de_lookup_postcode",
          pack: "geo",
          title: "Lookup Postcode",
          description: "Look up German postcodes.",
          inputSchema: {
            postalCode: z.string(),
          },
          // Intentionally try to pass weaker annotations; registry must enforce read-only annotations
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false,
          },
          async execute(input, ctx) {
            return formatToolResult({
              source: "openplzapi.org",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              cached: false,
              maxResponseChars: ctx.config.maxResponseChars,
              data: { postalCode: input["postalCode"], items: [{ name: "Berlin" }] },
            });
          },
        },
      ],
    },
    {
      id: "mobility",
      description: "Mobility fixtures",
      tools: [
        {
          name: "de_autobahn_status",
          pack: "mobility",
          title: "Autobahn Status",
          description: "Live Autobahn traffic status.",
          inputSchema: {
            mode: z.enum(["large", "fail-auth", "fail-rate-limit", "fail-timeout", "fail-zod"]),
          },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute(input, ctx) {
            if (input["mode"] === "fail-auth") {
              throw new UpstreamHttpError(
                401,
                `Denied for X-Tankerkoenig-Api-Key: ${ctx.config.keys.tankerkoenig ?? "none"}`,
              );
            }
            if (input["mode"] === "fail-rate-limit") {
              throw new RateLimitError("www.tagesschau.de", 15);
            }
            if (input["mode"] === "fail-timeout") {
              throw new DOMException(
                `Timed out with secret ${ctx.config.keys.tankerkoenig ?? ""}`,
                "TimeoutError",
              );
            }
            if (input["mode"] === "fail-zod") {
              z.object({ count: z.number() }).parse({ count: "bad" });
            }
            return formatToolResult({
              source: "verkehr.autobahn.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              maxResponseChars: 600,
              data: {
                items: Array.from({ length: 100 }, (_, i) => ({
                  id: i + 1,
                  note: "Roadwork alert on A3",
                })),
              },
            });
          },
        },
      ],
    },
    {
      id: "keyed",
      description: "Optional keyed fixtures",
      tools: [
        {
          name: "de_fuel_prices",
          pack: "keyed",
          title: "Fuel Prices",
          description: "Live fuel prices via Tankerkoenig.",
          inputSchema: { city: z.string() },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          requiresKeyEnv: KEY_ENV_VARS.tankerkoenig,
          requiresKeyHeader: KEY_HEADERS.tankerkoenig,
          docsUrl: "https://creativecommons.tankerkoenig.de/",
          async execute(input) {
            return formatToolResult({
              source: "tankerkoenig.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              data: { city: input["city"], cheapestE10: 1.719 },
            });
          },
        },
        {
          name: "de_bundestag_bills",
          pack: "keyed",
          title: "Bundestag Bills",
          description: "Bundestag DIP legislative search.",
          inputSchema: { query: z.string() },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          requiresKeyEnv: KEY_ENV_VARS.bundestagDip,
          requiresKeyHeader: KEY_HEADERS.bundestagDip,
          docsUrl: "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api",
          async execute() {
            return formatToolResult({
              source: "dip.bundestag.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              data: { bills: [] },
            });
          },
        },
        {
          name: "de_lobbyregister",
          pack: "keyed",
          title: "Lobbyregister",
          description: "Bundestag Lobbyregister search.",
          inputSchema: { query: z.string() },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          requiresKeyEnv: KEY_ENV_VARS.lobbyregister,
          requiresKeyHeader: KEY_HEADERS.lobbyregister,
          docsUrl:
            "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/api-dokumentation",
          async execute() {
            return formatToolResult({
              source: "lobbyregister.bundestag.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              data: { entries: [] },
            });
          },
        },
      ],
    },
  ];
}

async function connectTestServer(
  config: ReturnType<typeof resolveRequestConfig>,
  options?: Parameters<typeof registerToolPacks>[3],
) {
  const server = new McpServer({ name: "test-german-open-data", version: "0.1.0" });
  const summary = registerToolPacks(server, createFixturePacks(), config, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.1.0" });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    server,
    summary,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

describe("registerToolPacks via real McpServer + InMemoryTransport", () => {
  it("registers only zero-key tools by default, enforces read-only annotations, and lists unconfigured keyed tools in availableWithKey", async () => {
    const config = resolveRequestConfig();
    const harness = await connectTestServer(config);

    try {
      const { tools } = await harness.client.listTools();
      const toolNames = tools.map((t) => t.name);

      expect(toolNames).toEqual(["de_lookup_postcode", "de_autobahn_status"]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }

      expect(harness.summary.activePacks).toEqual(["geo", "mobility"]);
      expect(harness.summary.skippedPacks).toEqual(["keyed"]);
      expect(harness.summary.registeredTools).toEqual(["de_lookup_postcode", "de_autobahn_status"]);
      expect(harness.summary.availableWithKey).toEqual([
        {
          tool: "de_fuel_prices",
          envVar: "TANKERKOENIG_API_KEY",
          headerName: "X-Tankerkoenig-Api-Key",
          docsUrl: "https://creativecommons.tankerkoenig.de/",
        },
        {
          tool: "de_bundestag_bills",
          envVar: "BUNDESTAG_DIP_API_KEY",
          headerName: "X-Bundestag-Dip-Api-Key",
          docsUrl: "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api",
        },
        {
          tool: "de_lobbyregister",
          envVar: "LOBBYREGISTER_API_KEY",
          headerName: "X-Lobbyregister-Api-Key",
          docsUrl:
            "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/api-dokumentation",
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("unlocks only the matching keyed tool when X-Tankerkoenig-Api-Key is supplied and never leaks the secret in summary", async () => {
    const secret = "tk-ultra-secret-value";
    const config = resolveRequestConfig({
      headers: new Headers({ "X-Tankerkoenig-Api-Key": secret }),
    });
    const harness = await connectTestServer(config);

    try {
      const { tools } = await harness.client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        "de_lookup_postcode",
        "de_autobahn_status",
        "de_fuel_prices",
      ]);
      expect(harness.summary.activePacks).toEqual(["geo", "mobility", "keyed"]);
      expect(harness.summary.availableWithKey.map((item) => item.tool)).toEqual([
        "de_bundestag_bills",
        "de_lobbyregister",
      ]);
      expect(JSON.stringify(harness.summary)).not.toContain(secret);
    } finally {
      await harness.close();
    }
  });

  it("respects pack filtering even when a keyed API key is present", async () => {
    const parsed = parseCliConfig(["--packs", "geo"], {
      TANKERKOENIG_API_KEY: "tk-present-but-pack-excluded",
    });
    expect(parsed.action).toBe("run");
    if (parsed.action !== "run") {
      throw new Error("Expected run action");
    }

    const harness = await connectTestServer(parsed.config);
    try {
      const { tools } = await harness.client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["de_lookup_postcode"]);
      expect(harness.summary.activePacks).toEqual(["geo"]);
      expect(harness.summary.skippedPacks).toEqual(["mobility", "keyed"]);
      expect(JSON.stringify(harness.summary)).not.toContain("tk-present-but-pack-excluded");
    } finally {
      await harness.close();
    }
  });

  it("unlocks only the matching keyed tool across Tankerkoenig, DIP, and Lobbyregister while ignoring blank keys", async () => {
    const dipSecret = "dip-header-secret-111";
    const lobbySecret = "lobby-env-secret-222";
    const config = resolveRequestConfig({
      baseEnv: {
        TANKERKOENIG_API_KEY: "   ",
        LOBBYREGISTER_API_KEY: lobbySecret,
      },
      headers: new Headers({
        "X-Tankerkoenig-Api-Key": "",
        "X-Bundestag-Dip-Api-Key": dipSecret,
      }),
    });
    const harness = await connectTestServer(config);

    try {
      const { tools } = await harness.client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        "de_lookup_postcode",
        "de_autobahn_status",
        "de_bundestag_bills",
        "de_lobbyregister",
      ]);
      expect(harness.summary.activePacks).toEqual(["geo", "mobility", "keyed"]);
      expect(harness.summary.availableWithKey.map((item) => item.tool)).toEqual(["de_fuel_prices"]);
      expect(JSON.stringify(harness.summary)).not.toContain(dipSecret);
      expect(JSON.stringify(harness.summary)).not.toContain(lobbySecret);
    } finally {
      await harness.close();
    }
  });

  it("executes tools end-to-end with attribution, JSON-valid truncation, and secret-redacted isError responses", async () => {
    const secret = "tk-call-secret-999";
    const customLogs: string[] = [];
    const customLogger = {
      debug: (msg: string, meta?: Record<string, unknown>) =>
        customLogs.push(`${msg} ${JSON.stringify(meta ?? {})}`),
      info: (msg: string, meta?: Record<string, unknown>) =>
        customLogs.push(`${msg} ${JSON.stringify(meta ?? {})}`),
      warn: (msg: string, meta?: Record<string, unknown>) =>
        customLogs.push(`${msg} ${JSON.stringify(meta ?? {})}`),
      error: (msg: string, meta?: Record<string, unknown>) =>
        customLogs.push(`${msg} ${JSON.stringify(meta ?? {})}`),
    };
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const config = resolveRequestConfig({
      headers: new Headers({ "X-Tankerkoenig-Api-Key": secret }),
    });
    const harness = await connectTestServer(config, { logger: customLogger });

    try {
      const okCall = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "10115" },
      });
      expect(okCall.isError).toBeUndefined();
      const okPayload = parseTextPayload(
        okCall as { content: Array<{ type: string; text?: string }> },
      );
      expect(okPayload["source"]).toBe("openplzapi.org");
      expect(okPayload["cached"]).toBe(false);

      const largeCall = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { mode: "large" },
      });
      expect(largeCall.isError).toBeUndefined();
      const largeContent = (largeCall as { content: Array<{ type: string; text?: string }> })
        .content[0];
      expect(largeContent?.text?.length).toBeLessThanOrEqual(600);
      const largePayload = JSON.parse(largeContent!.text!) as { truncated: boolean };
      expect(largePayload.truncated).toBe(true);

      const authErrorCall = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { mode: "fail-auth" },
      });
      expect(authErrorCall.isError).toBe(true);
      const authText =
        (authErrorCall as { content: Array<{ type: string; text?: string }> }).content[0]?.text ??
        "";
      expect(authText).not.toContain(secret);
      expect(JSON.parse(authText).error.code).toBe("UPSTREAM_AUTH_ERROR");

      const rlErrorCall = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { mode: "fail-rate-limit" },
      });
      expect(rlErrorCall.isError).toBe(true);
      const rlPayload = parseTextPayload(
        rlErrorCall as { content: Array<{ type: string; text?: string }> },
      ) as {
        error: { code: string; retryAfterSeconds: number };
      };
      expect(rlPayload.error.code).toBe("RATE_LIMITED");
      expect(rlPayload.error.retryAfterSeconds).toBe(15);

      const timeoutCall = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { mode: "fail-timeout" },
      });
      expect(timeoutCall.isError).toBe(true);
      const timeoutText =
        (timeoutCall as { content: Array<{ type: string; text?: string }> }).content[0]?.text ?? "";
      expect(timeoutText).not.toContain(secret);
      expect(JSON.parse(timeoutText).error.code).toBe("UPSTREAM_TIMEOUT");

      const zodCall = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { mode: "fail-zod" },
      });
      expect(zodCall.isError).toBe(true);
      const zodPayload = parseTextPayload(
        zodCall as { content: Array<{ type: string; text?: string }> },
      ) as {
        error: { code: string; issues: Array<{ path: string }> };
      };
      expect(zodPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
      expect(zodPayload.error.issues[0]?.path).toBe("count");

      // Even custom loggers receive pre-redacted error strings and stdout stays untouched
      expect(customLogs.length).toBeGreaterThan(0);
      expect(customLogs.join("\n")).not.toContain(secret);
      expect(stdoutSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
      stdoutSpy.mockRestore();
    }
  });
});

describe("createStderrLogger", () => {
  it("writes exclusively to stderr via console.error, redacts secrets, and never writes to stdout", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      const logger = createStderrLogger({ secrets: ["raw-secret-token"] });
      logger.info("Fetching https://example.test/?apikey=query-secret-1", {
        headers: { Authorization: "Bearer hdr-secret-2" },
        note: "Contains raw-secret-token",
      });
      logger.warn("Warn with X-Bundestag-Dip-Api-Key: dip-secret-3");
      logger.error("Error with api_key=err-secret-4");
      logger.debug("Debug trace");

      expect(errorSpy).toHaveBeenCalledTimes(4);
      expect(logSpy).not.toHaveBeenCalled();
      expect(stdoutSpy).not.toHaveBeenCalled();

      const logged = errorSpy.mock.calls.map((args) => args.join(" ")).join("\n");
      for (const secret of [
        "query-secret-1",
        "hdr-secret-2",
        "raw-secret-token",
        "dip-secret-3",
        "err-secret-4",
      ]) {
        expect(logged).not.toContain(secret);
      }
      expect(logged).toContain("[REDACTED]");
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });
});
