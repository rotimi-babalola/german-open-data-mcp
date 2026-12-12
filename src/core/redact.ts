import { KEY_HEADERS } from "./config.js";

export const REDACTED = "[REDACTED]";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SENSITIVE_QUERY_PARAM_PATTERN =
  /(^|[?&\s"'`(]|%3[fF]|%26)((?:apikey|api(?:_|%5[fF])key|key)(?:=|%3[dD]))((?:(?!%26|%23)[^&#\s"'`,;)}])+)/gi;

const SENSITIVE_HEADER_NAMES = [
  "authorization",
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
  try {
    const serialized = JSON.stringify(value, (key, val: unknown) => {
      if (key.length > 0 && isSensitiveHeader(key)) {
        return REDACTED;
      }
      if (typeof val === "string") {
        return redactSecrets(val, extraSecrets);
      }
      return val;
    });
    return serialized ?? "null";
  } catch {
    return redactSecrets(String(value), extraSecrets);
  }
}
