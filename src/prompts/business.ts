import {
  BUNDESLAENDER,
  PUBLIC_HOLIDAY_MAX_YEAR,
  PUBLIC_HOLIDAY_MIN_YEAR,
  type BundeslandInfo,
} from "../packs/geo-calendar/index.js";
import {
  createOptionalAmountSchema,
  createOptionalBundeslandSchema,
  createOptionalCalendarDateSchema,
  createOptionalCurrencySchema,
  createVatIdSchema,
} from "./args.js";
import { buildUserPromptResult, definePrompt } from "./registry.js";

function buildExchangeRateStep(
  amount: string | undefined,
  currency: string | undefined,
  date: string | undefined,
): string {
  const dateClause =
    date !== undefined
      ? ` and date: "${date}" (using the historical ECB reference rate for that invoice date; note that ECB publishes rates on TARGET business days only)`
      : " (omitting date for the latest ECB reference rate)";

  if (currency === "EUR") {
    const amountNote = amount !== undefined ? ` (${amount} EUR)` : "";
    return `Currency & ECB reference rates: The invoice${amountNote} is already denominated in EUR, so no FX conversion is required; skip eu_exchange_rates unless an optional reference rate against another currency is requested${date !== undefined ? ` (using date: "${date}" if needed)` : ""}.`;
  }

  if (currency !== undefined) {
    const amountParam = amount !== undefined ? `, amount: ${amount}` : "";
    return `Currency & ECB reference rates: Call eu_exchange_rates with base: "${currency}", symbols: ["EUR"]${amountParam}${dateClause} to convert the non-EUR invoice into EUR.`;
  }

  if (amount !== undefined) {
    return `Currency & ECB reference rates: If the invoice amount (${amount}) is denominated in a non-EUR currency, call eu_exchange_rates with base set to the 3-letter ISO-4217 currency code, symbols: ["EUR"], amount: ${amount}${dateClause}; skip if the invoice is already in EUR unless an optional reference rate is needed.`;
  }

  return `Currency & ECB reference rates: If the invoice is denominated in a non-EUR currency, call eu_exchange_rates with base set to the 3-letter ISO-4217 currency code and symbols: ["EUR"]${dateClause}; skip if the invoice is already in EUR unless an optional reference rate is needed.`;
}

function buildPublicHolidaysStep(
  date: string | undefined,
  stateInfo: BundeslandInfo | undefined,
): string {
  const stateParam =
    stateInfo !== undefined
      ? `state: "${stateInfo.code}" (${stateInfo.nameDe})`
      : 'state: "NATIONAL"';
  const regionLabel =
    stateInfo !== undefined
      ? `national and ${stateInfo.nameDe} (${stateInfo.code}) public holidays`
      : "German nationwide public holidays";

  if (date !== undefined) {
    const year = Number.parseInt(date.slice(0, 4), 10);
    if (year >= PUBLIC_HOLIDAY_MIN_YEAR && year <= PUBLIC_HOLIDAY_MAX_YEAR) {
      return `German public holidays & SEPA settlement impact: Call de_public_holidays with year: ${year} and ${stateParam} to check ${regionLabel} around ${date} that could delay SEPA settlement or bank processing.`;
    }
    return `German public holidays & SEPA settlement impact: Note that invoice date ${date} falls outside de_public_holidays coverage (${PUBLIC_HOLIDAY_MIN_YEAR}–${PUBLIC_HOLIDAY_MAX_YEAR}); call de_public_holidays with ${stateParam} only if checking a settlement year within ${PUBLIC_HOLIDAY_MIN_YEAR}–${PUBLIC_HOLIDAY_MAX_YEAR}.`;
  }

  return `German public holidays & SEPA settlement impact: Call de_public_holidays for the relevant invoice settlement year (${PUBLIC_HOLIDAY_MIN_YEAR}–${PUBLIC_HOLIDAY_MAX_YEAR}) with ${stateParam} to check ${regionLabel} that could delay SEPA settlement or bank processing.`;
}

export const invoiceCheckPrompt = definePrompt({
  name: "eu_invoice_check",
  title: "EU B2B Invoice Readiness Check",
  description:
    "EU B2B and freelance invoice readiness check combining VIES VAT ID verification, ECB currency conversion, and (when active) German public holiday settlement impact.",
  requiredPacks: ["business"],
  requiredTools: ["eu_check_vat", "eu_exchange_rates"],
  argsSchema: {
    vatId: createVatIdSchema(
      "Counterparty EU VAT identification number including 2-letter EU VIES country prefix (e.g. 'DE129274202', 'AT U18522105', 'NL-123456789B01').",
    ),
    amount: createOptionalAmountSchema(
      "Optional positive invoice amount as a finite decimal string (e.g. '1500' or '2499.50').",
    ),
    currency: createOptionalCurrencySchema(
      "Optional 3-letter ISO-4217 invoice currency code (e.g. 'USD', 'CHF', 'GBP', 'EUR').",
    ),
    date: createOptionalCalendarDateSchema(
      "Optional invoice or settlement date in YYYY-MM-DD format (e.g. '2026-07-15').",
    ),
    state: createOptionalBundeslandSchema(
      "Optional German federal state (2-letter Bundesland code like 'BY' or German/English name like 'Bayern' / 'Bavaria') for regional SEPA settlement holiday checks.",
    ),
  },
  build({ vatId, amount, currency, date, state }, ctx) {
    const stateInfo = state !== undefined ? BUNDESLAENDER[state] : undefined;

    const descriptionParts = [`EU invoice readiness check for VAT ID ${vatId}`];
    if (amount !== undefined && currency !== undefined) {
      descriptionParts.push(`(${amount} ${currency})`);
    } else if (amount !== undefined) {
      descriptionParts.push(`(amount ${amount})`);
    } else if (currency !== undefined) {
      descriptionParts.push(`(${currency})`);
    }
    if (date !== undefined) {
      descriptionParts.push(`on ${date}`);
    }
    if (stateInfo !== undefined) {
      descriptionParts.push(`(${stateInfo.code})`);
    }
    const description = descriptionParts.join(" ");

    const steps: string[] = [
      `Counterparty VAT ID verification (EU VIES): Call eu_check_vat with vatId: "${vatId}" to verify EU VAT registration validity and retrieve the VIES request timestamp and any disclosed trader details. Remember that some EU Member States—notably Germany (DE)—omit trader name and address in public VIES responses for privacy reasons even when valid: true; do not treat missing trader metadata as a failed validation when valid: true.`,
      buildExchangeRateStep(amount, currency, date),
    ];

    if (ctx.registeredTools.has("de_public_holidays")) {
      steps.push(buildPublicHolidaysStep(date, stateInfo));
    }

    const scopeParts = [`counterparty VAT ID "${vatId}"`];
    if (amount !== undefined && currency !== undefined) {
      scopeParts.push(`invoice amount ${amount} ${currency}`);
    } else if (amount !== undefined) {
      scopeParts.push(`invoice amount ${amount}`);
    } else if (currency !== undefined) {
      scopeParts.push(`currency ${currency}`);
    }
    if (date !== undefined) {
      scopeParts.push(`invoice date ${date}`);
    }
    if (stateInfo !== undefined) {
      scopeParts.push(`German state ${stateInfo.nameDe} (${stateInfo.code})`);
    }

    const lines = [
      `Prepare an EU B2B/freelance invoice readiness check for ${scopeParts.join(", ")}.`,
      "",
      "Follow these workflow steps using only the registered tools below:",
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      "",
      "Guidelines:",
      "- Keep tool calls compact and targeted; only invoke eu_exchange_rates for non-EUR conversions or when an optional reference rate is needed.",
      "- Clearly report VIES VAT validity (noting Member State privacy omissions where applicable), EUR conversion figures with the effective ECB business date when converted, and any holiday settlement considerations when checked.",
      "- Cite { source, retrievedAt } attribution from every tool output included in the summary.",
    ];

    return buildUserPromptResult(description, lines);
  },
});
