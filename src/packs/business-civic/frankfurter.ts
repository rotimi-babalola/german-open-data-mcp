import { z } from "zod";
import { isValidCalendarDate, isoCalendarDateSchema } from "../../core/dates.js";
import { UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";
import { compareCodeUnits, latestIsoTimestamp } from "../../core/text.js";

export const FRANKFURTER_SOURCE = "api.frankfurter.dev";
export const FRANKFURTER_API_BASE_URL = "https://api.frankfurter.dev/v1";
export const FRANKFURTER_LATEST_TTL_SECONDS = 3_600;
export const FRANKFURTER_HISTORICAL_TTL_SECONDS = 86_400;
export const FRANKFURTER_CURRENCIES_TTL_SECONDS = 86_400;
export const FRANKFURTER_MIN_DATE = "1999-01-04";
export const DEFAULT_BASE_CURRENCY = "EUR";
export const DEFAULT_CONVERSION_AMOUNT = 1;
export const MAX_CONVERSION_AMOUNT = 1e15;
export const MAX_SYMBOLS_COUNT = 50;

const CURRENCY_CODE_REGEX = /^[A-Z]{3}$/;

export interface ExchangeRateEntry {
  code: string;
  name?: string;
  rate: number;
  convertedAmount: number;
}

export interface ExchangeRatesResponseData {
  base: string;
  baseName?: string;
  amount: number;
  requestedDate: string | null;
  effectiveDate: string;
  note?: string;
  count: number;
  rates: ExchangeRateEntry[];
}

function createCurrencyCodeSchema(fieldName: string) {
  return z.string().transform((raw, ctx) => {
    const normalized = raw.trim().toUpperCase();
    if (!CURRENCY_CODE_REGEX.test(normalized)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${fieldName} must be a 3-letter ISO-4217 currency code (e.g. 'EUR', 'USD', 'CHF').`,
      });
      return z.NEVER;
    }
    return normalized;
  });
}

const validatedHistoricalDateSchema = isoCalendarDateSchema.pipe(
  z
    .string()
    .refine(
      (date) => date >= FRANKFURTER_MIN_DATE,
      `date must be on or after ${FRANKFURTER_MIN_DATE}, when ECB euro reference rates begin.`,
    ),
);

const exchangeRatesInputShape = {
  base: z
    .string()
    .optional()
    .describe("Base 3-letter ISO-4217 currency code (default 'EUR', e.g. 'USD', 'CHF', 'GBP')."),
  symbols: z
    .array(z.string())
    .optional()
    .describe("Optional list of 1–50 target 3-letter ISO-4217 currency codes to filter output."),
  amount: z
    .number()
    .optional()
    .describe(
      `Finite positive amount of the base currency to convert (default 1, max ${MAX_CONVERSION_AMOUNT}).`,
    ),
  date: z
    .string()
    .optional()
    .describe(
      `Optional historical date in YYYY-MM-DD format on or after ${FRANKFURTER_MIN_DATE} (omit for latest ECB rates).`,
    ),
};

const validatedExchangeRatesInputSchema = z.object({
  base: createCurrencyCodeSchema("base").optional().default(DEFAULT_BASE_CURRENCY),
  symbols: z
    .array(createCurrencyCodeSchema("symbols item"))
    .min(1, "symbols must contain at least 1 currency code (or omit symbols for all ECB rates).")
    .max(MAX_SYMBOLS_COUNT, `symbols must contain at most ${MAX_SYMBOLS_COUNT} currency codes.`)
    .transform((codes) => [...new Set(codes)].sort(compareCodeUnits))
    .optional(),
  amount: z
    .number({ invalid_type_error: "amount must be a finite positive number." })
    .finite("amount must be a finite positive number.")
    .positive("amount must be greater than 0.")
    .max(MAX_CONVERSION_AMOUNT, `amount must be less than or equal to ${MAX_CONVERSION_AMOUNT}.`)
    .optional()
    .default(DEFAULT_CONVERSION_AMOUNT),
  date: validatedHistoricalDateSchema.optional(),
});

type ValidatedExchangeRatesInput = z.infer<typeof validatedExchangeRatesInputSchema>;

function createFrankfurterRatesResponseSchema(expectedBase: string) {
  return z.object({
    amount: z.number().finite().positive(),
    base: z.literal(expectedBase),
    date: z.string().refine(isValidCalendarDate, "Upstream date must be a valid YYYY-MM-DD date."),
    rates: z
      .record(z.string().regex(CURRENCY_CODE_REGEX), z.number().finite().positive())
      .refine((rates) => Object.keys(rates).length > 0, "Upstream rates map must not be empty."),
  });
}

const frankfurterCurrenciesSchema = z
  .record(z.string().regex(CURRENCY_CODE_REGEX), z.string().trim().min(1))
  .refine(
    (currencies) => Object.keys(currencies).length > 0,
    "Upstream currencies map must not be empty.",
  );

function roundConvertedAmount(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError("Converted currency amount overflowed finite numeric bounds.");
  }
  const rounded = Number(value.toFixed(6));
  return rounded === 0 ? 0 : rounded;
}

function normalizeUnitRate(rawRate: number, upstreamAmount: number): number {
  if (upstreamAmount === 1) {
    return rawRate;
  }
  const unitRate = Number((rawRate / upstreamAmount).toPrecision(12));
  if (!Number.isFinite(unitRate) || unitRate <= 0) {
    throw new RangeError("Computed unit exchange rate must be a finite positive number.");
  }
  return unitRate;
}

function getCurrencyName(
  currencies: Readonly<Record<string, string>> | undefined,
  code: string,
): string | undefined {
  if (currencies === undefined || !Object.prototype.hasOwnProperty.call(currencies, code)) {
    return undefined;
  }
  return currencies[code];
}

function buildRatesRequestPlan(input: ValidatedExchangeRatesInput): {
  url: string;
  ttlSeconds: number;
} {
  const endpoint = input.date ?? "latest";
  const url = new URL(`${FRANKFURTER_API_BASE_URL}/${endpoint}`);
  url.searchParams.set("base", input.base);

  const upstreamSymbols = input.symbols?.filter((code) => code !== input.base);
  if (upstreamSymbols !== undefined && upstreamSymbols.length > 0) {
    url.searchParams.set("symbols", upstreamSymbols.join(","));
  }

  return {
    url: url.toString(),
    ttlSeconds:
      input.date !== undefined
        ? FRANKFURTER_HISTORICAL_TTL_SECONDS
        : FRANKFURTER_LATEST_TTL_SECONDS,
  };
}

function buildNormalizedRates(options: {
  base: string;
  amount: number;
  requestedSymbols: readonly string[] | undefined;
  upstreamAmount: number;
  upstreamRates: Readonly<Record<string, number>>;
  currencies: Readonly<Record<string, string>> | undefined;
}): ExchangeRateEntry[] {
  const { base, amount, requestedSymbols, upstreamAmount, upstreamRates, currencies } = options;
  const targetCodes = requestedSymbols ?? Object.keys(upstreamRates).sort(compareCodeUnits);

  const entries: ExchangeRateEntry[] = [];
  for (const code of targetCodes) {
    let rate: number;
    if (code === base) {
      rate = 1;
    } else {
      const rawRate = Object.prototype.hasOwnProperty.call(upstreamRates, code)
        ? upstreamRates[code]
        : undefined;
      if (rawRate === undefined) {
        continue;
      }
      rate = normalizeUnitRate(rawRate, upstreamAmount);
    }

    const name = getCurrencyName(currencies, code);
    entries.push({
      code,
      ...(name !== undefined ? { name } : {}),
      rate,
      convertedAmount: roundConvertedAmount(rate * amount),
    });
  }

  return entries;
}

function buildNotFoundHint(
  base: string,
  symbols: readonly string[] | undefined,
  date: string | undefined,
  currencies: Readonly<Record<string, string>> | undefined,
): string | undefined {
  if (currencies !== undefined) {
    const requestedCodes = [...new Set([base, ...(symbols ?? [])])];
    const unsupported = requestedCodes
      .filter((code) => !Object.prototype.hasOwnProperty.call(currencies, code))
      .sort(compareCodeUnits);
    if (unsupported.length > 0) {
      return `Unsupported currency code(s): ${unsupported.join(", ")}. Frankfurter only publishes official European Central Bank (ECB) reference currencies (for example EUR, USD, CHF, GBP, JPY).`;
    }
  }
  if (date !== undefined) {
    return `No ECB reference rates were found for date ${date} with the requested currencies. Some ECB currencies were introduced after ${FRANKFURTER_MIN_DATE} or discontinued on certain dates.`;
  }
  return undefined;
}

export const exchangeRatesTool = defineTool({
  name: "eu_exchange_rates",
  pack: "business",
  title: "ECB Foreign-Exchange Reference Rates",
  description:
    "Look up latest or historical European Central Bank (ECB) foreign-exchange reference rates and convert currency amounts via Frankfurter (api.frankfurter.dev).",
  source: FRANKFURTER_SOURCE,
  inputSchema: exchangeRatesInputShape,
  validateInput: validatedExchangeRatesInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const plan = buildRatesRequestPlan(input);
    const currenciesUrl = `${FRANKFURTER_API_BASE_URL}/currencies`;

    const [ratesOutcome, currenciesOutcome] = await Promise.allSettled([
      ctx.http.fetchJson(plan.url, {
        schema: createFrankfurterRatesResponseSchema(input.base),
        ttlSeconds: plan.ttlSeconds,
      }),
      ctx.http.fetchJson(currenciesUrl, {
        schema: frankfurterCurrenciesSchema,
        ttlSeconds: FRANKFURTER_CURRENCIES_TTL_SECONDS,
      }),
    ]);

    const currencies =
      currenciesOutcome.status === "fulfilled" ? currenciesOutcome.value.data : undefined;

    if (ratesOutcome.status === "rejected") {
      if (ratesOutcome.reason instanceof UpstreamHttpError && ratesOutcome.reason.status === 404) {
        const hint = buildNotFoundHint(input.base, input.symbols, input.date, currencies);
        if (hint !== undefined) {
          return formatToolError(ratesOutcome.reason, {
            source: FRANKFURTER_SOURCE,
            maxResponseChars: ctx.config.maxResponseChars,
            hint,
          });
        }
      }
      throw ratesOutcome.reason;
    }

    const ratesResponse = ratesOutcome.value;
    const cached =
      ratesResponse.cached &&
      currenciesOutcome.status === "fulfilled" &&
      currenciesOutcome.value.cached;
    const retrievedAt = latestIsoTimestamp(
      ratesResponse.retrievedAt,
      currenciesOutcome.status === "fulfilled" ? currenciesOutcome.value.retrievedAt : undefined,
    );

    const rates = buildNormalizedRates({
      base: input.base,
      amount: input.amount,
      requestedSymbols: input.symbols,
      upstreamAmount: ratesResponse.data.amount,
      upstreamRates: ratesResponse.data.rates,
      currencies,
    });

    const baseName = getCurrencyName(currencies, input.base);
    const requestedDate = input.date ?? null;
    const effectiveDate = ratesResponse.data.date;
    const note =
      requestedDate !== null && effectiveDate !== requestedDate
        ? `ECB publishes reference rates on TARGET business days only; returned rates from the most recent prior ECB business day (${effectiveDate}) for requested date ${requestedDate}.`
        : undefined;

    return formatToolResult({
      source: FRANKFURTER_SOURCE,
      retrievedAt,
      cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        base: input.base,
        ...(baseName !== undefined ? { baseName } : {}),
        amount: input.amount,
        requestedDate,
        effectiveDate,
        ...(note !== undefined ? { note } : {}),
        count: rates.length,
        rates,
      } satisfies ExchangeRatesResponseData,
    });
  },
});
