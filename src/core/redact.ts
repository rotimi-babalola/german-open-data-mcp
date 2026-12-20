import { ZodError, type ZodIssue } from "zod";
import { KEY_HEADERS } from "./config.js";

export const REDACTED = "[REDACTED]";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SENSITIVE_QUERY_PARAM_NAMES = ["apikey", "api_key", "key"] as const;

const SENSITIVE_QUERY_PARAM_SET = new Set<string>(SENSITIVE_QUERY_PARAM_NAMES);

const SENSITIVE_QUERY_PARAM_PATTERN =
  /(^|[?&\s"'`(]|%3[fF]|%26)((?:apikey|api(?:_|%5[fF])key|key)(?:=|%3[dD]))((?:(?!%26|%23)[^&#\s"'`,;)}])+)/gi;

export function isSensitiveQueryParam(name: string): boolean {
  return SENSITIVE_QUERY_PARAM_SET.has(name.toLowerCase());
}

const SENSITIVE_HEADER_NAMES = [
  "authorization",
  "x-api-key",
  ...Object.values(KEY_HEADERS).map((name) => name.toLowerCase()),
] as const;

const SENSITIVE_HEADER_SET = new Set<string>(SENSITIVE_HEADER_NAMES);

const SENSITIVE_HEADER_ALTERNATION = SENSITIVE_HEADER_NAMES.map(escapeRegExp).join("|");

const SENSITIVE_HEADER_JSON_PATTERN = new RegExp(
  `("(?:${SENSITIVE_HEADER_ALTERNATION})"\\s*:\\s*")((?:\\\\.|[^"\\\\])*)(")`,
  "gi",
);

const SENSITIVE_HEADER_LINE_PATTERN = new RegExp(
  `(\\b(?:${SENSITIVE_HEADER_ALTERNATION})\\s*[:=]\\s*)([^\\r\\n}]+)`,
  "gi",
);

export function isSensitiveHeader(name: string): boolean {
  return SENSITIVE_HEADER_SET.has(name.toLowerCase());
}

function expandSecrets(extraSecrets: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const secret of extraSecrets) {
    if (secret.length === 0) {
      continue;
    }
    expanded.add(secret);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      expanded.add(encoded);
    }
  }
  return [...expanded].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string, extraSecrets?: readonly string[]): string {
  let result = text
    .replace(SENSITIVE_QUERY_PARAM_PATTERN, `$1$2${REDACTED}`)
    .replace(SENSITIVE_HEADER_JSON_PATTERN, `$1${REDACTED}$3`)
    .replace(SENSITIVE_HEADER_LINE_PATTERN, `$1${REDACTED}`);

  if (extraSecrets && extraSecrets.length > 0) {
    for (const secret of expandSecrets(extraSecrets)) {
      result = result.split(secret).join(REDACTED);
    }
  }

  return result;
}

export function redactHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    sanitized[key] = isSensitiveHeader(key) ? REDACTED : redactSecrets(value);
  }
  return sanitized;
}

export function serializeRedactedJson(value: unknown, extraSecrets?: readonly string[]): string {
  const redacted = redactUnknownValue(value, extraSecrets, new WeakSet<object>());
  try {
    const serialized = JSON.stringify(redacted, (_key, val: unknown) =>
      typeof val === "bigint" ? val.toString() : val,
    );
    return serialized ?? "null";
  } catch {
    return redactSecrets(String(value), extraSecrets);
  }
}

function redactUnknownValue(
  value: unknown,
  secrets: readonly string[] | undefined,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === "string") {
    return redactSecrets(value, secrets);
  }
  if (value instanceof ZodError) {
    return scrubZodError(value, secrets, seen);
  }
  if (value instanceof Date || value instanceof RegExp) {
    return value;
  }
  if (value instanceof URL) {
    return redactSecrets(value.href, secrets);
  }
  if (value instanceof Error) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      const sanitized: Record<string, unknown> = {
        name: redactSecrets(value.name, secrets),
        message: redactSecrets(value.message, secrets),
      };
      if ("cause" in value && value.cause !== undefined) {
        sanitized["cause"] = redactUnknownValue(value.cause, secrets, seen);
      }
      for (const [key, val] of Object.entries(value as unknown as Record<string, unknown>)) {
        const safeKey = redactSecrets(key, secrets);
        sanitized[safeKey] = isSensitiveHeader(key)
          ? REDACTED
          : redactUnknownValue(val, secrets, seen);
      }
      return sanitized;
    } finally {
      seen.delete(value);
    }
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      return value.map((item) => redactUnknownValue(item, secrets, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      const sanitized: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        const safeKey = redactSecrets(key, secrets);
        sanitized[safeKey] = isSensitiveHeader(key)
          ? REDACTED
          : redactUnknownValue(val, secrets, seen);
      }
      return sanitized;
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

export function redactRecord(
  record: Readonly<Record<string, unknown>>,
  extraSecrets?: readonly string[],
): Record<string, unknown> {
  return redactUnknownValue(record, extraSecrets, new WeakSet<object>()) as Record<string, unknown>;
}

function scrubZodIssue(
  issue: ZodIssue,
  secrets: readonly string[] | undefined,
  seen: WeakSet<object>,
): ZodIssue {
  const scrubbed: Record<string, unknown> = { code: issue.code };
  for (const [key, value] of Object.entries(issue as unknown as Record<string, unknown>)) {
    if (key === "code") {
      continue;
    }
    if (key === "path" && Array.isArray(value)) {
      scrubbed[key] = value.map((segment) =>
        typeof segment === "string" ? redactSecrets(segment, secrets) : segment,
      );
      continue;
    }
    scrubbed[key] = redactUnknownValue(value, secrets, seen);
  }
  return scrubbed as unknown as ZodIssue;
}

export function scrubZodError(
  error: ZodError,
  secrets?: readonly string[],
  seen: WeakSet<object> = new WeakSet<object>(),
): ZodError {
  if (seen.has(error)) {
    return new ZodError([]);
  }
  seen.add(error);
  return new ZodError(error.issues.map((issue) => scrubZodIssue(issue, secrets, seen)));
}
