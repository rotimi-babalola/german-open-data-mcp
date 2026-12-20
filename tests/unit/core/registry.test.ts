import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseCliConfig, resolveRequestConfig } from "../../../src/core/config.js";
import { RateLimitError, UpstreamHttpError } from "../../../src/core/errors.js";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  planToolPackRegistration,
  registerToolPacks,
  type HttpClient,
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

function createFixturePacks(): ToolPack[] {
  return [
    {
      id: "geo",
      description: "Geo fixtures",
      tools: [
        defineTool({
          name: "de_lookup_postcode",
          pack: "geo",
          title: "Lookup Postcode",
          description: "Look up German postcodes.",
          inputSchema: {
            postalCode: z.string(),
            limit: z.number().int().default(15),
          },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true,
          },
          async execute(input, ctx) {
            // Typed input inferred directly from inputSchema — zero casts
            const code: string = input.postalCode;
            const limit: number = input.limit;
            return formatToolResult({
              source: "openplzapi.org",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              cached: false,
              maxResponseChars: ctx.config.maxResponseChars,
              data: { postalCode: code, limit, items: [{ name: "Berlin" }] },
            });
          },
        }),
      ],
    },
    {
      id: "mobility",
      description: "Mobility fixtures",
      tools: [
        defineTool({
          name: "de_autobahn_status",
          pack: "mobility",
          title: "Autobahn Status",
          description: "Live Autobahn traffic status.",
          inputSchema: {
            mode: z.enum([
              "large",
              "fail-auth",
              "fail-rate-limit",
              "fail-timeout",
              "fail-zod",
              "fail-cause",
            ]),
          },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute(input, ctx) {
            if (input.mode === "fail-auth") {
              throw new UpstreamHttpError(
                401,
                `Denied for X-Tankerkoenig-Api-Key: ${ctx.config.keys.tankerkoenig ?? "none"}`,
              );
            }
            if (input.mode === "fail-rate-limit") {
              throw new RateLimitError("www.tagesschau.de", 15);
            }
            if (input.mode === "fail-timeout") {
              throw new DOMException(
                `Timed out with secret ${ctx.config.keys.tankerkoenig ?? ""}`,
                "TimeoutError",
              );
            }
            if (input.mode === "fail-zod") {
              z.object({ count: z.number() }).parse({ count: "bad" });
            }
            if (input.mode === "fail-cause") {
              throw new Error("Fetch failed", {
                cause: new Error(`ECONNREFUSED for ${ctx.config.keys.tankerkoenig ?? ""}`),
              });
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
        }),
      ],
    },
    {
      id: "keyed",
      description: "Optional keyed fixtures",
      tools: [
        defineTool({
          name: "de_fuel_prices",
          pack: "keyed",
          title: "Fuel Prices",
          description: "Live fuel prices via Tankerkoenig.",
          inputSchema: { city: z.string() },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          requiredKey: "tankerkoenig",
          docsUrl: "https://creativecommons.tankerkoenig.de/",
          async execute(input) {
            return formatToolResult({
              source: "tankerkoenig.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              data: { city: input.city, cheapestE10: 1.719 },
            });
          },
        }),
        defineTool({
          name: "de_bundestag_bills",
          pack: "keyed",
          title: "Bundestag Bills",
          description: "Bundestag DIP legislative search.",
          inputSchema: { query: z.string() },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          requiredKey: "bundestagDip",
          docsUrl: "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api",
          async execute() {
            return formatToolResult({
              source: "dip.bundestag.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              data: { bills: [] },
            });
          },
        }),
        defineTool({
          name: "de_lobbyregister",
          pack: "keyed",
          title: "Lobbyregister",
          description: "Bundestag Lobbyregister search.",
          inputSchema: { query: z.string() },
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          requiredKey: "lobbyregister",
          docsUrl:
            "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/open-data-1049716",
          async execute() {
            return formatToolResult({
              source: "lobbyregister.bundestag.de",
              retrievedAt: "2026-12-12T10:00:00.000Z",
              data: { entries: [] },
            });
          },
        }),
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

describe("planToolPackRegistration", () => {
  it("computes toolsToRegister and summary purely without constructing an McpServer", () => {
    const packs = createFixturePacks();
    const defaultPlan = planToolPackRegistration(packs, resolveRequestConfig());
    expect(defaultPlan.toolsToRegister.map((t) => t.name)).toEqual([
      "de_lookup_postcode",
      "de_autobahn_status",
    ]);
    expect(defaultPlan.summary).toMatchObject({
      activePacks: ["geo", "mobility"],
      skippedPacks: ["keyed"],
      registeredTools: ["de_lookup_postcode", "de_autobahn_status"],
    });
    expect(defaultPlan.summary.availableWithKey.map((item) => item.tool)).toEqual([
      "de_fuel_prices",
      "de_bundestag_bills",
      "de_lobbyregister",
    ]);

    const unlockedPlan = planToolPackRegistration(
      packs,
      resolveRequestConfig({
        headers: new Headers({ "X-Tankerkoenig-Api-Key": "tk-secret" }),
      }),
    );
    expect(unlockedPlan.toolsToRegister.map((t) => t.name)).toEqual([
      "de_lookup_postcode",
      "de_autobahn_status",
      "de_fuel_prices",
    ]);
    expect(unlockedPlan.summary.activePacks).toEqual(["geo", "mobility", "keyed"]);
    expect(unlockedPlan.summary.availableWithKey.map((item) => item.tool)).toEqual([
      "de_bundestag_bills",
      "de_lobbyregister",
    ]);
  });
});

describe("registerToolPacks via real McpServer + InMemoryTransport", () => {
  it("registers only zero-key tools by default, enforces read-only annotations, and lists unconfigured keyed tools in availableWithKey", async () => {
    const config = resolveRequestConfig();
    const harness = await connectTestServer(config);

    try {
      const { tools } = await harness.client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["de_lookup_postcode", "de_autobahn_status"]);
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
            "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/open-data-1049716",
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

  it("respects pack filtering even when keyed API keys are present and omits disabled keyed tools from availableWithKey", async () => {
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
      expect(harness.summary.availableWithKey).toEqual([]);
      expect(JSON.stringify(harness.summary)).not.toContain("tk-present-but-pack-excluded");
    } finally {
      await harness.close();
    }
  });

  it("unlocks only the matching keyed tools across Tankerkoenig, DIP, and Lobbyregister while ignoring blank keys", async () => {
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

  it("executes tools end-to-end with typed HttpClient, attribution, truncation, cause logging, and secret-redacted isError responses", async () => {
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
    const mockHttp: HttpClient = {
      async fetchJson(_url, options) {
        return {
          data: options.schema.parse({}),
          cached: false,
          retrievedAt: "2026-12-12T10:00:00.000Z",
        };
      },
      async fetchText(_url: string, options?: { schema?: { parse(input: unknown): unknown } }) {
        return {
          data: (options?.schema ? options.schema.parse("") : "") as never,
          cached: false,
          retrievedAt: "2026-12-12T10:00:00.000Z",
        };
      },
    };
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const config = resolveRequestConfig({
      headers: new Headers({ "X-Tankerkoenig-Api-Key": secret }),
    });
    const harness = await connectTestServer(config, { logger: customLogger, http: mockHttp });

    try {
      const okCall = await harness.client.callTool({
        name: "de_lookup_postcode",
        arguments: { postalCode: "10115" },
      });
      expect(okCall.isError).toBeUndefined();
      const okPayload = parseTextPayload(
        okCall as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; cached: boolean; data: { postalCode: string; limit: number } };
      expect(okPayload.source).toBe("openplzapi.org");
      expect(okPayload.cached).toBe(false);
      expect(okPayload.data.postalCode).toBe("10115");
      expect(okPayload.data.limit).toBe(15);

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

      const causeCall = await harness.client.callTool({
        name: "de_autobahn_status",
        arguments: { mode: "fail-cause" },
      });
      expect(causeCall.isError).toBe(true);

      const joinedLogs = customLogs.join("\n");
      expect(joinedLogs).toContain("ECONNREFUSED");
      expect(joinedLogs).not.toContain(secret);
      expect(stdoutSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
      stdoutSpy.mockRestore();
    }
  });

  it("provides a single default HttpClient on ctx.http when options.http is omitted so caching persists across calls", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const observedClients = new Set<HttpClient>();
    const cachingPack: ToolPack = {
      id: "geo",
      description: "Default HttpClient check",
      tools: [
        defineTool({
          name: "de_default_http_check",
          pack: "geo",
          title: "Default HTTP check",
          description: "Verifies shared default ctx.http.",
          inputSchema: {},
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute(_input, ctx) {
            observedClients.add(ctx.http);
            const res = await ctx.http.fetchJson("https://example.test/data", {
              schema: z.object({ ok: z.boolean() }),
              ttlSeconds: 60,
            });
            return formatToolResult({
              source: "example.test",
              retrievedAt: res.retrievedAt,
              cached: res.cached,
              data: res.data,
            });
          },
        }),
      ],
    };

    const server = new McpServer({ name: "test-default-http", version: "0.1.0" });
    registerToolPacks(server, [cachingPack], resolveRequestConfig());
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const first = parseTextPayload(
        (await client.callTool({ name: "de_default_http_check", arguments: {} })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      const second = parseTextPayload(
        (await client.callTool({ name: "de_default_http_check", arguments: {} })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );

      expect(observedClients.size).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
    } finally {
      await Promise.all([client.close(), server.close()]);
      vi.unstubAllGlobals();
    }
  });

  it("centralizes input validation and source attribution in defineTool and registerToolPacks", async () => {
    const rangeShape = {
      start: z.number().int(),
      end: z.number().int(),
    };
    const rangeValidator = z.object(rangeShape).refine((v) => v.start <= v.end, {
      message: "start must be <= end",
      path: ["end"],
    });

    const tool = defineTool({
      name: "de_centralized_validation",
      pack: "geo",
      title: "Centralized Validation Tool",
      description: "Tests centralized defineTool validation and error source propagation.",
      source: "example.de",
      inputSchema: rangeShape,
      validateInput: rangeValidator,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      async execute(input) {
        if (input.start === 99) {
          throw new UpstreamHttpError(503, "Upstream unavailable");
        }
        return formatToolResult({ source: "example.de", data: input });
      },
    });

    const config = resolveRequestConfig();
    const server = new McpServer({ name: "test-centralized-validation", version: "0.1.0" });
    registerToolPacks(server, [{ id: "geo", description: "Geo", tools: [tool] }], config);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const invalidRange = await client.callTool({
        name: "de_centralized_validation",
        arguments: { start: 10, end: 5 },
      });
      expect(invalidRange.isError).toBe(true);
      const invalidPayload = parseTextPayload(
        invalidRange as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string; issues: Array<{ path: string }> } };
      expect(invalidPayload.source).toBe("example.de");
      expect(invalidPayload.error.code).toBe("INVALID_INPUT");
      expect(invalidPayload.error.issues[0]?.path).toBe("end");

      const upstreamFailure = await client.callTool({
        name: "de_centralized_validation",
        arguments: { start: 99, end: 100 },
      });
      expect(upstreamFailure.isError).toBe(true);
      const upstreamPayload = parseTextPayload(
        upstreamFailure as { content: Array<{ type: string; text?: string }> },
      ) as { source: string; error: { code: string; status: number } };
      expect(upstreamPayload.source).toBe("example.de");
      expect(upstreamPayload.error.code).toBe("UPSTREAM_SERVER_ERROR");
      expect(upstreamPayload.error.status).toBe(503);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it("enforces requiredKey in defineTool after input validation and passes trimmed apiKey on ctx", async () => {
    const observedKeys: string[] = [];
    const keyedWithDocs = defineTool({
      name: "de_keyed_with_docs",
      pack: "keyed",
      title: "Keyed With Docs",
      description: "Verifies centralized requiredKey enforcement with docsUrl.",
      source: "example.de",
      requiredKey: "lobbyregister",
      docsUrl: "https://example.de/docs",
      inputSchema: { query: z.string().trim().min(1) },
      async execute(input, ctx) {
        observedKeys.push(ctx.apiKey);
        return formatToolResult({
          source: "example.de",
          data: { query: input.query, keyLength: ctx.apiKey.length },
        });
      },
    });
    const keyedWithoutDocs = defineTool({
      name: "de_keyed_without_docs",
      pack: "keyed",
      title: "Keyed Without Docs",
      description: "Verifies centralized requiredKey enforcement without docsUrl.",
      requiredKey: "bundestagDip",
      inputSchema: {},
      async execute(_input, ctx) {
        return formatToolResult({ source: "example.de", data: { hasKey: ctx.apiKey.length > 0 } });
      },
    });

    const mockHttp: HttpClient = {
      async fetchJson() {
        throw new Error("Should not call fetchJson");
      },
      async fetchText() {
        throw new Error("Should not call fetchText");
      },
    };
    const noopLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const missingKeyCtx = { config: resolveRequestConfig(), logger: noopLogger, http: mockHttp };
    const invalidInputFirst = await keyedWithDocs.execute({ query: "   " }, missingKeyCtx);
    expect(invalidInputFirst.isError).toBe(true);
    expect(
      (
        parseTextPayload(
          invalidInputFirst as { content: Array<{ type: string; text?: string }> },
        ) as { error: { code: string } }
      ).error.code,
    ).toBe("INVALID_INPUT");

    const missingKeyResult = await keyedWithDocs.execute({ query: "Energie" }, missingKeyCtx);
    expect(missingKeyResult.isError).toBe(true);
    const missingPayload = parseTextPayload(
      missingKeyResult as { content: Array<{ type: string; text?: string }> },
    ) as { source: string; error: { code: string; status: number; message: string; hint: string } };
    expect(missingPayload.source).toBe("example.de");
    expect(missingPayload.error.code).toBe("UPSTREAM_AUTH_ERROR");
    expect(missingPayload.error.status).toBe(401);
    expect(missingPayload.error.message).toContain("X-Lobbyregister-Api-Key");
    expect(missingPayload.error.message).toContain("LOBBYREGISTER_API_KEY");
    expect(missingPayload.error.hint).toContain("https://example.de/docs");

    const noDocsResult = await keyedWithoutDocs.execute({}, missingKeyCtx);
    expect(noDocsResult.isError).toBe(true);
    const noDocsPayload = parseTextPayload(
      noDocsResult as { content: Array<{ type: string; text?: string }> },
    ) as { error: { code: string; status: number; hint: string } };
    expect(noDocsPayload.error.code).toBe("UPSTREAM_AUTH_ERROR");
    expect(noDocsPayload.error.status).toBe(401);
    expect(noDocsPayload.error.hint).toContain("X-Bundestag-Dip-Api-Key");
    expect(noDocsPayload.error.hint).toContain("BUNDESTAG_DIP_API_KEY");

    const trimmedKeyCtx = {
      config: resolveRequestConfig({
        headers: new Headers({ "X-Lobbyregister-Api-Key": "  padded-secret  " }),
      }),
      logger: noopLogger,
      http: mockHttp,
    };
    const okResult = await keyedWithDocs.execute({ query: "Energie" }, trimmedKeyCtx);
    expect(okResult.isError).toBeUndefined();
    expect(observedKeys).toEqual(["padded-secret"]);
  });
});
