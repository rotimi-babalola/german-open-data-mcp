import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseCliConfig, resolveRequestConfig, type ServerConfig } from "../../src/core/config.js";
import type { ToolPack } from "../../src/core/registry.js";
import { newsTool, politiciansVotesTool } from "../../src/packs/business-civic/index.js";
import { electricityGridTool } from "../../src/packs/mobility-energy/index.js";
import { travelAdvisoryTool, weatherTool } from "../../src/packs/weather-safety/index.js";
import {
  MAX_PROMPT_TEXT_LENGTH,
  buildUserPromptResult,
  definePrompt,
  registerPrompts,
} from "../../src/prompts/index.js";
import {
  assembleMcpServer,
  createMcpServer,
  type CreateMcpServerOptions,
} from "../../src/server.js";
import { readStatusResource } from "../helpers/mcp-tool-harness.js";

function cliConfig(
  argv: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = {},
): ServerConfig {
  const parsed = parseCliConfig(argv, env);
  if (parsed.action !== "run") {
    throw new Error(`Expected run config, got ${parsed.action}`);
  }
  return parsed.config;
}

async function connectClient(config: ServerConfig, options?: CreateMcpServerOptions) {
  const server = createMcpServer(config, { edgeCache: null, ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "server-prompts-integration-test", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    server,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

function getPromptMessageText(result: Awaited<ReturnType<Client["getPrompt"]>>): string {
  expect(result.messages.length).toBeGreaterThanOrEqual(1);
  for (const message of result.messages) {
    expect(message.role).toBe("user");
    expect(message.content.type).toBe("text");
  }
  return result.messages
    .map((message) => (message.content.type === "text" ? message.content.text : ""))
    .join("\n");
}

function splitPromptSections(text: string): { executableBody: string; unlockNote: string } {
  const marker = "Optional keyed tools (currently unavailable — do NOT call):";
  const index = text.indexOf(marker);
  if (index === -1) {
    return { executableBody: text, unlockNote: "" };
  }
  return {
    executableBody: text.slice(0, index),
    unlockNote: text.slice(index),
  };
}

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
      "de_parliament_brief",
      "de_pre_trip_check",
    ]);
    expect(assembled.summary.registeredTools).toHaveLength(16);

    const { client, close } = await connectClient(cliConfig());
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

  it("advertises built-in prompts in canonical relative order with titles, descriptions, and typed argument metadata", async () => {
    const { client, close } = await connectClient(cliConfig());
    try {
      expect(client.getServerCapabilities()?.prompts).toBeDefined();

      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual([
        "de_morning_briefing",
        "de_road_trip_check",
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

      const parliament = prompts[2];
      expect(parliament?.title).toBeTruthy();
      expect(parliament?.description).toBeTruthy();
      expect(parliament?.arguments).toEqual([
        expect.objectContaining({ name: "topic", required: true }),
        expect.objectContaining({ name: "politician", required: false }),
      ]);
      for (const arg of parliament?.arguments ?? []) {
        expect(arg.description).toBeTruthy();
      }

      const preTrip = prompts[3];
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

    const { client, close } = await connectClient(cliConfig());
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

    const { client, close } = await connectClient(cliConfig());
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

    const { client, close } = await connectClient(cliConfig());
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

    const { client, close } = await connectClient(cliConfig());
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
    const { client, close } = await connectClient(cliConfig(["--packs", "weather"]));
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
    const { client, close } = await connectClient(cliConfig(["--packs", "weather,civic"]));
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
    const { client, close } = await connectClient(cliConfig(["--packs", "weather,business"]));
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

  it.each([
    ["--packs geo", cliConfig(["--packs", "geo"])],
    ["--packs keyed", cliConfig(["--packs", "keyed"], { TANKERKOENIG_API_KEY: "test-key" })],
  ])(
    "registers zero prompts and does not advertise prompt capabilities when %s is used alone",
    async (_label, config) => {
      const assembled = assembleMcpServer(config, { edgeCache: null });
      expect(assembled.registeredPrompts).toEqual([]);

      const { client, close } = await connectClient(config);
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

    const { client, close } = await connectClient(cliConfig(["--packs", "weather"]), {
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

    const { client, close } = await connectClient(cliConfig(["--packs", "weather"]), {
      packs: [weatherOnlyPack],
    });
    try {
      expect(client.getServerCapabilities()?.prompts).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("omits de_road_trip_check when custom mobility pack lacks de_autobahn_status and omits de_parliament_brief when custom civic pack lacks either core tool", async () => {
    const mobilityWithoutAutobahn: ToolPack = {
      id: "mobility",
      description: "Mobility pack without Autobahn tool",
      tools: [electricityGridTool],
    };
    const civicNewsOnly: ToolPack = {
      id: "civic",
      description: "Civic pack without politicians_votes",
      tools: [newsTool],
    };
    const civicVotesOnly: ToolPack = {
      id: "civic",
      description: "Civic pack without news",
      tools: [politiciansVotesTool],
    };

    expect(
      assembleMcpServer(cliConfig(["--packs", "mobility"]), {
        edgeCache: null,
        packs: [mobilityWithoutAutobahn],
      }).registeredPrompts,
    ).toEqual([]);
    expect(
      assembleMcpServer(cliConfig(["--packs", "civic"]), {
        edgeCache: null,
        packs: [civicNewsOnly],
      }).registeredPrompts,
    ).toEqual([]);
    expect(
      assembleMcpServer(cliConfig(["--packs", "civic"]), {
        edgeCache: null,
        packs: [civicVotesOnly],
      }).registeredPrompts,
    ).toEqual([]);
  });

  it("filters de_road_trip_check strictly to registered tools under --packs geo,mobility and omits weather and keyed unlock notes", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectClient(cliConfig(["--packs", "geo,mobility"]));
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual(["de_road_trip_check"]);

      const result = await client.getPrompt({
        name: "de_road_trip_check",
        arguments: {
          origin: "München",
          destination: "Berlin",
          autobahnen: "a 9, A7, a9",
          date: "2024-02-29",
        },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.description).toContain("A9, A7");
      expect(result.description).toContain("2024-02-29");

      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_autobahn_status");
      expect(executableBody).toContain("de_school_holidays");
      expect(executableBody).toContain("A9");
      expect(executableBody).toContain("A7");
      expect(executableBody).toContain("2024-02-29");
      expect(executableBody).not.toContain("de_weather");
      expect(executableBody).not.toContain("de_official_warnings");
      expect(executableBody).not.toContain("de_fuel_prices");
      expect(executableBody).not.toContain("X-Tankerkoenig-Api-Key");
      expect(executableBody).not.toContain("TANKERKOENIG_API_KEY");
      expect(unlockNote).toBe("");
    } finally {
      await close();
    }
  });

  it("renders non-executable de_fuel_prices unlock note under default zero-key config with zero upstream HTTP calls", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "de_road_trip_check",
        arguments: { origin: "Köln", destination: "Stuttgart", autobahnen: "a 3, A8, a3" },
      });

      expect(fetchMock).not.toHaveBeenCalled();
      const { executableBody, unlockNote } = splitPromptSections(getPromptMessageText(result));
      expect(executableBody).toContain("de_autobahn_status");
      expect(executableBody).toContain("de_weather");
      expect(executableBody).toContain("de_official_warnings");
      expect(executableBody).toContain("de_school_holidays");
      expect(executableBody).not.toContain("de_fuel_prices");
      expect(unlockNote).toContain("de_fuel_prices");
      expect(unlockNote).toMatch(/do not call de_fuel_prices/i);
      expect(unlockNote).toContain("X-Tankerkoenig-Api-Key");
      expect(unlockNote).toContain("TANKERKOENIG_API_KEY");
    } finally {
      await close();
    }
  });

  it("unlocks executable de_fuel_prices step on de_road_trip_check via TANKERKOENIG_API_KEY env var without leaking secret", async () => {
    const envSecret = "secret-tanker-env-987654";
    const { client, close } = await connectClient(
      cliConfig([], { TANKERKOENIG_API_KEY: envSecret }),
    );
    try {
      const result = await client.getPrompt({
        name: "de_road_trip_check",
        arguments: { origin: "Köln", destination: "Stuttgart" },
      });
      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_fuel_prices");
      expect(unlockNote).toBe("");
      expect(text).not.toContain(envSecret);
      expect(text).not.toContain("X-Tankerkoenig-Api-Key");
      expect(text).not.toContain("TANKERKOENIG_API_KEY");
    } finally {
      await close();
    }
  });

  it("unlocks executable de_fuel_prices step on de_road_trip_check via resolveRequestConfig X-Tankerkoenig-Api-Key header without leaking secret", async () => {
    const headerSecret = "secret-tanker-header-123456";
    const { client, close } = await connectClient(
      resolveRequestConfig({ headers: { "X-Tankerkoenig-Api-Key": headerSecret } }),
    );
    try {
      const result = await client.getPrompt({
        name: "de_road_trip_check",
        arguments: { origin: "Hamburg", destination: "Bremen" },
      });
      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_fuel_prices");
      expect(unlockNote).toBe("");
      expect(text).not.toContain(headerSecret);
    } finally {
      await close();
    }
  });

  it("renders de_parliament_brief with both keyed tools in the non-executable unlock note under default zero-key config", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { client, close } = await connectClient(cliConfig());
    try {
      const result = await client.getPrompt({
        name: "de_parliament_brief",
        arguments: { topic: "Klimaschutz" },
      });
      expect(fetchMock).not.toHaveBeenCalled();
      const { executableBody, unlockNote } = splitPromptSections(getPromptMessageText(result));
      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).not.toContain("de_bundestag_bills");
      expect(executableBody).not.toContain("de_lobbyregister");
      expect(unlockNote).toContain("de_bundestag_bills");
      expect(unlockNote).toContain("X-Bundestag-Dip-Api-Key");
      expect(unlockNote).toContain("BUNDESTAG_DIP_API_KEY");
      expect(unlockNote).toContain("de_lobbyregister");
      expect(unlockNote).toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).toContain("LOBBYREGISTER_API_KEY");
    } finally {
      await close();
    }
  });

  it("renders de_parliament_brief with only de_bundestag_bills unlocked via BUNDESTAG_DIP_API_KEY without leaking secret", async () => {
    const dipSecret = "secret-dip-key-alpha-777";
    const { client, close } = await connectClient(
      cliConfig([], { BUNDESTAG_DIP_API_KEY: dipSecret }),
    );
    try {
      const result = await client.getPrompt({
        name: "de_parliament_brief",
        arguments: { topic: "Schuldenbremse", politician: "Olaf Scholz" },
      });
      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_bundestag_bills");
      expect(executableBody).toContain("Olaf Scholz");
      expect(executableBody).not.toContain("de_lobbyregister");
      expect(unlockNote).toContain("de_lobbyregister");
      expect(unlockNote).toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).toContain("LOBBYREGISTER_API_KEY");
      expect(unlockNote).not.toContain("de_bundestag_bills");
      expect(unlockNote).not.toContain("X-Bundestag-Dip-Api-Key");
      expect(text).not.toContain(dipSecret);
    } finally {
      await close();
    }
  });

  it("renders de_parliament_brief with only de_lobbyregister unlocked via resolveRequestConfig header without leaking secret", async () => {
    const lobbySecret = "secret-lobby-key-beta-888";
    const { client, close } = await connectClient(
      resolveRequestConfig({ headers: { "X-Lobbyregister-Api-Key": lobbySecret } }),
    );
    try {
      const result = await client.getPrompt({
        name: "de_parliament_brief",
        arguments: { topic: "Energiewende" },
      });
      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_lobbyregister");
      expect(executableBody).not.toContain("de_bundestag_bills");
      expect(unlockNote).toContain("de_bundestag_bills");
      expect(unlockNote).toContain("X-Bundestag-Dip-Api-Key");
      expect(unlockNote).toContain("BUNDESTAG_DIP_API_KEY");
      expect(unlockNote).not.toContain("de_lobbyregister");
      expect(unlockNote).not.toContain("X-Lobbyregister-Api-Key");
      expect(text).not.toContain(lobbySecret);
    } finally {
      await close();
    }
  });

  it("renders de_parliament_brief with both keyed tools unlocked via resolveRequestConfig headers and omits unlock notes", async () => {
    const dipSecret = "secret-dip-key-both-777";
    const lobbySecret = "secret-lobby-key-both-888";
    const { client, close } = await connectClient(
      resolveRequestConfig({
        headers: {
          "X-Bundestag-Dip-Api-Key": dipSecret,
          "X-Lobbyregister-Api-Key": lobbySecret,
        },
      }),
    );
    try {
      const result = await client.getPrompt({
        name: "de_parliament_brief",
        arguments: { topic: "KI-Regulierung" },
      });
      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).toContain("de_bundestag_bills");
      expect(executableBody).toContain("de_lobbyregister");
      expect(unlockNote).toBe("");
      expect(text).not.toContain(dipSecret);
      expect(text).not.toContain(lobbySecret);
      expect(text).not.toContain("X-Bundestag-Dip-Api-Key");
      expect(text).not.toContain("X-Lobbyregister-Api-Key");
    } finally {
      await close();
    }
  });

  it("omits de_parliament_brief unlock notes completely when keyed pack is disabled (--packs civic)", async () => {
    const { client, close } = await connectClient(cliConfig(["--packs", "civic"]));
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name)).toEqual(["de_parliament_brief"]);

      const result = await client.getPrompt({
        name: "de_parliament_brief",
        arguments: { topic: "Rente" },
      });
      const text = getPromptMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);
      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).not.toContain("de_bundestag_bills");
      expect(executableBody).not.toContain("de_lobbyregister");
      expect(unlockNote).toBe("");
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
    ["missing origin on road trip", "de_road_trip_check", { destination: "Berlin" }],
    ["missing destination on road trip", "de_road_trip_check", { origin: "München" }],
    ["blank origin on road trip", "de_road_trip_check", { origin: "   ", destination: "Berlin" }],
    [
      "newline in destination on road trip",
      "de_road_trip_check",
      { origin: "München", destination: "Berlin\nDrop" },
    ],
    [
      "empty autobahnen on road trip",
      "de_road_trip_check",
      { origin: "München", destination: "Berlin", autobahnen: " , " },
    ],
    [
      "malformed autobahnen token on road trip",
      "de_road_trip_check",
      { origin: "München", destination: "Berlin", autobahnen: "A9, B10" },
    ],
    [
      "impossible date 2026-02-30 on road trip",
      "de_road_trip_check",
      { origin: "München", destination: "Berlin", date: "2026-02-30" },
    ],
    [
      "non-leap date 2026-02-29 on road trip",
      "de_road_trip_check",
      { origin: "München", destination: "Berlin", date: "2026-02-29" },
    ],
    ["missing topic on parliament brief", "de_parliament_brief", {}],
    ["blank topic on parliament brief", "de_parliament_brief", { topic: "   " }],
    [
      "blank optional politician on parliament brief",
      "de_parliament_brief",
      { topic: "Klimaschutz", politician: "   " },
    ],
    [
      "newline in politician on parliament brief",
      "de_parliament_brief",
      { topic: "Klimaschutz", politician: "Name\nInject" },
    ],
    ["unknown prompt name", "de_unknown_prompt", {}],
  ])(
    "rejects invalid prompts/get request via MCP InvalidParams error (%s)",
    async (_label, name, args) => {
      const secretValue = "secret-never-leak-on-error-42";
      const { client, close } = await connectClient(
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
