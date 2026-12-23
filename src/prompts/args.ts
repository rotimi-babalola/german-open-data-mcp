import { z } from "zod";
import {
  BUNDESLAND_CODES,
  resolveBundeslandCodeFromName,
  type BundeslandCode,
} from "../packs/geo-calendar/bundesland.js";

export const MAX_PROMPT_TEXT_LENGTH = 120;

const ISO_4217_CURRENCY_REGEX = /^[A-Za-z]{3}$/;

const BUNDESLAND_CODE_SET: ReadonlySet<string> = new Set<string>(BUNDESLAND_CODES);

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

export function normalizeBundeslandInput(raw: string): BundeslandCode | undefined {
  if (hasControlCharacters(raw)) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const upper = trimmed.toUpperCase();
  if (BUNDESLAND_CODE_SET.has(upper)) {
    return upper as BundeslandCode;
  }
  return resolveBundeslandCodeFromName(trimmed);
}

export function createOptionalBundeslandSchema(description: string) {
  return createSingleLineTextSchema("state")
    .transform((value, ctx): BundeslandCode => {
      const normalized = normalizeBundeslandInput(value);
      if (normalized === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unrecognized German federal state "${value}". Use a 2-letter Bundesland code (${BUNDESLAND_CODES.join(", ")}) or its official German/English name.`,
        });
        return z.NEVER;
      }
      return normalized;
    })
    .optional()
    .describe(description);
}

export function createOptionalCurrencySchema(description: string) {
  return createSingleLineTextSchema("currency", 16)
    .refine(
      (value) => ISO_4217_CURRENCY_REGEX.test(value),
      "currency must be a 3-letter ISO-4217 alphabetic code (e.g. 'USD', 'CHF', 'JPY', 'EUR').",
    )
    .transform((value) => value.toUpperCase())
    .optional()
    .describe(description);
}
