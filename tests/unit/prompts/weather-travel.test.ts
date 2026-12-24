import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  TAGESSCHAU_REGION_NAMES,
  resolveTagesschauRegionId,
} from "../../../src/packs/business-civic/index.js";
import { BUNDESLAENDER, BUNDESLAND_CODES } from "../../../src/packs/geo-calendar/index.js";
import {
  createPromptRenderContext,
  morningBriefingPrompt,
  preTripCheckPrompt,
} from "../../../src/prompts/index.js";
import {
  WEATHER_CORE_TOOLS,
  getUserMessageText,
  makeSummary,
} from "../../helpers/prompt-test-helpers.js";

describe("built-in weather and travel prompt builders", () => {
  describe("de_morning_briefing", () => {
    it("builds a user-role message with all core tools, de_news when civic is active, state narrowing, waterway check, and attribution", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["weather", "civic"], [...WEATHER_CORE_TOOLS, "de_news"]),
      );
      const result = morningBriefingPrompt.build({ city: "  München  ", state: "Bavaria" }, ctx);

      expect(result.description).toContain("München");
      expect(result.description).toContain("BY");
      const text = getUserMessageText(result);

      expect(text).toContain("München");
      expect(text).toContain("BY");
      expect(text).toContain("Bayern");
      expect(text).toContain("de_weather");
      expect(text).toContain("de_air_quality");
      expect(text).toContain("de_official_warnings");
      expect(text).toContain("de_food_recalls");
      expect(text).toContain("de_river_levels");
      expect(text).toContain("de_news");
      expect(text).toContain("regionId: 2");
      expect(text).toMatch(/waterway|river/i);
      expect(text).toMatch(/fair-use|compact|rate limit/i);
      expect(text).toContain("source");
      expect(text).toContain("retrievedAt");
    });

    it("uses nationwide Tagesschau news guidance when de_news is active and state is omitted", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["weather", "civic"], [...WEATHER_CORE_TOOLS, "de_news"]),
      );
      const result = morningBriefingPrompt.build({ city: "Berlin" }, ctx);

      expect(result.description).toBe("Morning briefing workflow for Berlin");
      const text = getUserMessageText(result);

      expect(text).toContain('Call de_air_quality with city: "Berlin" (compact limit)');
      expect(text).toContain("Call de_food_recalls (compact limit)");
      expect(text).toContain("de_news");
      expect(text).toContain('mode: "news", ressort: "inland", or mode: "homepage"');
      expect(text).not.toContain("regionId:");
    });

    it("maps all 16 Bundesländer cleanly to unique Tagesschau region IDs 1..16", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["weather", "civic"], [...WEATHER_CORE_TOOLS, "de_news"]),
      );
      const seenRegionIds = new Set<number>();

      for (const code of BUNDESLAND_CODES) {
        const regionId = resolveTagesschauRegionId(code);
        seenRegionIds.add(regionId);
        expect(TAGESSCHAU_REGION_NAMES[regionId]).toBe(BUNDESLAENDER[code].nameDe);

        const text = getUserMessageText(
          morningBriefingPrompt.build({ city: "Teststadt", state: code }, ctx),
        );
        expect(text).toContain(`regionId: ${regionId} (${BUNDESLAENDER[code].nameDe})`);
      }

      expect([...seenRegionIds].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 16 }, (_, index) => index + 1),
      );
    });

    it("omits de_news completely when civic pack / de_news is not registered", () => {
      const ctx = createPromptRenderContext(makeSummary(["weather"], WEATHER_CORE_TOOLS));
      const text = getUserMessageText(morningBriefingPrompt.build({ city: "Berlin" }, ctx));

      expect(text).toContain("Berlin");
      expect(text).toContain("de_weather");
      expect(text).toContain("de_air_quality");
      expect(text).toContain("de_official_warnings");
      expect(text).toContain("de_food_recalls");
      expect(text).toContain("de_river_levels");
      expect(text).not.toContain("de_news");
      expect(text).not.toContain("Tagesschau");
    });

    it("escapes embedded double quotes in city parameter literals", () => {
      const ctx = createPromptRenderContext(makeSummary(["weather"], WEATHER_CORE_TOOLS));
      const text = getUserMessageText(morningBriefingPrompt.build({ city: 'Berlin "Mitte"' }, ctx));

      expect(text).toContain('city: "Berlin \\"Mitte\\""');
      expect(text).toContain('query: "Berlin \\"Mitte\\""');
    });

    it("validates raw arguments via Zod when build() is called directly", () => {
      const ctx = createPromptRenderContext(makeSummary(["weather"], WEATHER_CORE_TOOLS));

      expect(() => morningBriefingPrompt.build({}, ctx)).toThrow(ZodError);
      expect(() => morningBriefingPrompt.build({ city: "Berlin", state: "Atlantis" }, ctx)).toThrow(
        ZodError,
      );
    });
  });

  describe("de_pre_trip_check", () => {
    it("directs de_weather strictly to German departureCity and includes eu_exchange_rates when business is active", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["weather", "business"],
          ["de_travel_advisory", "de_weather", "eu_exchange_rates"],
        ),
      );
      const result = preTripCheckPrompt.build(
        { country: "  Japan  ", departureCity: "  Frankfurt  ", currency: " jpy " },
        ctx,
      );

      expect(result.description).toContain("Japan");
      expect(result.description).toContain("Frankfurt");
      const text = getUserMessageText(result);

      expect(text).toContain("Japan");
      expect(text).toContain("Frankfurt");
      expect(text).toContain("JPY");
      expect(text).toContain("de_travel_advisory");
      expect(text).toContain("de_weather");
      expect(text).toContain("eu_exchange_rates");
      expect(text).toMatch(/do not.*de_weather|only.*departure|Germany-only|not.*destination/i);
      expect(text).toContain("source");
      expect(text).toContain("retrievedAt");
    });

    it("avoids querying de_weather for a foreign destination when departureCity is omitted and omits eu_exchange_rates when business is disabled", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["weather"], ["de_travel_advisory", "de_weather"]),
      );
      const text = getUserMessageText(preTripCheckPrompt.build({ country: "JP" }, ctx));

      expect(text).toContain("JP");
      expect(text).toContain("de_travel_advisory");
      expect(text).toMatch(/do not.*de_weather|skip.*de_weather/i);
      expect(text).not.toContain("eu_exchange_rates");
    });

    it("instructs conditional eu_exchange_rates lookup when business is active and currency is omitted", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["weather", "business"],
          ["de_travel_advisory", "de_weather", "eu_exchange_rates"],
        ),
      );
      const text = getUserMessageText(preTripCheckPrompt.build({ country: "Switzerland" }, ctx));

      expect(text).toContain('If "Switzerland" does not use EUR, call eu_exchange_rates');
    });

    it("notes EUR requires no conversion when currency is EUR and business pack is active", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["weather", "business"],
          ["de_travel_advisory", "de_weather", "eu_exchange_rates"],
        ),
      );
      const text = getUserMessageText(
        preTripCheckPrompt.build({ country: "France", currency: "eur" }, ctx),
      );

      expect(text).toContain("EUR");
      expect(text).toMatch(/no.*conversion|eurozone|already.*EUR/i);
    });

    it("escapes embedded double quotes in country and departureCity parameter literals", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["weather"], ["de_travel_advisory", "de_weather"]),
      );
      const text = getUserMessageText(
        preTripCheckPrompt.build(
          { country: 'Destination "X"', departureCity: 'Frankfurt "Main"' },
          ctx,
        ),
      );

      expect(text).toContain('for "Destination \\"X\\""');
      expect(text).toContain('city "Frankfurt \\"Main\\""');
    });

    it("validates raw arguments via Zod when build() is called directly", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["weather"], ["de_travel_advisory", "de_weather"]),
      );

      expect(() => preTripCheckPrompt.build({}, ctx)).toThrow(ZodError);
      expect(() => preTripCheckPrompt.build({ country: "Japan", currency: "EURO" }, ctx)).toThrow(
        ZodError,
      );
    });
  });
});
