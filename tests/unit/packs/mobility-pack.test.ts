import { describe, expect, it } from "vitest";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type ToolPack,
} from "../../../src/core/registry.js";
import {
  AUTOBAHN_SOURCE,
  MAX_SMARD_CHUNKS_PER_FILTER,
  SMARD_API_BASE_URL,
  SMARD_REGIONS,
  SMARD_RESOLUTIONS,
  SMARD_SOURCE,
  autobahnStatusTool,
  electricityGridTool,
  mobilityEnergyPack,
} from "../../../src/packs/mobility-energy/index.js";
import { createToolTestHarness } from "../../helpers/mcp-tool-harness.js";

describe("mobilityEnergyPack assembly & registration", () => {
  it("exports a frozen mobility ToolPack registering both zero-key tools with read-only annotations and schema", async () => {
    expect(Object.isFrozen(mobilityEnergyPack)).toBe(true);
    expect(Object.isFrozen(mobilityEnergyPack.tools)).toBe(true);
    expect(mobilityEnergyPack.id).toBe("mobility");
    expect(mobilityEnergyPack.description.length).toBeGreaterThan(0);
    expect(mobilityEnergyPack.tools).toEqual([autobahnStatusTool, electricityGridTool]);
    expect(AUTOBAHN_SOURCE).toBe("verkehr.autobahn.de");
    expect(MAX_SMARD_CHUNKS_PER_FILTER).toBe(4);
    expect(SMARD_API_BASE_URL).toBe("https://www.smard.de/app/chart_data");
    expect(SMARD_SOURCE).toBe("smard.de");

    const harness = await createToolTestHarness({
      packs: [mobilityEnergyPack],
      serverName: "test-mobility-pack",
    });
    try {
      expect(harness.summary.activePacks).toEqual(["mobility"]);
      expect(harness.summary.registeredTools).toEqual([
        "de_autobahn_status",
        "de_electricity_grid",
      ]);

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_autobahn_status", "de_electricity_grid"]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }

      const gridTool = tools.find((tool) => tool.name === "de_electricity_grid");
      const props = gridTool?.inputSchema.properties as
        | Record<string, { enum?: string[]; type?: string }>
        | undefined;
      expect(Object.keys(props ?? {}).sort()).toEqual(["lookbackPoints", "region", "resolution"]);
      expect(props?.region?.enum).toEqual([...SMARD_REGIONS]);
      expect(props?.resolution?.enum).toEqual(["hour", "day", "week"]);
      expect([...SMARD_RESOLUTIONS]).toEqual(["hour", "day", "week"]);
    } finally {
      await harness.close();
    }
  });

  it("skips both mobility tools cleanly when mobility is excluded from enabledPacks", async () => {
    const geoStubPack: ToolPack = {
      id: "geo",
      description: "Stub geo pack for mobility pack-gating test",
      tools: [
        defineTool({
          name: "de_stub_geo",
          pack: "geo",
          title: "Stub Geo",
          description: "Stub tool used to verify mobility pack gating.",
          inputSchema: {},
          annotations: READ_ONLY_TOOL_ANNOTATIONS,
          async execute() {
            return formatToolResult({ source: "stub", data: { ok: true } });
          },
        }),
      ],
    };

    const harness = await createToolTestHarness({
      packs: [mobilityEnergyPack, geoStubPack],
      serverName: "test-mobility-pack",
      enabledPacks: "geo",
    });
    try {
      expect(harness.summary.activePacks).toEqual(["geo"]);
      expect(harness.summary.skippedPacks).toEqual(["mobility"]);
      expect(harness.summary.registeredTools).toEqual(["de_stub_geo"]);
      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
    } finally {
      await harness.close();
    }
  });
});
