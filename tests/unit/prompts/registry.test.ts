import { describe, expect, it } from "vitest";
import { ZodError, z } from "zod";
import type { KeyedToolAvailability } from "../../../src/core/registry.js";
import {
  BUILT_IN_PROMPTS,
  KEYED_AVAILABILITY_NOTE_HEADING,
  buildUserPromptResult,
  createPromptRenderContext,
  definePrompt,
  planBuiltInPrompts,
  resolveKeyedToolSteps,
} from "../../../src/prompts/index.js";
import {
  ALL_KEYED_AVAILABILITY,
  DIP_AVAILABILITY,
  FUEL_AVAILABILITY,
  LOBBY_AVAILABILITY,
  WEATHER_CORE_TOOLS,
  getUserMessageText,
  makeSummary,
} from "../../helpers/prompt-test-helpers.js";

describe("built-in prompt registration planner and helpers", () => {
  it("exports canonical built-in prompt registry in stable 5-prompt order", () => {
    expect(BUILT_IN_PROMPTS.map((p) => p.name)).toEqual([
      "de_morning_briefing",
      "de_road_trip_check",
      "eu_invoice_check",
      "de_parliament_brief",
      "de_pre_trip_check",
    ]);
  });

  it("plans all five built-in prompts in canonical order when default packs and core tools are registered", () => {
    const summary = makeSummary(
      ["geo", "weather", "mobility", "business", "civic"],
      [
        ...WEATHER_CORE_TOOLS,
        "de_autobahn_status",
        "de_public_holidays",
        "de_school_holidays",
        "de_politicians_votes",
        "de_news",
        "eu_check_vat",
        "eu_exchange_rates",
      ],
      ["keyed"],
      ALL_KEYED_AVAILABILITY,
    );

    const plan = planBuiltInPrompts(summary);
    expect(plan.promptsToRegister.map((p) => p.name)).toEqual([
      "de_morning_briefing",
      "de_road_trip_check",
      "eu_invoice_check",
      "de_parliament_brief",
      "de_pre_trip_check",
    ]);
    expect(plan.renderContext.registeredTools.has("de_news")).toBe(true);
    expect(plan.renderContext.registeredTools.has("de_public_holidays")).toBe(true);
    expect(plan.renderContext.registeredTools.has("eu_exchange_rates")).toBe(true);
    expect(plan.renderContext.availableWithKey.get("de_fuel_prices")).toEqual(FUEL_AVAILABILITY);
    expect(plan.renderContext.availableWithKey.get("de_bundestag_bills")).toEqual(DIP_AVAILABILITY);
    expect(plan.renderContext.availableWithKey.get("de_lobbyregister")).toEqual(LOBBY_AVAILABILITY);
  });

  it("omits eu_invoice_check when business pack or either core business tool is absent", () => {
    const noBusinessPack = makeSummary(["geo"], ["eu_check_vat", "eu_exchange_rates"]);
    expect(planBuiltInPrompts(noBusinessPack).promptsToRegister).toEqual([]);

    const missingVat = makeSummary(["business"], ["eu_exchange_rates"]);
    expect(planBuiltInPrompts(missingVat).promptsToRegister).toEqual([]);

    const missingRates = makeSummary(["business"], ["eu_check_vat"]);
    expect(planBuiltInPrompts(missingRates).promptsToRegister).toEqual([]);
  });

  it("omits de_road_trip_check when mobility pack or de_autobahn_status is absent", () => {
    const noMobilityPack = makeSummary(
      ["weather", "civic"],
      [...WEATHER_CORE_TOOLS, "de_autobahn_status", "de_politicians_votes", "de_news"],
    );
    expect(planBuiltInPrompts(noMobilityPack).promptsToRegister.map((p) => p.name)).toEqual([
      "de_morning_briefing",
      "de_parliament_brief",
      "de_pre_trip_check",
    ]);

    const noAutobahnTool = makeSummary(["mobility"], ["de_electricity_grid"]);
    expect(planBuiltInPrompts(noAutobahnTool).promptsToRegister).toEqual([]);
  });

  it("omits de_parliament_brief when civic pack or either core civic tool is absent", () => {
    const noCivicPack = makeSummary(
      ["mobility"],
      ["de_autobahn_status", "de_politicians_votes", "de_news"],
    );
    expect(planBuiltInPrompts(noCivicPack).promptsToRegister.map((p) => p.name)).toEqual([
      "de_road_trip_check",
    ]);

    const missingVotes = makeSummary(["civic"], ["de_news"]);
    expect(planBuiltInPrompts(missingVotes).promptsToRegister).toEqual([]);

    const missingNews = makeSummary(["civic"], ["de_politicians_votes"]);
    expect(planBuiltInPrompts(missingNews).promptsToRegister).toEqual([]);
  });

  it("defensively copies availableWithKey entries in createPromptRenderContext", () => {
    const mutableEntry: KeyedToolAvailability = { ...FUEL_AVAILABILITY };
    const ctx = createPromptRenderContext({
      registeredTools: ["de_autobahn_status"],
      availableWithKey: [mutableEntry],
    });
    mutableEntry.headerName = "MUTATED";

    expect(ctx.availableWithKey.get("de_fuel_prices")?.headerName).toBe("X-Tankerkoenig-Api-Key");
  });

  it("resolveKeyedToolSteps routes registered tools to steps, locked tools to noteLines, and omits disabled tools", () => {
    const ctx = createPromptRenderContext(
      makeSummary(
        ["civic", "keyed"],
        ["de_politicians_votes", "de_news", "de_bundestag_bills"],
        [],
        [DIP_AVAILABILITY, LOBBY_AVAILABILITY],
      ),
    );

    const resolved = resolveKeyedToolSteps(ctx, [
      {
        tool: "de_bundestag_bills",
        summary: "official Bundestag legislation",
        step: "Call de_bundestag_bills for bills.",
      },
      {
        tool: "de_lobbyregister",
        summary: "Bundestag Lobbyregister disclosures",
        step: "Call de_lobbyregister for disclosures.",
      },
      {
        tool: "de_fuel_prices",
        summary: "live German fuel prices",
        step: "Call de_fuel_prices for fuel.",
      },
    ]);

    expect(resolved.steps).toEqual(["Call de_bundestag_bills for bills."]);

    const noteText = resolved.noteLines.join("\n");
    expect(noteText).toContain(KEYED_AVAILABILITY_NOTE_HEADING);
    expect(noteText).toContain("de_lobbyregister");
    expect(noteText).toContain("X-Lobbyregister-Api-Key");
    expect(noteText).toContain("LOBBYREGISTER_API_KEY");
    expect(noteText).not.toContain("de_bundestag_bills");
    expect(noteText).not.toContain("de_fuel_prices");
  });

  it("resolveKeyedToolSteps returns empty noteLines when no locked keyed tools remain", () => {
    const ctx = createPromptRenderContext(
      makeSummary(["mobility", "keyed"], ["de_autobahn_status", "de_fuel_prices"], [], []),
    );

    const resolved = resolveKeyedToolSteps(ctx, [
      {
        tool: "de_fuel_prices",
        summary: "live German fuel prices",
        step: "Call de_fuel_prices for fuel.",
      },
    ]);

    expect(resolved.steps).toEqual(["Call de_fuel_prices for fuel."]);
    expect(resolved.noteLines).toEqual([]);
  });

  it("omits de_morning_briefing when a required weather tool is absent while keeping de_pre_trip_check", () => {
    const summary = makeSummary(["weather"], ["de_weather", "de_travel_advisory"]);
    expect(planBuiltInPrompts(summary).promptsToRegister.map((p) => p.name)).toEqual([
      "de_pre_trip_check",
    ]);
  });

  it("omits de_pre_trip_check when de_travel_advisory is absent while keeping de_morning_briefing", () => {
    const summary = makeSummary(
      ["weather"],
      [
        "de_weather",
        "de_air_quality",
        "de_official_warnings",
        "de_food_recalls",
        "de_river_levels",
      ],
    );
    expect(planBuiltInPrompts(summary).promptsToRegister.map((p) => p.name)).toEqual([
      "de_morning_briefing",
    ]);
  });

  it("requires both activePacks and registeredTools to match (omits prompts if weather pack is inactive)", () => {
    const summary = makeSummary(["geo"], [...WEATHER_CORE_TOOLS]);
    const plan = planBuiltInPrompts(summary);
    expect(plan.promptsToRegister).toEqual([]);
  });

  it("plans zero prompts when only geo or keyed packs are active", () => {
    expect(
      planBuiltInPrompts(makeSummary(["geo"], ["de_lookup_postcode", "de_geocode"]))
        .promptsToRegister,
    ).toEqual([]);
    expect(
      planBuiltInPrompts(makeSummary(["keyed"], ["de_fuel_prices"])).promptsToRegister,
    ).toEqual([]);
  });

  describe("definePrompt non-idempotent transform support", () => {
    it("parses and transforms string-to-number arguments once on direct build() calls", () => {
      let transformCalls = 0;
      const numericPrompt = definePrompt({
        name: "de_numeric_test",
        title: "Numeric Transform Test",
        description: "Test prompt with string-to-number transform",
        requiredPacks: ["weather"],
        requiredTools: ["de_weather"],
        argsSchema: {
          radiusKm: z
            .string()
            .regex(/^\d+$/)
            .transform((value) => {
              transformCalls += 1;
              return Number.parseInt(value, 10);
            })
            .describe("Radius in km"),
        },
        build({ radiusKm }) {
          return buildUserPromptResult("Numeric test", [
            `radiusKm=${radiusKm} (${typeof radiusKm})`,
          ]);
        },
      });

      const ctx = createPromptRenderContext(makeSummary(["weather"], ["de_weather"]));
      const result = numericPrompt.build({ radiusKm: "25" }, ctx);

      expect(transformCalls).toBe(1);
      expect(getUserMessageText(result)).toBe("radiusKm=25 (number)");
      expect(() => numericPrompt.build({ radiusKm: "abc" }, ctx)).toThrow(ZodError);
    });
  });
});
