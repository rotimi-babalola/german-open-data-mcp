import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { createPromptRenderContext, invoiceCheckPrompt } from "../../../src/prompts/index.js";
import { getUserMessageText, makeSummary } from "../../helpers/prompt-test-helpers.js";

describe("built-in business prompt builder", () => {
  describe("eu_invoice_check", () => {
    it("normalizes all arguments, includes VIES privacy caveat, historical non-EUR FX conversion, regional de_public_holidays, and attribution", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["business", "geo"],
          ["eu_check_vat", "eu_exchange_rates", "de_public_holidays"],
        ),
      );
      const result = invoiceCheckPrompt.build(
        {
          vatId: "  de 129-274 202  ",
          amount: "  2499.50  ",
          currency: " usd ",
          date: " 2026-07-15 ",
          state: "Bavaria",
        },
        ctx,
      );

      expect(result.description).toContain("DE129274202");
      expect(result.description).toContain("2499.50 USD");
      expect(result.description).toContain("2026-07-15");
      expect(result.description).toContain("BY");

      const text = getUserMessageText(result);
      expect(text).toContain('vatId: "DE129274202"');
      expect(text).toContain("eu_check_vat");
      expect(text).toMatch(/Germany.*omit|omit.*Germany/i);
      expect(text).toContain("valid: true");
      expect(text).toContain("eu_exchange_rates");
      expect(text).toContain('base: "USD"');
      expect(text).toContain('symbols: ["EUR"]');
      expect(text).toContain("amount: 2499.50");
      expect(text).toContain('date: "2026-07-15"');
      expect(text).toContain("de_public_holidays");
      expect(text).toContain("year: 2026");
      expect(text).toContain('state: "BY"');
      expect(text).toContain("Bayern");
      expect(text).toMatch(/SEPA/i);
      expect(text).toContain("source");
      expect(text).toContain("retrievedAt");
    });

    it("omits de_public_holidays completely when geo pack / de_public_holidays is not registered", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["business"], ["eu_check_vat", "eu_exchange_rates"], ["geo"]),
      );
      const result = invoiceCheckPrompt.build(
        {
          vatId: "AT U18522105",
          amount: "1500",
          currency: "CHF",
          date: "2026-05-01",
          state: "BY",
        },
        ctx,
      );

      const text = getUserMessageText(result);
      expect(text).toContain('vatId: "ATU18522105"');
      expect(text).toContain("eu_check_vat");
      expect(text).toContain("eu_exchange_rates");
      expect(text).toContain('base: "CHF"');
      expect(text).toContain("amount: 1500");
      expect(text).toContain('date: "2026-05-01"');
      expect(text).not.toContain("de_public_holidays");
      expect(text).not.toContain("SEPA");
      expect(text).toContain("source");
      expect(text).toContain("retrievedAt");
    });

    it("uses NATIONAL German public holidays when geo is active and state is omitted", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["business", "geo"],
          ["eu_check_vat", "eu_exchange_rates", "de_public_holidays"],
        ),
      );
      const result = invoiceCheckPrompt.build(
        { vatId: "NL-123456789B01", date: "2026-10-03" },
        ctx,
      );

      const text = getUserMessageText(result);
      expect(text).toContain('vatId: "NL123456789B01"');
      expect(text).toContain("de_public_holidays");
      expect(text).toContain("year: 2026");
      expect(text).toContain('state: "NATIONAL"');
    });

    it("notes that EUR invoices require no FX conversion unless an optional reference rate is requested", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["business"], ["eu_check_vat", "eu_exchange_rates"]),
      );
      const result = invoiceCheckPrompt.build(
        { vatId: "DE129274202", amount: "1000", currency: "eur" },
        ctx,
      );

      expect(result.description).toContain("1000 EUR");
      const text = getUserMessageText(result);
      expect(text).toContain("EUR");
      expect(text).toMatch(/already.*EUR|no.*conversion/i);
      expect(text).toContain("eu_exchange_rates");
      expect(text).toMatch(/optional.*reference rate|reference rate/i);
    });

    it("guides conditional non-EUR FX conversion when currency is omitted", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["business"], ["eu_check_vat", "eu_exchange_rates"]),
      );

      const withAmountText = getUserMessageText(
        invoiceCheckPrompt.build({ vatId: "DE129274202", amount: "750.25" }, ctx),
      );
      expect(withAmountText).toContain("amount: 750.25");
      expect(withAmountText).toContain("eu_exchange_rates");
      expect(withAmountText).toMatch(/non-EUR/i);

      const minimalText = getUserMessageText(
        invoiceCheckPrompt.build({ vatId: "DE129274202" }, ctx),
      );
      expect(minimalText).toContain("eu_check_vat");
      expect(minimalText).toContain("eu_exchange_rates");
      expect(minimalText).toMatch(/non-EUR/i);
    });

    it("handles currency-only non-EUR invoices and omitted date with geo holidays active", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["business", "geo"],
          ["eu_check_vat", "eu_exchange_rates", "de_public_holidays"],
        ),
      );
      const result = invoiceCheckPrompt.build({ vatId: "el 094014201", currency: "gbp" }, ctx);

      expect(result.description).toBe("EU invoice readiness check for VAT ID EL094014201 (GBP)");
      const text = getUserMessageText(result);
      expect(text).toContain('vatId: "EL094014201"');
      expect(text).toContain('base: "GBP", symbols: ["EUR"]');
      expect(text).not.toContain("amount:");
      expect(text).toContain("de_public_holidays");
      expect(text).toContain('state: "NATIONAL"');
    });

    it("avoids instructing an out-of-range de_public_holidays year when invoice date precedes 2020", () => {
      const ctx = createPromptRenderContext(
        makeSummary(
          ["business", "geo"],
          ["eu_check_vat", "eu_exchange_rates", "de_public_holidays"],
        ),
      );
      const text = getUserMessageText(
        invoiceCheckPrompt.build({ vatId: "DE129274202", date: "2018-06-15", state: "NW" }, ctx),
      );

      expect(text).toContain("de_public_holidays");
      expect(text).toContain("2020–2035");
      expect(text).not.toContain("year: 2018");
    });

    it("validates raw arguments via Zod when build() is called directly", () => {
      const ctx = createPromptRenderContext(
        makeSummary(["business"], ["eu_check_vat", "eu_exchange_rates"]),
      );

      expect(() => invoiceCheckPrompt.build({}, ctx)).toThrow(ZodError);
      expect(() => invoiceCheckPrompt.build({ vatId: "   " }, ctx)).toThrow(ZodError);
      expect(() => invoiceCheckPrompt.build({ vatId: "GR094014201" }, ctx)).toThrow(ZodError);
      expect(() => invoiceCheckPrompt.build({ vatId: "DE129274202", amount: "0" }, ctx)).toThrow(
        ZodError,
      );
      expect(() => invoiceCheckPrompt.build({ vatId: "DE129274202", amount: "-50" }, ctx)).toThrow(
        ZodError,
      );
      expect(() => invoiceCheckPrompt.build({ vatId: "DE129274202", amount: "NaN" }, ctx)).toThrow(
        ZodError,
      );
      expect(() =>
        invoiceCheckPrompt.build({ vatId: "DE129274202", currency: "EURO" }, ctx),
      ).toThrow(ZodError);
      expect(() =>
        invoiceCheckPrompt.build({ vatId: "DE129274202", date: "2026-02-30" }, ctx),
      ).toThrow(ZodError);
      expect(() =>
        invoiceCheckPrompt.build({ vatId: "DE129274202", state: "Atlantis" }, ctx),
      ).toThrow(ZodError);
    });
  });
});
