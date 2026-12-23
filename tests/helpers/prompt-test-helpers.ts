import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import { expect } from "vitest";
import { parseCliConfig, type PackName, type ServerConfig } from "../../src/core/config.js";
import type { KeyedToolAvailability, RegistrationSummary } from "../../src/core/registry.js";
import { KEYED_AVAILABILITY_NOTE_HEADING } from "../../src/prompts/index.js";
import { createMcpServer, type CreateMcpServerOptions } from "../../src/server.js";

export const WEATHER_CORE_TOOLS: readonly string[] = [
  "de_weather",
  "de_official_warnings",
  "de_river_levels",
  "de_air_quality",
  "de_food_recalls",
  "de_travel_advisory",
];

export const FUEL_AVAILABILITY: KeyedToolAvailability = {
  tool: "de_fuel_prices",
  envVar: "TANKERKOENIG_API_KEY",
  headerName: "X-Tankerkoenig-Api-Key",
  docsUrl: "https://creativecommons.tankerkoenig.de/",
};

export const DIP_AVAILABILITY: KeyedToolAvailability = {
  tool: "de_bundestag_bills",
  envVar: "BUNDESTAG_DIP_API_KEY",
  headerName: "X-Bundestag-Dip-Api-Key",
  docsUrl: "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api",
};

export const LOBBY_AVAILABILITY: KeyedToolAvailability = {
  tool: "de_lobbyregister",
  envVar: "LOBBYREGISTER_API_KEY",
  headerName: "X-Lobbyregister-Api-Key",
  docsUrl: "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/open-data-1049716",
};

export const ALL_KEYED_AVAILABILITY: readonly KeyedToolAvailability[] = [
  FUEL_AVAILABILITY,
  DIP_AVAILABILITY,
  LOBBY_AVAILABILITY,
];

export function makeSummary(
  activePacks: readonly PackName[],
  registeredTools: readonly string[],
  skippedPacks: readonly PackName[] = [],
  availableWithKey: readonly KeyedToolAvailability[] = [],
): RegistrationSummary {
  return {
    activePacks: [...activePacks],
    skippedPacks: [...skippedPacks],
    registeredTools: [...registeredTools],
    availableWithKey: availableWithKey.map((item) => ({ ...item })),
  };
}

export function splitPromptSections(text: string): {
  executableBody: string;
  unlockNote: string;
} {
  const index = text.indexOf(KEYED_AVAILABILITY_NOTE_HEADING);
  if (index === -1) {
    return { executableBody: text, unlockNote: "" };
  }
  return {
    executableBody: text.slice(0, index),
    unlockNote: text.slice(index),
  };
}

export function getUserMessageText(result: GetPromptResult): string {
  expect(result.messages).toHaveLength(1);
  expect(result.messages[0]?.role).toBe("user");
  const content = result.messages[0]?.content;
  expect(content?.type).toBe("text");
  return content?.type === "text" ? content.text : "";
}

export function getPromptMessageText(result: Awaited<ReturnType<Client["getPrompt"]>>): string {
  expect(result.messages.length).toBeGreaterThanOrEqual(1);
  for (const message of result.messages) {
    expect(message.role).toBe("user");
    expect(message.content.type).toBe("text");
  }
  return result.messages
    .map((message) => (message.content.type === "text" ? message.content.text : ""))
    .join("\n");
}

export function cliConfig(
  argv: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = {},
): ServerConfig {
  const parsed = parseCliConfig(argv, env);
  if (parsed.action !== "run") {
    throw new Error(`Expected run config, got ${parsed.action}`);
  }
  return parsed.config;
}

export async function connectPromptTestClient(
  config: ServerConfig,
  options?: CreateMcpServerOptions,
) {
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
