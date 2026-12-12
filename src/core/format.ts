import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ZodError } from "zod";
import { DEFAULT_MAX_RESPONSE_CHARS, KEY_HEADERS } from "./config.js";

const REDACTED = "[REDACTED]";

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
  `("(?:${SENSITIVE_HEADER_ALTERNATION})"\\s*:\\s*")([^"]*)(")`,
  "gi",
);

const SENSITIVE_HEADER_LINE_PATTERN = new RegExp(
  `(\\b(?:${SENSITIVE_HEADER_ALTERNATION})\\s*[:=]\\s*)([^\\r\\n}]+)`,
  "gi",
);

const TRUNCATION_HINT =
  "Response truncated to fit maxResponseChars. Narrow your query filters or pass a smaller limit.";

export class RateLimitError extends Error {
  readonly host: string;
  readonly retryAfterSeconds: number;

  constructor(host: string, retryAfterSeconds: number, message?: string) {
    super(
      message ??
        `Rate limit reached for ${host}. Retry after ${Math.max(1, Math.ceil(retryAfterSeconds))}s.`,
    );
    this.name = "RateLimitError";
    this.host = host;
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

export class UpstreamHttpError extends Error {
  readonly status: number;
  readonly url?: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    message: string,
    options?: { url?: string; retryAfterSeconds?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "UpstreamHttpError";
    this.status = status;
    this.url = options?.url;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export function redactSecrets(text: string, extraSecrets?: readonly string[]): string {
  let result = text
    .replace(SENSITIVE_QUERY_PARAM_PATTERN, `$1$2${REDACTED}`)
    .replace(SENSITIVE_HEADER_JSON_PATTERN, `$1${REDACTED}$3`)
    .replace(SENSITIVE_HEADER_LINE_PATTERN, `$1${REDACTED}`);

  if (extraSecrets) {
    for (const secret of extraSecrets) {
      if (secret.length > 0) {
        result = result.split(secret).join(REDACTED);
      }
    }
  }

  return result;
}

export function redactHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    sanitized[key] = SENSITIVE_HEADER_SET.has(key.toLowerCase()) ? REDACTED : redactSecrets(value);
  }
  return sanitized;
}

export interface FormatToolResultOptions {
  source: string;
  data: unknown;
  retrievedAt?: string;
  cached?: boolean;
  maxResponseChars?: number;
}

interface TruncatedPayload {
  source: string;
  retrievedAt: string;
  cached: boolean;
  truncated?: true;
  hint?: string;
  data: unknown;
}

function cloneJsonValue(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? null : (JSON.parse(serialized) as unknown);
}

interface ArraySlot {
  get: () => unknown[];
  set: (next: unknown[]) => void;
}

function collectArraySlots(root: { data: unknown }): ArraySlot[] {
  const slots: ArraySlot[] = [];

  const visit = (
    container: Record<string, unknown> | unknown[],
    key: string | number,
    value: unknown,
  ): void => {
    if (Array.isArray(value)) {
      slots.push({
        get: () => (container as Record<string | number, unknown>)[key] as unknown[],
        set: (next: unknown[]) => {
          (container as Record<string | number, unknown>)[key] = next;
        },
      });
      for (let idx = 0; idx < value.length; idx += 1) {
        visit(value, idx, value[idx]);
      }
      return;
    }

    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      for (const [childKey, childValue] of Object.entries(record)) {
        visit(record, childKey, childValue);
      }
    }
  };

  visit(root as unknown as Record<string, unknown>, "data", root.data);
  return slots;
}

function truncateStringsDeep(value: unknown, maxStringLength: number): unknown {
  if (typeof value === "string") {
    if (value.length <= maxStringLength) {
      return value;
    }
    const suffix = "...[truncated]";
    const keep = Math.max(0, maxStringLength - suffix.length);
    return `${value.slice(0, keep)}${suffix}`;
  }
  if (Array.isArray(value)) {
    return value.map((item) => truncateStringsDeep(item, maxStringLength));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = truncateStringsDeep(v, maxStringLength);
    }
    return out;
  }
  return value;
}

function serialize(payload: TruncatedPayload, pretty: boolean): string {
  return pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
}

function fitWithinBudget(base: TruncatedPayload, maxChars: number): string {
  const initial = serialize(base, true);
  if (initial.length <= maxChars) {
    return initial;
  }

  const working: TruncatedPayload = {
    source: base.source,
    retrievedAt: base.retrievedAt,
    cached: base.cached,
    truncated: true,
    hint: TRUNCATION_HINT,
    data: cloneJsonValue(base.data),
  };

  // Pass 1: progressively trim arrays (largest serialized array first) via binary search
  const arraySlots = collectArraySlots(working);
  arraySlots.sort((a, b) => JSON.stringify(b.get()).length - JSON.stringify(a.get()).length);

  for (const slot of arraySlots) {
    const current = slot.get();
    if (current.length === 0) {
      continue;
    }

    slot.set([]);
    if (serialize(working, true).length > maxChars) {
      continue;
    }

    let low = 0;
    let high = current.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      slot.set(current.slice(0, mid));
      if (serialize(working, true).length <= maxChars) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    slot.set(current.slice(0, low));

    const fitted = serialize(working, true);
    if (fitted.length <= maxChars) {
      return fitted;
    }
  }

  let candidate = serialize(working, true);
  if (candidate.length <= maxChars) {
    return candidate;
  }

  // Pass 2: trim long strings inside `data`
  for (const cap of [512, 200, 80, 32]) {
    working.data = truncateStringsDeep(working.data, cap);
    candidate = serialize(working, true);
    if (candidate.length <= maxChars) {
      return candidate;
    }
  }

  // Pass 3: drop bulky `data` payload while preserving attribution & truncation flag
  working.data = null;
  candidate = serialize(working, true);
  if (candidate.length <= maxChars) {
    return candidate;
  }

  // Pass 4: compact JSON for very tight budgets
  candidate = serialize(working, false);
  if (candidate.length <= maxChars) {
    return candidate;
  }

  working.hint = "Truncated; narrow filters.";
  candidate = serialize(working, false);
  if (candidate.length <= maxChars) {
    return candidate;
  }

  const minimalAttributed = JSON.stringify({
    source: base.source,
    retrievedAt: base.retrievedAt,
    cached: base.cached,
    truncated: true,
  });
  if (minimalAttributed.length <= maxChars) {
    return minimalAttributed;
  }

  const minimal = JSON.stringify({ source: base.source, truncated: true });
  return minimal.length <= maxChars ? minimal : JSON.stringify({ truncated: true });
}

export function formatToolResult(options: FormatToolResultOptions): CallToolResult {
  const maxChars =
    options.maxResponseChars !== undefined && options.maxResponseChars > 0
      ? options.maxResponseChars
      : DEFAULT_MAX_RESPONSE_CHARS;

  const payload: TruncatedPayload = {
    source: options.source,
    retrievedAt: options.retrievedAt ?? new Date().toISOString(),
    cached: options.cached ?? false,
    data: options.data,
  };

  const text = fitWithinBudget(payload, maxChars);

  return {
    content: [{ type: "text", text }],
  };
}

export interface FormatToolErrorOptions {
  source?: string;
  retrievedAt?: string;
  secrets?: readonly string[];
  context?: "input" | "upstream";
}

interface StructuredToolError {
  code: string;
  message: string;
  hint: string;
  status?: number;
  host?: string;
  retryAfterSeconds?: number;
  issues?: Array<{ path: string; message: string }>;
}

function collectErrorMessages(error: unknown, depth = 0): string {
  if (depth > 3) {
    return "";
  }
  if (error instanceof Error) {
    const causeText =
      "cause" in error && error.cause !== undefined
        ? collectErrorMessages(error.cause, depth + 1)
        : "";
    return causeText ? `${error.message} (cause: ${causeText})` : error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error !== null && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string") {
      return msg;
    }
  }
  return String(error);
}

function isRateLimitShape(
  error: unknown,
): error is { name: string; retryAfterSeconds: number; host?: string; message?: string } {
  if (error instanceof RateLimitError) {
    return true;
  }
  if (error !== null && typeof error === "object") {
    const candidate = error as Record<string, unknown>;
    return (
      candidate["name"] === "RateLimitError" && typeof candidate["retryAfterSeconds"] === "number"
    );
  }
  return false;
}

function isUpstreamHttpShape(
  error: unknown,
): error is { status: number; retryAfterSeconds?: number; message?: string } {
  if (error instanceof UpstreamHttpError) {
    return true;
  }
  if (error !== null && typeof error === "object") {
    const candidate = error as Record<string, unknown>;
    return (
      typeof candidate["status"] === "number" &&
      candidate["status"] >= 400 &&
      candidate["status"] <= 599
    );
  }
  return false;
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof Error || (error !== null && typeof error === "object")) {
    const name = (error as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") {
      return true;
    }
  }
  return false;
}

function buildHttpErrorHint(
  status: number,
  retryAfterSeconds?: number,
): {
  code: string;
  hint: string;
} {
  if (status === 401 || status === 403) {
    return {
      code: "UPSTREAM_AUTH_ERROR",
      hint: "Upstream rejected credentials or access. Verify your personal API key header or environment variable.",
    };
  }
  if (status === 429) {
    return {
      code: "UPSTREAM_RATE_LIMITED",
      hint:
        retryAfterSeconds !== undefined
          ? `Upstream rate limit reached. Wait ${retryAfterSeconds}s before retrying.`
          : "Upstream rate limit reached. Wait briefly before retrying.",
    };
  }
  if (status >= 400 && status < 500) {
    return {
      code: "UPSTREAM_CLIENT_ERROR",
      hint: "Upstream rejected the request parameters or resource was not found. Check your query filters.",
    };
  }
  return {
    code: "UPSTREAM_SERVER_ERROR",
    hint: "Upstream public API is temporarily unavailable. Retry shortly.",
  };
}

export function formatToolError(
  error: unknown,
  options: FormatToolErrorOptions = {},
): CallToolResult {
  const retrievedAt = options.retrievedAt ?? new Date().toISOString();
  const sanitize = (text: string): string => redactSecrets(text, options.secrets);

  let structured: StructuredToolError;

  if (isRateLimitShape(error)) {
    const wait = Math.max(1, Math.ceil(error.retryAfterSeconds));
    structured = {
      code: "RATE_LIMITED",
      message: sanitize(collectErrorMessages(error)),
      hint: `Fair-use rate limit active${error.host ? ` for ${error.host}` : ""}. Wait ${wait}s before retrying.`,
      retryAfterSeconds: wait,
      ...(error.host ? { host: error.host } : {}),
    };
  } else if (error instanceof ZodError) {
    const isInput = options.context === "input";
    structured = {
      code: isInput ? "INVALID_INPUT" : "UPSTREAM_SCHEMA_ERROR",
      message: sanitize(
        isInput
          ? "Tool input validation failed."
          : "Upstream API payload did not match the expected schema.",
      ),
      hint: isInput
        ? "Check the reported input fields against the tool schema and retry."
        : "Upstream response shape changed unexpectedly. Retry later or narrow the query.",
      issues: error.issues.slice(0, 10).map((issue) => ({
        path: issue.path.join(".") || "(root)",
        message: sanitize(issue.message),
      })),
    };
  } else if (isTimeoutError(error)) {
    structured = {
      code: "UPSTREAM_TIMEOUT",
      message: sanitize(collectErrorMessages(error) || "Upstream request timed out."),
      hint: "The upstream public API did not respond before the timeout. Retry or narrow your query.",
    };
  } else if (isUpstreamHttpShape(error)) {
    const { code, hint } = buildHttpErrorHint(error.status, error.retryAfterSeconds);
    structured = {
      code,
      status: error.status,
      message: sanitize(collectErrorMessages(error) || `Upstream HTTP ${error.status}`),
      hint,
      ...(error.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
    };
  } else {
    structured = {
      code: "TOOL_EXECUTION_ERROR",
      message: sanitize(collectErrorMessages(error) || "Unexpected tool error."),
      hint: "Retry the request or adjust parameters. If the issue persists, check upstream availability.",
    };
  }

  const payload = {
    ...(options.source ? { source: options.source } : {}),
    retrievedAt,
    error: structured,
  };

  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}
