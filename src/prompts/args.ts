import { z } from "zod";
import { isValidCalendarDate } from "../core/dates.js";
import { parseEuVatId } from "../packs/business-civic/index.js";
import {
  BUNDESLAND_CODES,
  resolveBundeslandCode,
  type BundeslandCode,
} from "../packs/geo-calendar/index.js";

export const MAX_PROMPT_TEXT_LENGTH = 120;

const ISO_4217_CURRENCY_REGEX = /^[A-Za-z]{3}$/;
const AUTOBAHN_TOKEN_REGEX = /^[aA]\s*([1-9]\d{0,2})$/;
const POSITIVE_DECIMAL_REGEX = /^\d+(?:\.\d+)?$/;

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

function createSingleLineTextSchema(fieldName: string, maxLength = MAX_PROMPT_TEXT_LENGTH) {
  return z
    .string({
      required_error: `${fieldName} is required.`,
      invalid_type_error: `${fieldName} must be a string.`,
    })
    .max(maxLength, `${fieldName} must be at most ${maxLength} characters.`)
    .refine(
      (value) => !hasControlCharacters(value),
      `${fieldName} must not contain control characters or newlines.`,
    )
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, `${fieldName} must not be empty or whitespace-only.`);
}

export function createPromptTextSchema(fieldName: string, description: string) {
  return createSingleLineTextSchema(fieldName).describe(description);
}

export function createOptionalPromptTextSchema(fieldName: string, description: string) {
  return createSingleLineTextSchema(fieldName).optional().describe(description);
}

export function createOptionalBundeslandSchema(description: string) {
  return createSingleLineTextSchema("state")
    .pipe(
      z.string().transform((value, ctx): BundeslandCode => {
        const normalized = resolveBundeslandCode(value);
        if (normalized === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Unrecognized German federal state "${value}". Use a 2-letter Bundesland code (${BUNDESLAND_CODES.join(", ")}) or its official German/English name.`,
          });
          return z.NEVER;
        }
        return normalized;
      }),
    )
    .optional()
    .describe(description);
}

export function createOptionalCurrencySchema(description: string) {
  return createSingleLineTextSchema("currency", 16)
    .pipe(
      z
        .string()
        .regex(
          ISO_4217_CURRENCY_REGEX,
          "currency must be a 3-letter ISO-4217 alphabetic code (e.g. 'USD', 'CHF', 'JPY', 'EUR').",
        )
        .transform((value) => value.toUpperCase()),
    )
    .optional()
    .describe(description);
}

export function createOptionalCalendarDateSchema(description: string) {
  return createSingleLineTextSchema("date", 24)
    .pipe(
      z
        .string()
        .refine(
          isValidCalendarDate,
          "date must be a valid calendar date in YYYY-MM-DD format (e.g. '2026-07-15').",
        ),
    )
    .optional()
    .describe(description);
}

export function createOptionalAutobahnenSchema(description: string) {
  return createSingleLineTextSchema("autobahnen")
    .pipe(
      z.string().transform((value, ctx): string[] => {
        const seen = new Set<string>();
        const normalized: string[] = [];

        for (const rawToken of value.split(",")) {
          const trimmed = rawToken.trim();
          if (trimmed.length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message:
                "autobahnen must not contain empty entries (use a comma-separated list like 'A9, A7').",
            });
            return z.NEVER;
          }

          const match = AUTOBAHN_TOKEN_REGEX.exec(trimmed);
          const digits = match?.[1];
          if (digits === undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Invalid Autobahn identifier "${trimmed}". Use German Autobahn road IDs in A1–A999 (e.g. 'A3', 'A9', 'A100').`,
            });
            return z.NEVER;
          }

          const roadId = `A${digits}`;
          if (!seen.has(roadId)) {
            seen.add(roadId);
            normalized.push(roadId);
          }
        }

        return normalized;
      }),
    )
    .optional()
    .describe(description);
}

export function createVatIdSchema(description: string) {
  return createSingleLineTextSchema("vatId", 48)
    .pipe(
      z.string().transform((value, ctx): string => {
        const parsed = parseEuVatId(value);
        if (!parsed.ok) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `${parsed.message} ${parsed.hint}`,
          });
          return z.NEVER;
        }
        return `${parsed.countryCode}${parsed.vatNumber}`;
      }),
    )
    .describe(description);
}

export function createOptionalAmountSchema(description: string) {
  return createSingleLineTextSchema("amount", 32)
    .pipe(
      z.string().transform((value, ctx): string => {
        if (!POSITIVE_DECIMAL_REGEX.test(value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              "amount must be a positive finite decimal string (e.g. '1500' or '2499.50') without signs, commas, or currency symbols.",
          });
          return z.NEVER;
        }

        const numeric = Number(value);
        if (!Number.isFinite(numeric) || numeric <= 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "amount must be a finite number strictly greater than zero.",
          });
          return z.NEVER;
        }

        return value.replace(/^0+(?=\d)/, "");
      }),
    )
    .optional()
    .describe(description);
}
