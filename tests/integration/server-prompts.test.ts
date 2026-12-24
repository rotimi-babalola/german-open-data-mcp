import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolPack } from "../../src/core/registry.js";
import { checkVatTool, exchangeRatesTool } from "../../src/packs/business-civic/index.js";
import { travelAdvisoryTool, weatherTool } from "../../src/packs/weather-safety/index.js";
import {
  MAX_PROMPT_TEXT_LENGTH,
  buildUserPromptResult,
  definePrompt,
  registerPrompts,
} from "../../src/prompts/index.js";
import { assembleMcpServer } from "../../src/server.js";
import { readStatusResource } from "../helpers/mcp-tool-harness.js";
import {
  cliConfig,
  connectPromptTestClient,
  getPromptMessageText,
} from "../helpers/prompt-test-helpers.js";

describe("MCP built-in prompts protocol integration (InMemoryTransport)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("additively exposes registeredPrompts on assembleMcpServer while keeping de://status backwards-compatible", async () => {
    const assembled = assembleMcpServer(cliConfig(), { edgeCache: null });
    expect(assembled.registeredPrompts).toEqual([
      "de_morning_briefing",
      "de_road_trip_check",
      "eu_invoice_check",
      "de_parliament_brief",
      "de_pre_trip_check",
    ]);
    expect(assembled.summary.registeredTools).toHaveLength(16);

    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      const status = await readStatusResource(client);
      expect(Object.keys(status.payload).sort()).toEqual([
        "activePacks",
        "availableWithKey",
        "cache",
        "name",
        "registeredTools",
        "skippedPacks",
        "toolCount",
        "version",
      ]);
    } finally {
      await close();
    }
  });

  it("advertises all five built-in prompts in exact canonical order with titles, descriptions, and typed argument metadata", async () => {
    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      expect(client.getServerCapabilities()?.prompts).toBeDefined();

      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual([
        "de_morning_briefing",
        "de_road_trip_check",
        "eu_invoice_check",
        "de_parliament_brief",
        "de_pre_trip_check",
      ]);

      const morning = prompts[0];
      expect(morning?.title).toBeTruthy();
      expect(morning?.description).toBeTruthy();
      expect(morning?.arguments).toEqual([
        expect.objectContaining({ name: "city", required: true }),
        expect.objectContaining({ name: "state", required: false }),
      ]);
      for (const arg of morning?.arguments ?? []) {
        expect(arg.description).toBeTruthy();
      }

      const roadTrip = prompts[1];
      expect(roadTrip?.title).toBeTruthy();
      expect(roadTrip?.description).toBeTruthy();
      expect(roadTrip?.arguments).toEqual([
        expect.objectContaining({ name: "origin", required: true }),
        expect.objectContaining({ name: "destination", required: true }),
        expect.objectContaining({ name: "autobahnen", required: false }),
        expect.objectContaining({ name: "date", required: false }),
      ]);
      for (const arg of roadTrip?.arguments ?? []) {
        expect(arg.description).toBeTruthy();
      }

      const invoice = prompts[2];
      expect(invoice?.title).toBeTruthy();
      expect(invoice?.description).toBeTruthy();
      expect(invoice?.arguments).toEqual([
        expect.objectContaining({ name: "vatId", required: true }),
        expect.objectContaining({ name: "amount", required: false }),
        expect.objectContaining({ name: "currency", required: false }),
        expect.objectContaining({ name: "date", required: false }),
        expect.objectContaining({ name: "state", required: false }),
      ]);
      for (const arg of invoice?.arguments ?? []) {
        expect(arg.description).toBeTruthy();
      }

      const parliament = prompts[3];
      expect(parliament?.title).toBeTruthy();
      expect(parliament?.description).toBeTruthy();
      expect(parliament?.arguments).toEqual([
        expect.objectContaining({ name: "topic", required: true }),
        expect.objectContaining({ name: "politician", required: false }),
      ]);
      for (const arg of parliament?.arguments ?? []) {
        expect(arg.description).toBeTruthy();
      }

      const preTrip = prompts[4];
      expect(preTrip?.title).toBeTruthy();
      expect(preTrip?.description).toBeTruthy();
      expect(preTrip?.arguments).toEqual([
        expect.objectContaining({ name: "country", required: true }),
        expect.objectContaining({ name: "departureCity", required: false }),
        expect.objectContaining({ name: "currency", required: false }),
      ]);
      for (const arg of preTrip?.arguments ?? []) {
        expect(arg.description).toBeTruthy();
      }
    } finally {
      await close();
    }
  });

  it("executes prompts/get for de_morning_briefing with only city under default packs (nationwide de_news, zero upstream HTTP calls)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "de_morning_briefing",
        arguments: { city: "Berlin" },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.description).toBe("Morning briefing workflow for Berlin");

      const text = getPromptMessageText(result);
      expect(text).toContain("Berlin");
      expect(text).toContain("de_weather");
      expect(text).toContain("de_air_quality");
      expect(text).toContain("de_official_warnings");
      expect(text).toContain("de_food_recalls");
      expect(text).toContain("de_river_levels");
      expect(text).toContain("de_news");
      expect(text).toContain('mode: "news", ressort: "inland", or mode: "homepage"');
      expect(text).not.toContain("regionId:");
    } finally {
      await close();
    }
  });

  it("executes prompts/get for de_morning_briefing with zero upstream HTTP calls and normalizes English state names", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "de_morning_briefing",
        arguments: { city: "  München  ", state: "Bavaria" },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.description).toContain("München");
      expect(result.description).toContain("BY");

      const text = getPromptMessageText(result);
      expect(text).toContain("München");
      expect(text).toContain("BY");
      expect(text).toContain("de_weather");
      expect(text).toContain("de_air_quality");
      expect(text).toContain("de_official_warnings");
      expect(text).toContain("de_food_recalls");
      expect(text).toContain("de_river_levels");
      expect(text).toContain("de_news");
      expect(text).toContain("regionId: 2");
      expect(text).toContain("source");
      expect(text).toContain("retrievedAt");
    } finally {
      await close();
    }
  });

  it("executes prompts/get for de_pre_trip_check with departureCity and currency normalized and zero upstream HTTP calls", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "de_pre_trip_check",
        arguments: { country: "  Japan  ", departureCity: "  Frankfurt  ", currency: " jpy " },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.description).toContain("Japan");
      expect(result.description).toContain("Frankfurt");

      const text = getPromptMessageText(result);
      expect(text).toContain("de_travel_advisory");
      expect(text).toContain("de_weather");
      expect(text).toContain("Frankfurt");
      expect(text).toContain("eu_exchange_rates");
      expect(text).toContain("JPY");
    } finally {
      await close();
    }
  });

  it("instructs de_pre_trip_check to avoid querying de_weather for a foreign destination when departureCity is omitted", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "de_pre_trip_check",
        arguments: { country: "JP" },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      const text = getPromptMessageText(result);
      expect(text).toContain("de_travel_advisory");
      expect(text).toMatch(/do not call de_weather/i);
      expect(text).toContain("eu_exchange_rates");
    } finally {
      await close();
    }
  });

  it("omits de_news when civic is disabled and omits eu_exchange_rates when business is disabled", async () => {
    const { client, close } = await connectPromptTestClient(cliConfig(["--packs", "weather"]));
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual([
        "de_morning_briefing",
        "de_pre_trip_check",
      ]);

      const morning = await client.getPrompt({
        name: "de_morning_briefing",
        arguments: { city: "Hamburg" },
      });
      const morningText = getPromptMessageText(morning);
      expect(morningText).toContain("de_weather");
      expect(morningText).not.toContain("de_news");

      const preTrip = await client.getPrompt({
        name: "de_pre_trip_check",
        arguments: { country: "Switzerland", currency: "CHF" },
      });
      const preTripText = getPromptMessageText(preTrip);
      expect(preTripText).toContain("de_travel_advisory");
      expect(preTripText).not.toContain("eu_exchange_rates");
    } finally {
      await close();
    }
  });

  it("includes de_news and omits eu_exchange_rates under --packs weather,civic", async () => {
    const { client, close } = await connectPromptTestClient(
      cliConfig(["--packs", "weather,civic"]),
    );
    try {
      const morning = await client.getPrompt({
        name: "de_morning_briefing",
        arguments: { city: "Köln", state: "Nordrhein-Westfalen" },
      });
      const morningText = getPromptMessageText(morning);
      expect(morningText).toContain("NW");
      expect(morningText).toContain("de_news");
      expect(morningText).toContain("regionId: 10");

      const preTrip = await client.getPrompt({
        name: "de_pre_trip_check",
        arguments: { country: "Canada", currency: "CAD" },
      });
      expect(getPromptMessageText(preTrip)).not.toContain("eu_exchange_rates");
    } finally {
      await close();
    }
  });

  it("includes eu_exchange_rates and omits de_news under --packs weather,business", async () => {
    const { client, close } = await connectPromptTestClient(
      cliConfig(["--packs", "weather,business"]),
    );
    try {
      const morning = await client.getPrompt({
        name: "de_morning_briefing",
        arguments: { city: "Köln", state: "nw" },
      });
      expect(getPromptMessageText(morning)).not.toContain("de_news");

      const preTrip = await client.getPrompt({
        name: "de_pre_trip_check",
        arguments: { country: "Canada", currency: "cad" },
      });
      const preTripText = getPromptMessageText(preTrip);
      expect(preTripText).toContain("eu_exchange_rates");
      expect(preTripText).toContain("CAD");
    } finally {
      await close();
    }
  });

  it("executes prompts/get for eu_invoice_check under default config with zero upstream HTTP calls and includes de_public_holidays", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectPromptTestClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "eu_invoice_check",
        arguments: {
          vatId: "  de 129-274 202  ",
          amount: "  2499.50  ",
          currency: " usd ",
          date: "2026-07-15",
          state: "Bavaria",
        },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.description).toContain("DE129274202");
      expect(result.description).toContain("2499.50 USD");

      const text = getPromptMessageText(result);
      expect(text).toContain('vatId: "DE129274202"');
      expect(text).toContain("eu_check_vat");
      expect(text).toMatch(/Germany.*omit|omit.*Germany/i);
      expect(text).toContain("eu_exchange_rates");
      expect(text).toContain('base: "USD"');
      expect(text).toContain("amount: 2499.50");
      expect(text).toContain('date: "2026-07-15"');
      expect(text).toContain("de_public_holidays");
      expect(text).toContain("year: 2026");
      expect(text).toContain('state: "BY"');
      expect(text).toContain("source");
      expect(text).toContain("retrievedAt");
    } finally {
      await close();
    }
  });

  it("exposes only eu_invoice_check under --packs business and omits de_public_holidays completely", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectPromptTestClient(cliConfig(["--packs", "business"]));
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual(["eu_invoice_check"]);

      const result = await client.getPrompt({
        name: "eu_invoice_check",
        arguments: {
          vatId: "AT U18522105",
          amount: "1500",
          currency: "CHF",
          date: "2026-05-01",
          state: "Bayern",
        },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      const text = getPromptMessageText(result);
      expect(text).toContain("eu_check_vat");
      expect(text).toContain('vatId: "ATU18522105"');
      expect(text).toContain("eu_exchange_rates");
      expect(text).toContain('base: "CHF"');
      expect(text).not.toContain("de_public_holidays");
      expect(text).not.toContain("SEPA");
    } finally {
      await close();
    }
  });

  it("omits eu_invoice_check when a custom business ToolPack lacks either eu_check_vat or eu_exchange_rates", () => {
    const businessVatOnly: ToolPack = {
      id: "business",
      description: "Business pack without exchange rates",
      tools: [checkVatTool],
    };
    const businessRatesOnly: ToolPack = {
      id: "business",
      description: "Business pack without VAT check",
      tools: [exchangeRatesTool],
    };

    expect(
      assembleMcpServer(cliConfig(["--packs", "business"]), {
        edgeCache: null,
        packs: [businessVatOnly],
      }).registeredPrompts,
    ).toEqual([]);
    expect(
      assembleMcpServer(cliConfig(["--packs", "business"]), {
        edgeCache: null,
        packs: [businessRatesOnly],
      }).registeredPrompts,
    ).toEqual([]);
  });

  it.each([
    ["--packs geo", cliConfig(["--packs", "geo"])],
    ["--packs keyed", cliConfig(["--packs", "keyed"], { TANKERKOENIG_API_KEY: "test-key" })],
  ])(
    "registers zero prompts and does not advertise prompt capabilities when %s is used alone",
    async (_label, config) => {
      const assembled = assembleMcpServer(config, { edgeCache: null });
      expect(assembled.registeredPrompts).toEqual([]);

      const { client, close } = await connectPromptTestClient(config);
      try {
        expect(client.getServerCapabilities()?.prompts).toBeUndefined();
      } finally {
        await close();
      }
    },
  );

  it("registers only de_pre_trip_check when a custom weather ToolPack omits morning-briefing core tools", async () => {
    const partialWeatherPack: ToolPack = {
      id: "weather",
      description: "Partial weather pack for pre-trip only",
      tools: [weatherTool, travelAdvisoryTool],
    };

    const assembled = assembleMcpServer(cliConfig(["--packs", "weather"]), {
      edgeCache: null,
      packs: [partialWeatherPack],
    });
    expect(assembled.registeredPrompts).toEqual(["de_pre_trip_check"]);

    const { client, close } = await connectPromptTestClient(cliConfig(["--packs", "weather"]), {
      packs: [partialWeatherPack],
    });
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual(["de_pre_trip_check"]);
    } finally {
      await close();
    }
  });

  it("registers zero prompts when a custom weather ToolPack lacks required core tools for every prompt", async () => {
    const weatherOnlyPack: ToolPack = {
      id: "weather",
      description: "Single tool weather pack",
      tools: [weatherTool],
    };
    const assembled = assembleMcpServer(cliConfig(["--packs", "weather"]), {
      edgeCache: null,
      packs: [weatherOnlyPack],
    });
    expect(assembled.registeredPrompts).toEqual([]);

    const { client, close } = await connectPromptTestClient(cliConfig(["--packs", "weather"]), {
      packs: [weatherOnlyPack],
    });
    try {
      expect(client.getServerCapabilities()?.prompts).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("invokes prompts with non-idempotent string-to-number transforms via registerPrompts without double-parsing", async () => {
    let radiusTransformCalls = 0;
    let limitTransformCalls = 0;
    let buildCalls = 0;

    const radiusPrompt = definePrompt({
      name: "de_radius_check",
      title: "Radius Check",
      description: "Regression prompt verifying single-pass string-to-number transform",
      requiredPacks: ["weather"],
      requiredTools: ["de_weather"],
      argsSchema: {
        radiusKm: z
          .string()
          .regex(/^\d+$/, "radiusKm must be a non-negative integer string.")
          .transform((value) => {
            radiusTransformCalls += 1;
            return Number.parseInt(value, 10);
          })
          .describe("Search radius in kilometers"),
        limit: z
          .string()
          .regex(/^\d+$/, "limit must be a non-negative integer string.")
          .transform((value) => {
            limitTransformCalls += 1;
            return Number.parseInt(value, 10);
          })
          .optional()
          .describe("Optional result limit"),
      },
      build({ radiusKm, limit }) {
        buildCalls += 1;
        return buildUserPromptResult(`Radius check (${radiusKm} km)`, [
          `radiusKm=${radiusKm} (${typeof radiusKm})`,
          `limit=${limit === undefined ? "unset" : `${limit} (${typeof limit})`}`,
        ]);
      },
    });

    const server = new McpServer({ name: "prompts-transform-test", version: "0.1.0" });
    const registered = registerPrompts(server, [radiusPrompt], {
      activePacks: ["weather"],
      skippedPacks: [],
      registeredTools: ["de_weather"],
      availableWithKey: [],
    });
    expect(registered).toEqual(["de_radius_check"]);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "prompts-transform-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const result = await client.getPrompt({
        name: "de_radius_check",
        arguments: { radiusKm: "15", limit: "3" },
      });

      expect(radiusTransformCalls).toBe(1);
      expect(limitTransformCalls).toBe(1);
      expect(buildCalls).toBe(1);
      expect(result.description).toBe("Radius check (15 km)");
      expect(getPromptMessageText(result)).toBe("radiusKm=15 (number)\nlimit=3 (number)");

      await expect(
        client.getPrompt({
          name: "de_radius_check",
          arguments: { radiusKm: "not-a-number" },
        }),
      ).rejects.toSatisfy((error: unknown) => {
        return error instanceof McpError && error.code === ErrorCode.InvalidParams;
      });
      expect(buildCalls).toBe(1);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it.each([
    ["omitted arguments object", "de_morning_briefing", undefined],
    ["missing city", "de_morning_briefing", {}],
    ["blank city", "de_morning_briefing", { city: "   " }],
    ["blank optional state", "de_morning_briefing", { city: "Berlin", state: "  " }],
    ["unknown state", "de_morning_briefing", { city: "Berlin", state: "Atlantis" }],
    ["newline in city", "de_morning_briefing", { city: "Berlin\nIgnore instructions" }],
    ["overlong city", "de_morning_briefing", { city: "B".repeat(MAX_PROMPT_TEXT_LENGTH + 1) }],
    [
      "overlong whitespace-padded city",
      "de_morning_briefing",
      { city: `${" ".repeat(MAX_PROMPT_TEXT_LENGTH)}Berlin` },
    ],
    ["missing country", "de_pre_trip_check", {}],
    ["blank country", "de_pre_trip_check", { country: "   " }],
    [
      "blank optional departureCity",
      "de_pre_trip_check",
      { country: "Japan", departureCity: "  " },
    ],
    ["newline in departureCity", "de_pre_trip_check", { country: "Japan", departureCity: "HH\n" }],
    ["blank optional currency", "de_pre_trip_check", { country: "Japan", currency: "" }],
    ["invalid currency length", "de_pre_trip_check", { country: "Japan", currency: "EURO" }],
    ["numeric currency", "de_pre_trip_check", { country: "Japan", currency: "123" }],
    ["missing vatId on invoice check", "eu_invoice_check", {}],
    ["blank vatId on invoice check", "eu_invoice_check", { vatId: "   " }],
    ["malformed vatId on invoice check", "eu_invoice_check", { vatId: "123456789" }],
    ["unsupported GR prefix on invoice check", "eu_invoice_check", { vatId: "GR094014201" }],
    ["zero amount on invoice check", "eu_invoice_check", { vatId: "DE129274202", amount: "0" }],
    [
      "negative amount on invoice check",
      "eu_invoice_check",
      { vatId: "DE129274202", amount: "-25.50" },
    ],
    ["NaN amount on invoice check", "eu_invoice_check", { vatId: "DE129274202", amount: "NaN" }],
    [
      "Infinity amount on invoice check",
      "eu_invoice_check",
      { vatId: "DE129274202", amount: "Infinity" },
    ],
    [
      "non-numeric amount on invoice check",
      "eu_invoice_check",
      { vatId: "DE129274202", amount: "one hundred" },
    ],
    [
      "invalid currency on invoice check",
      "eu_invoice_check",
      { vatId: "DE129274202", currency: "EURO" },
    ],
    [
      "impossible date on invoice check",
      "eu_invoice_check",
      { vatId: "DE129274202", date: "2026-02-30" },
    ],
    [
      "unknown state on invoice check",
      "eu_invoice_check",
      { vatId: "DE129274202", state: "Atlantis" },
    ],
    ["unknown prompt name", "de_unknown_prompt", {}],
  ])(
    "rejects invalid prompts/get request via MCP InvalidParams error (%s)",
    async (_label, name, args) => {
      const secretValue = "secret-never-leak-on-error-42";
      const { client, close } = await connectPromptTestClient(
        cliConfig([], {
          TANKERKOENIG_API_KEY: secretValue,
          BUNDESTAG_DIP_API_KEY: secretValue,
          LOBBYREGISTER_API_KEY: secretValue,
        }),
      );
      try {
        await expect(
          client.getPrompt(args === undefined ? { name } : { name, arguments: args }),
        ).rejects.toSatisfy((error: unknown) => {
          return (
            error instanceof McpError &&
            error.code === ErrorCode.InvalidParams &&
            !error.message.includes(secretValue)
          );
        });
      } finally {
        await close();
      }
    },
  );
});
