import { describe, expect, it } from "vitest";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type ToolPack,
} from "../../../src/core/registry.js";
import {
  ABGEORDNETENWATCH_API_BASE_URL,
  ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_RESOURCES,
  ABGEORDNETENWATCH_SOURCE,
  ABGEORDNETENWATCH_VOTE_VALUES,
  EU_VIES_COUNTRY_CODES,
  FRANKFURTER_API_BASE_URL,
  FRANKFURTER_SOURCE,
  TAGESSCHAU_API_BASE_URL,
  TAGESSCHAU_CACHE_TTL_SECONDS,
  TAGESSCHAU_MODES,
  TAGESSCHAU_RESSORTS,
  TAGESSCHAU_SOURCE,
  VIES_ENDPOINT_URL,
  VIES_SOURCE,
  businessPack,
  checkVatTool,
  civicPack,
  exchangeRatesTool,
  newsTool,
  politiciansVotesTool,
} from "../../../src/packs/business-civic/index.js";
import { createToolTestHarness } from "../../helpers/mcp-tool-harness.js";

function createGeoStubPack(): ToolPack {
  return {
    id: "geo",
    description: "Stub geo pack for independent business/civic pack-gating test",
    tools: [
      defineTool({
        name: "de_stub_geo",
        pack: "geo",
        title: "Stub Geo",
        description: "Stub tool used to verify business and civic pack gating.",
        inputSchema: {},
        annotations: READ_ONLY_TOOL_ANNOTATIONS,
        async execute() {
          return formatToolResult({ source: "stub", data: { ok: true } });
        },
      }),
    ],
  };
}

describe("businessPack and civicPack assembly & independent gating", () => {
  it("exports frozen businessPack and civicPack with frozen zero-key tool arrays and re-exported public constants", () => {
    expect(Object.isFrozen(businessPack)).toBe(true);
    expect(Object.isFrozen(businessPack.tools)).toBe(true);
    expect(businessPack.id).toBe("business");
    expect(businessPack.description.trim().length).toBeGreaterThan(0);
    expect(businessPack.tools).toEqual([exchangeRatesTool, checkVatTool]);

    expect(Object.isFrozen(civicPack)).toBe(true);
    expect(Object.isFrozen(civicPack.tools)).toBe(true);
    expect(civicPack.id).toBe("civic");
    expect(civicPack.description.trim().length).toBeGreaterThan(0);
    expect(civicPack.tools).toEqual([newsTool, politiciansVotesTool]);

    for (const tool of [...businessPack.tools, ...civicPack.tools]) {
      expect(tool.requiredKey).toBeUndefined();
      expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
    }

    expect(FRANKFURTER_SOURCE).toBe("api.frankfurter.dev");
    expect(FRANKFURTER_API_BASE_URL).toBe("https://api.frankfurter.dev/v1");
    expect(VIES_SOURCE).toBe("ec.europa.eu/taxation_customs/vies");
    expect(VIES_ENDPOINT_URL).toBe(
      "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number",
    );
    expect(EU_VIES_COUNTRY_CODES).toContain("DE");
    expect(TAGESSCHAU_SOURCE).toBe("tagesschau.de");
    expect(TAGESSCHAU_API_BASE_URL).toBe("https://www.tagesschau.de/api2u");
    expect(TAGESSCHAU_CACHE_TTL_SECONDS).toBe(600);
    expect([...TAGESSCHAU_MODES]).toEqual(["homepage", "news", "search"]);
    expect([...TAGESSCHAU_RESSORTS]).toEqual([
      "inland",
      "ausland",
      "wirtschaft",
      "wissen",
      "sport",
    ]);
    expect(ABGEORDNETENWATCH_SOURCE).toBe("abgeordnetenwatch.de");
    expect(ABGEORDNETENWATCH_API_BASE_URL).toBe("https://www.abgeordnetenwatch.de/api/v2");
    expect(ABGEORDNETENWATCH_CACHE_TTL_SECONDS).toBe(1800);
    expect(ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP).toBe(1000);
    expect([...ABGEORDNETENWATCH_RESOURCES]).toEqual(["politicians", "polls", "committees"]);
    expect([...ABGEORDNETENWATCH_VOTE_VALUES]).toEqual(["yes", "no", "abstain", "no_show"]);
  });

  it("registers only business tools when enabledPacks is 'business' (skipping civic)", async () => {
    const harness = await createToolTestHarness({
      packs: [businessPack, civicPack],
      serverName: "test-business-only",
      enabledPacks: "business",
    });
    try {
      expect(harness.summary.activePacks).toEqual(["business"]);
      expect(harness.summary.skippedPacks).toEqual(["civic"]);
      expect(harness.summary.registeredTools).toEqual(["eu_exchange_rates", "eu_check_vat"]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["eu_exchange_rates", "eu_check_vat"]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }
    } finally {
      await harness.close();
    }
  });

  it("registers only civic tools when enabledPacks is 'civic' (skipping business)", async () => {
    const harness = await createToolTestHarness({
      packs: [businessPack, civicPack],
      serverName: "test-civic-only",
      enabledPacks: "civic",
    });
    try {
      expect(harness.summary.activePacks).toEqual(["civic"]);
      expect(harness.summary.skippedPacks).toEqual(["business"]);
      expect(harness.summary.registeredTools).toEqual(["de_news", "de_politicians_votes"]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_news", "de_politicians_votes"]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }
    } finally {
      await harness.close();
    }
  });

  it("registers all 4 tools with read-only annotations when enabledPacks is 'business,civic'", async () => {
    const harness = await createToolTestHarness({
      packs: [businessPack, civicPack],
      serverName: "test-business-and-civic",
      enabledPacks: "business,civic",
    });
    try {
      expect(harness.summary.activePacks).toEqual(["business", "civic"]);
      expect(harness.summary.skippedPacks).toEqual([]);
      expect(harness.summary.registeredTools).toEqual([
        "eu_exchange_rates",
        "eu_check_vat",
        "de_news",
        "de_politicians_votes",
      ]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "eu_exchange_rates",
        "eu_check_vat",
        "de_news",
        "de_politicians_votes",
      ]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }

      const civicTool = tools.find((tool) => tool.name === "de_politicians_votes");
      const props = civicTool?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual([
        "limit",
        "politicianId",
        "pollId",
        "query",
        "resource",
      ]);
    } finally {
      await harness.close();
    }
  });

  it("skips both businessPack and civicPack cleanly when neither is in enabledPacks", async () => {
    const harness = await createToolTestHarness({
      packs: [businessPack, civicPack, createGeoStubPack()],
      serverName: "test-neither-business-nor-civic",
      enabledPacks: "geo",
    });
    try {
      expect(harness.summary.activePacks).toEqual(["geo"]);
      expect(harness.summary.skippedPacks).toEqual(["business", "civic"]);
      expect(harness.summary.registeredTools).toEqual(["de_stub_geo"]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
    } finally {
      await harness.close();
    }
  });
});
