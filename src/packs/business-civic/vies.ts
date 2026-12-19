import { z } from "zod";
import { ToolInputError, UpstreamHttpError } from "../../core/errors.js";
import { formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool } from "../../core/registry.js";

export const VIES_SOURCE = "ec.europa.eu/taxation_customs/vies";
export const VIES_ENDPOINT_URL =
  "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number";
export const VIES_TTL_SECONDS = 900;

export const EU_VIES_COUNTRY_CODES = [
  "AT",
  "BE",
  "BG",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "EL",
  "ES",
  "FI",
  "FR",
  "HR",
  "HU",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SE",
  "SI",
  "SK",
  "XI",
] as const;

export type EuViesCountryCode = (typeof EU_VIES_COUNTRY_CODES)[number];

const EU_VIES_COUNTRY_CODE_SET: ReadonlySet<string> = new Set<string>(EU_VIES_COUNTRY_CODES);
const VAT_SEPARATORS_REGEX = /[\s\-\u2013\u2014.]+/g;
const LEADING_ASCII_PREFIX_REGEX = /^[A-Za-z]{2}/;
const VAT_NUMBER_BODY_REGEX = /^[A-Za-z0-9+*]{2,15}$/;

type ParsedVatIdResult =
  | {
      ok: true;
      countryCode: EuViesCountryCode;
      vatNumber: string;
    }
  | {
      ok: false;
      message: string;
      hint: string;
    };

function parseEuVatId(rawVatId: string): ParsedVatIdResult {
  const compact = rawVatId.trim().replace(VAT_SEPARATORS_REGEX, "");
  if (compact.length === 0) {
    return {
      ok: false,
      message: "vatId must not be empty.",
      hint: "Provide an EU VAT ID starting with a 2-letter EU VIES country prefix followed by the VAT number (for example 'DE123456789' or 'AT U18522105').",
    };
  }

  if (!LEADING_ASCII_PREFIX_REGEX.test(compact)) {
    return {
      ok: false,
      message: "vatId must start with a 2-letter EU VIES country prefix.",
      hint: "Prefix the VAT number with a 2-letter EU VIES country code such as 'DE', 'AT', 'NL', 'EL' (Greece), or 'XI' (Northern Ireland).",
    };
  }

  const countryCode = compact.slice(0, 2).toUpperCase();
  const rawBody = compact.slice(2);

  if (countryCode === "GR") {
    return {
      ok: false,
      message: "Country prefix 'GR' is not valid in EU VIES; Greece uses 'EL'.",
      hint: "Replace prefix 'GR' with 'EL' for Greek VAT numbers in EU VIES (for example 'EL094014201').",
    };
  }

  if (countryCode === "GB") {
    return {
      ok: false,
      message:
        "Country prefix 'GB' is not supported in EU VIES because Great Britain left EU VIES after Brexit; Northern Ireland businesses use 'XI'.",
      hint: "Use prefix 'XI' for Northern Ireland businesses trading under the Windsor Framework, or use UK HMRC VAT checking for Great Britain ('GB') numbers.",
    };
  }

  if (!EU_VIES_COUNTRY_CODE_SET.has(countryCode)) {
    return {
      ok: false,
      message: `Country prefix '${countryCode}' is not a supported EU VIES jurisdiction.`,
      hint: "eu_check_vat only supports the 27 EU Member States (using 'EL' for Greece) plus Northern Ireland ('XI').",
    };
  }

  if (rawBody.length === 0) {
    return {
      ok: false,
      message: `vatId '${countryCode}' is missing the VAT number after the country prefix.`,
      hint: `Provide the VAT number body after '${countryCode}' (for example '${countryCode}123456789').`,
    };
  }

  if (!VAT_NUMBER_BODY_REGEX.test(rawBody)) {
    return {
      ok: false,
      message: `Invalid VAT number body for country '${countryCode}'.`,
      hint: "After stripping spaces, dashes, and dots, the VAT number body must be 2–15 characters using only ASCII letters, digits, '+', or '*'.",
    };
  }

  return {
    ok: true,
    countryCode: countryCode as EuViesCountryCode,
    vatNumber: rawBody.toUpperCase(),
  };
}

export interface CheckVatResponseData {
  countryCode: EuViesCountryCode;
  vatNumber: string;
  valid: boolean;
  requestDate: string;
  requestIdentifier: string;
  traderName?: string;
  traderAddress?: string;
  note?: string;
}

const checkVatInputShape = {
  vatId: z
    .string()
    .describe(
      "European VAT identification number including 2-letter EU VIES country prefix (e.g. 'DE123456789', 'DE 123 456 789', 'AT U18522105', 'NL 123456789B01', 'EL 094014201', 'XI 123456789').",
    ),
};

const viesErrorWrapperItemSchema = z.object({
  error: z.string().trim().nullish(),
  message: z.string().trim().nullish(),
});

const viesErrorEnvelopeSchema = z.object({
  actionSucceed: z.literal(false),
  errorWrappers: z.array(viesErrorWrapperItemSchema).nullish(),
});

function extractViesUserError(userError: string | null | undefined): string | undefined {
  const normalized = userError?.trim().toUpperCase();
  if (
    normalized !== undefined &&
    normalized.length > 0 &&
    normalized !== "VALID" &&
    normalized !== "INVALID"
  ) {
    return normalized;
  }
  return undefined;
}

const viesRawCheckPayloadSchema = z.object({
  actionSucceed: z.literal(true).optional(),
  valid: z.boolean().optional(),
  isValid: z.boolean().optional(),
  countryCode: z.string().nullish(),
  vatNumber: z.string().nullish(),
  originalVatNumber: z.string().nullish(),
  requestDate: z.string().trim().min(1).optional(),
  requestIdentifier: z.string().nullish(),
  userError: z.string().nullish(),
  name: z.string().nullish(),
  address: z.string().nullish(),
  viesApproximate: z.unknown().optional(),
});

function mapViesErrorCodeToHttpStatus(errorCode: string): number {
  switch (errorCode) {
    case "MS_MAX_CONCURRENT_REQ":
    case "GLOBAL_MAX_CONCURRENT_REQ":
      return 429;
    case "MS_UNAVAILABLE":
    case "SERVICE_UNAVAILABLE":
    case "TIMEOUT":
      return 503;
    case "INVALID_INPUT":
    case "INVALID_REQUESTER_INFO":
      return 400;
    default:
      return 502;
  }
}

function buildViesUpstreamError(rawCode: string | null | undefined, detail?: string | null) {
  const normalizedCode =
    rawCode !== null && rawCode !== undefined && rawCode.length > 0
      ? rawCode.toUpperCase()
      : "VIES_ACTION_FAILED";
  const status = mapViesErrorCodeToHttpStatus(normalizedCode);
  const message =
    detail !== null && detail !== undefined && detail.length > 0
      ? `EU VIES error ${normalizedCode}: ${detail}`
      : `EU VIES error ${normalizedCode}`;
  return new UpstreamHttpError(status, message, { url: VIES_ENDPOINT_URL });
}

const viesCheckResponseSchema = z
  .union([viesErrorEnvelopeSchema, viesRawCheckPayloadSchema])
  .transform((payload, ctx) => {
    if (payload.actionSucceed === false) {
      const primaryWrapper = payload.errorWrappers?.find(
        (item) => Boolean(item.error) || Boolean(item.message),
      );
      throw buildViesUpstreamError(primaryWrapper?.error, primaryWrapper?.message);
    }

    const viesUserError = extractViesUserError(payload.userError);
    if (viesUserError !== undefined) {
      throw buildViesUpstreamError(viesUserError);
    }

    if (
      payload.valid !== undefined &&
      payload.isValid !== undefined &&
      payload.valid !== payload.isValid
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["valid"],
        message: "Conflicting 'valid' and 'isValid' boolean values in EU VIES response.",
      });
      return z.NEVER;
    }

    const valid = payload.valid ?? payload.isValid;
    if (valid === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["valid"],
        message: "Expected boolean 'valid' or 'isValid' field in EU VIES response.",
      });
      return z.NEVER;
    }

    if (payload.requestDate === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["requestDate"],
        message: "Expected non-empty 'requestDate' string in EU VIES response.",
      });
      return z.NEVER;
    }

    return {
      valid,
      requestDate: payload.requestDate,
      requestIdentifier: payload.requestIdentifier?.trim() ?? "",
      name: payload.name,
      address: payload.address,
    };
  });

function normalizeTraderName(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const cleaned = raw.replace(/\s+/g, " ").trim();
  return cleaned.length > 0 && cleaned !== "---" ? cleaned : undefined;
}

function normalizeTraderAddress(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter((line) => line.length > 0 && line !== "---");
  return lines.length > 0 ? lines.join(", ") : undefined;
}

function buildPrivacyNote(
  countryCode: EuViesCountryCode,
  valid: boolean,
  traderName: string | undefined,
  traderAddress: string | undefined,
): string | undefined {
  if (!valid || (traderName !== undefined && traderAddress !== undefined)) {
    return undefined;
  }

  if (traderName === undefined && traderAddress === undefined) {
    if (countryCode === "DE") {
      return "Germany (DE) does not disclose company name or address via public EU VIES lookups for privacy reasons, even when the VAT ID is valid.";
    }
    return `Member State ${countryCode} omitted trader name and address details in EU VIES for privacy or national policy reasons, even though the VAT ID is valid.`;
  }

  const omittedField = traderName === undefined ? "trader name" : "trader address";
  return `Member State ${countryCode} omitted the ${omittedField} in EU VIES for privacy or national policy reasons, even though the VAT ID is valid.`;
}

export const checkVatTool = defineTool({
  name: "eu_check_vat",
  pack: "business",
  title: "EU VIES VAT Number Validation",
  description:
    "Validate European Union and Northern Ireland (XI) VAT identification numbers against the European Commission VIES REST API.",
  source: VIES_SOURCE,
  inputSchema: checkVatInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    const parsed = parseEuVatId(input.vatId);
    if (!parsed.ok) {
      return formatToolError(
        new ToolInputError(parsed.message, [{ path: "vatId", message: parsed.message }]),
        {
          source: VIES_SOURCE,
          hint: parsed.hint,
          maxResponseChars: ctx.config.maxResponseChars,
        },
      );
    }

    const { countryCode, vatNumber } = parsed;

    const response = await ctx.http.fetchJson(VIES_ENDPOINT_URL, {
      method: "POST",
      body: { countryCode, vatNumber },
      ttlSeconds: VIES_TTL_SECONDS,
      cacheKey: `vies:check:${countryCode}:${vatNumber}`,
      schema: viesCheckResponseSchema,
    });

    const traderName = response.data.valid ? normalizeTraderName(response.data.name) : undefined;
    const traderAddress = response.data.valid
      ? normalizeTraderAddress(response.data.address)
      : undefined;
    const note = buildPrivacyNote(countryCode, response.data.valid, traderName, traderAddress);

    return formatToolResult({
      source: VIES_SOURCE,
      retrievedAt: response.retrievedAt,
      cached: response.cached,
      maxResponseChars: ctx.config.maxResponseChars,
      data: {
        countryCode,
        vatNumber,
        valid: response.data.valid,
        requestDate: response.data.requestDate,
        requestIdentifier: response.data.requestIdentifier,
        ...(traderName !== undefined ? { traderName } : {}),
        ...(traderAddress !== undefined ? { traderAddress } : {}),
        ...(note !== undefined ? { note } : {}),
      } satisfies CheckVatResponseData,
    });
  },
});
