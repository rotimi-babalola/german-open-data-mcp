import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  createPromptRenderContext,
  parliamentBriefPrompt,
  roadTripCheckPrompt,
} from "../../../src/prompts/index.js";
import {
  DIP_AVAILABILITY,
  FUEL_AVAILABILITY,
  LOBBY_AVAILABILITY,
  getUserMessageText,
  makeSummary,
  splitPromptSections,
} from "../../helpers/prompt-test-helpers.js";

describe("built-in keyed-aware prompt builders", () => {
  describe("de_road_trip_check", () => {
    it("includes active zero-key companions, normalizes autobahnen/date, and separates locked de_fuel_prices into a non-executable unlock note", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["geo", "weather", "mobility"],
          ["de_autobahn_status", "de_weather", "de_official_warnings", "de_school_holidays"],
          ["keyed"],
          [FUEL_AVAILABILITY],
        ),
      );
      const result = roadTripCheckPrompt.build(
        {
          origin: "  München  ",
          destination: "  Berlin  ",
          autobahnen: " a 9, A7, a9 ",
          date: " 2026-07-15 ",
        },
        ctx,
      );

      expect(result.description).toContain("München");
      expect(result.description).toContain("Berlin");
      expect(result.description).toContain("A9, A7");
      expect(result.description).toContain("2026-07-15");

      const text = getUserMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("München");
      expect(executableBody).toContain("Berlin");
      expect(executableBody).toContain("A9");
      expect(executableBody).toContain("A7");
      expect(executableBody).toContain("2026-07-15");
      expect(executableBody).toContain("de_autobahn_status");
      expect(executableBody).toContain("de_weather");
      expect(executableBody).toContain("de_official_warnings");
      expect(executableBody).toContain("de_school_holidays");
      expect(executableBody).toContain("source");
      expect(executableBody).toContain("retrievedAt");
      expect(executableBody).not.toContain("de_fuel_prices");

      expect(unlockNote).toContain("de_fuel_prices");
      expect(unlockNote).toMatch(/do not call de_fuel_prices/i);
      expect(unlockNote).toContain("X-Tankerkoenig-Api-Key");
      expect(unlockNote).toContain("TANKERKOENIG_API_KEY");
    });

    it("references strictly registered tools and omits weather and keyed unlock notes under geo+mobility", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["geo", "mobility"],
          ["de_autobahn_status", "de_school_holidays"],
          ["weather", "business", "civic", "keyed"],
        ),
      );
      const result = roadTripCheckPrompt.build({ origin: "Hamburg", destination: "Hannover" }, ctx);

      expect(result.description).toBe("Road trip check from Hamburg to Hannover");
      const text = getUserMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("de_autobahn_status");
      expect(executableBody).toContain("de_school_holidays");
      expect(executableBody).not.toContain("de_weather");
      expect(executableBody).not.toContain("de_official_warnings");
      expect(executableBody).not.toContain("de_fuel_prices");
      expect(executableBody).not.toContain("X-Tankerkoenig-Api-Key");
      expect(executableBody).not.toContain("TANKERKOENIG_API_KEY");
      expect(unlockNote).toBe("");
    });

    it("promotes de_fuel_prices to an executable workflow step and omits the unlock note when unlocked", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["mobility", "keyed"],
          ["de_autobahn_status", "de_fuel_prices"],
          ["geo", "weather", "business", "civic"],
          [],
        ),
      );
      const text = getUserMessageText(
        roadTripCheckPrompt.build(
          { origin: "Köln", destination: "Frankfurt", autobahnen: "a3" },
          ctx,
        ),
      );
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("de_autobahn_status");
      expect(executableBody).toContain("A3");
      expect(executableBody).toContain("de_fuel_prices");
      expect(executableBody).not.toContain("de_weather");
      expect(executableBody).not.toContain("de_official_warnings");
      expect(executableBody).not.toContain("de_school_holidays");
      expect(executableBody).not.toContain("X-Tankerkoenig-Api-Key");
      expect(executableBody).not.toContain("TANKERKOENIG_API_KEY");
      expect(unlockNote).toBe("");
    });

    it("escapes embedded double quotes and validates raw arguments via Zod on direct build()", () => {
      const ctx = createPromptRenderContext(makeSummary(["mobility"], ["de_autobahn_status"]));
      const text = getUserMessageText(
        roadTripCheckPrompt.build({ origin: 'München "Nord"', destination: 'Berlin "Mitte"' }, ctx),
      );
      expect(text).toContain('"München \\"Nord\\""');
      expect(text).toContain('"Berlin \\"Mitte\\""');

      expect(() => roadTripCheckPrompt.build({ origin: "Berlin" }, ctx)).toThrow(ZodError);
      expect(() =>
        roadTripCheckPrompt.build(
          { origin: "Berlin", destination: "Hamburg", date: "2026-02-30" },
          ctx,
        ),
      ).toThrow(ZodError);
      expect(() =>
        roadTripCheckPrompt.build(
          { origin: "Berlin", destination: "Hamburg", autobahnen: "B10" },
          ctx,
        ),
      ).toThrow(ZodError);
    });
  });

  describe("de_parliament_brief", () => {
    it("places both locked keyed tools into the non-executable unlock note under default zero-key config", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["civic"],
          ["de_politicians_votes", "de_news"],
          ["keyed"],
          [DIP_AVAILABILITY, LOBBY_AVAILABILITY],
        ),
      );
      const result = parliamentBriefPrompt.build({ topic: "  Klimaschutz  " }, ctx);

      expect(result.description).toBe("Parliamentary & policy brief on Klimaschutz");
      const text = getUserMessageText(result);
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("Klimaschutz");
      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).toMatch(/fair-use|rate limit/i);
      expect(executableBody).toContain("source");
      expect(executableBody).toContain("retrievedAt");
      expect(executableBody).not.toContain("de_bundestag_bills");
      expect(executableBody).not.toContain("de_lobbyregister");

      expect(unlockNote).toContain("de_bundestag_bills");
      expect(unlockNote).toContain("X-Bundestag-Dip-Api-Key");
      expect(unlockNote).toContain("BUNDESTAG_DIP_API_KEY");
      expect(unlockNote).toContain("de_lobbyregister");
      expect(unlockNote).toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).toContain("LOBBYREGISTER_API_KEY");
    });

    it("handles partial key unlock when only de_bundestag_bills is unlocked", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["civic", "keyed"],
          ["de_politicians_votes", "de_news", "de_bundestag_bills"],
          [],
          [LOBBY_AVAILABILITY],
        ),
      );
      const text = getUserMessageText(
        parliamentBriefPrompt.build(
          { topic: "Schuldenbremse", politician: "  Lars Klingbeil  " },
          ctx,
        ),
      );
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("Schuldenbremse");
      expect(executableBody).toContain("Lars Klingbeil");
      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).toContain("de_bundestag_bills");
      expect(executableBody).not.toContain("de_lobbyregister");
      expect(executableBody).not.toContain("X-Bundestag-Dip-Api-Key");

      expect(unlockNote).toContain("de_lobbyregister");
      expect(unlockNote).toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).toContain("LOBBYREGISTER_API_KEY");
      expect(unlockNote).not.toContain("de_bundestag_bills");
      expect(unlockNote).not.toContain("X-Bundestag-Dip-Api-Key");
      expect(unlockNote).not.toContain("BUNDESTAG_DIP_API_KEY");
    });

    it("handles partial key unlock when only de_lobbyregister is unlocked", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["civic", "keyed"],
          ["de_politicians_votes", "de_news", "de_lobbyregister"],
          [],
          [DIP_AVAILABILITY],
        ),
      );
      const text = getUserMessageText(parliamentBriefPrompt.build({ topic: "Energiewende" }, ctx));
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).toContain("de_lobbyregister");
      expect(executableBody).not.toContain("de_bundestag_bills");
      expect(executableBody).not.toContain("X-Lobbyregister-Api-Key");

      expect(unlockNote).toContain("de_bundestag_bills");
      expect(unlockNote).toContain("X-Bundestag-Dip-Api-Key");
      expect(unlockNote).toContain("BUNDESTAG_DIP_API_KEY");
      expect(unlockNote).not.toContain("de_lobbyregister");
      expect(unlockNote).not.toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).not.toContain("LOBBYREGISTER_API_KEY");
    });

    it("includes executable steps for both keyed tools and omits unlock notes when both are unlocked", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["civic", "keyed"],
          ["de_politicians_votes", "de_news", "de_bundestag_bills", "de_lobbyregister"],
          [],
          [],
        ),
      );
      const text = getUserMessageText(
        parliamentBriefPrompt.build({ topic: "Digitalisierung" }, ctx),
      );
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).toContain("de_bundestag_bills");
      expect(executableBody).toContain("de_lobbyregister");
      expect(executableBody).not.toContain("X-Bundestag-Dip-Api-Key");
      expect(executableBody).not.toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).toBe("");
    });

    it("omits unlock notes completely when the keyed pack is disabled (--packs civic)", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["civic"], ["de_politicians_votes", "de_news"], ["keyed"], []),
      );
      const text = getUserMessageText(parliamentBriefPrompt.build({ topic: "Rente" }, ctx));
      const { executableBody, unlockNote } = splitPromptSections(text);

      expect(executableBody).toContain("de_politicians_votes");
      expect(executableBody).toContain("de_news");
      expect(executableBody).not.toContain("de_bundestag_bills");
      expect(executableBody).not.toContain("de_lobbyregister");
      expect(executableBody).not.toContain("X-Bundestag-Dip-Api-Key");
      expect(executableBody).not.toContain("X-Lobbyregister-Api-Key");
      expect(unlockNote).toBe("");
    });

    it("escapes embedded double quotes and validates raw arguments via Zod on direct build()", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["civic"], ["de_politicians_votes", "de_news"]),
      );
      const result = parliamentBriefPrompt.build(
        { topic: 'Gesetz "2026"', politician: 'Dr. "Test" Beispiel' },
        ctx,
      );
      expect(result.description).toContain('Gesetz "2026"');
      expect(result.description).toContain('Dr. "Test" Beispiel');
      const text = getUserMessageText(result);
      expect(text).toContain('"Gesetz \\"2026\\""');
      expect(text).toContain('"Dr. \\"Test\\" Beispiel"');

      expect(() => parliamentBriefPrompt.build({}, ctx)).toThrow(ZodError);
      expect(() => parliamentBriefPrompt.build({ topic: "   " }, ctx)).toThrow(ZodError);
      expect(() => parliamentBriefPrompt.build({ topic: "Klima", politician: "   " }, ctx)).toThrow(
        ZodError,
      );
    });
  });
});
