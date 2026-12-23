import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveRequestConfig } from "../../src/core/config.js";
import type { ToolPack } from "../../src/core/registry.js";
import { newsTool, politiciansVotesTool } from "../../src/packs/business-civic/index.js";
import { electricityGridTool } from "../../src/packs/mobility-energy/index.js";
import { assembleMcpServer } from "../../src/server.js";
import {
  cliConfig,
  connectPromptTestClient,
  getPromptMessageText,
  splitPromptSections,
} from "../helpers/prompt-test-helpers.js";

describe("MCP keyed-aware prompts protocol integration (InMemoryTransport)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("omits de_road_trip_check when custom mobility pack lacks de_autobahn_status and omits de_parliament_brief when custom civic pack lacks either core tool", () => {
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

    const { client, close } = await connectPromptTestClient(cliConfig(["--packs", "geo,mobility"]));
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

    const { client, close } = await connectPromptTestClient(cliConfig());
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
    const { client, close } = await connectPromptTestClient(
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
    const { client, close } = await connectPromptTestClient(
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

    const { client, close } = await connectPromptTestClient(cliConfig());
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
    const { client, close } = await connectPromptTestClient(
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
    const { client, close } = await connectPromptTestClient(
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
    const { client, close } = await connectPromptTestClient(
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
    const { client, close } = await connectPromptTestClient(cliConfig(["--packs", "civic"]));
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

  it.each([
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
  ])(
    "rejects invalid keyed-aware prompt arguments via MCP InvalidParams without leaking secrets (%s)",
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
        await expect(client.getPrompt({ name, arguments: args })).rejects.toSatisfy(
          (error: unknown) => {
            return (
              error instanceof McpError &&
              error.code === ErrorCode.InvalidParams &&
              !error.message.includes(secretValue)
            );
          },
        );
      } finally {
        await close();
      }
    },
  );
});
