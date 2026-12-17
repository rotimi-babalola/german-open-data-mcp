import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ZodError } from "zod";
import { DEFAULT_MAX_RESPONSE_CHARS } from "./config.js";
import {
  RateLimitError,
  ToolInputError,
  UpstreamHttpError,
  collectErrorMessages,
  isTimeoutError,
  normalizeRetryAfterSeconds,
} from "./errors.js";
import { redactSecrets } from "./redact.js";

const TRUNCATION_HINT =
  "Response truncated to fit maxResponseChars. Narrow your query filters or pass a smaller limit.";
const TRUNCATED_SUFFIX = "...[truncated]";
const STRING_TRUNCATION_CAPS = [512, 200, 80, 32] as const;

export interface FormatToolResultOptions {
  source: string;
  data: unknown;
  retrievedAt?: string;
  cached?: boolean;
  maxResponseChars?: number;
  onTruncate?: (data: unknown) => void;
}

interface TruncatedPayload {
  source: string;
  retrievedAt: string;
  cached: boolean;
  truncated?: true;
  hint?: string;
  data: unknown;
}

interface ReachableArray {
  value: unknown[];
  size: number;
  set: (next: unknown[]) => void;
}

function resolveMaxChars(maxResponseChars: number | undefined): number {
  return maxResponseChars !== undefined && Number.isFinite(maxResponseChars) && maxResponseChars > 0
    ? Math.floor(maxResponseChars)
    : DEFAULT_MAX_RESPONSE_CHARS;
}

function cloneJsonValue(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? null : (JSON.parse(serialized) as unknown);
}

function findLargestTrimmableArray(root: { data: unknown }): ReachableArray | undefined {
  let largest: ReachableArray | undefined;

  const visit = (
    container: Record<string | number, unknown>,
    key: string | number,
    value: unknown,
  ): void => {
    if (Array.isArray(value)) {
      if (value.length > 1) {
        const size = JSON.stringify(value).length;
        if (!largest || size > largest.size) {
          const singleArray = Object.values(container).filter(Array.isArray).length === 1;
          const canSyncCount =
            !Array.isArray(container) &&
            typeof container["count"] === "number" &&
            container["count"] === value.length &&
            singleArray;
          const canSyncReturnedCount =
            !Array.isArray(container) &&
            typeof container["returnedCount"] === "number" &&
            container["returnedCount"] === value.length;
          largest = {
            value,
            size,
            set: (next: unknown[]) => {
              container[key] = next;
              if (canSyncCount) {
                container["count"] = next.length;
              }
              if (canSyncReturnedCount) {
                container["returnedCount"] = next.length;
              }
            },
          };
        }
        return;
      }
      if (value.length === 1) {
        visit(value as unknown as Record<string | number, unknown>, 0, value[0]);
      }
      return;
    }

    if (value !== null && typeof value === "object") {
      const record = value as Record<string | number, unknown>;
      for (const [childKey, childValue] of Object.entries(record)) {
        visit(record, childKey, childValue);
      }
    }
  };

  visit(root as unknown as Record<string | number, unknown>, "data", root.data);
  return largest;
}

function truncateString(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  if (maxLength <= TRUNCATED_SUFFIX.length) {
    return value.slice(0, Math.max(0, maxLength));
  }
  return `${value.slice(0, maxLength - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`;
}

function truncateStringsDeep(value: unknown, maxStringLength: number): unknown {
  if (typeof value === "string") {
    return truncateString(value, maxStringLength);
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

function serialize(payload: unknown, pretty: boolean): string {
  return pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
}

function fitWithinBudget(
  base: TruncatedPayload,
  maxChars: number,
  onTruncate?: (data: unknown) => void,
): string {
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

  // Pass 1: trim the largest currently reachable array (>1 items) via binary search
  while (true) {
    const target = findLargestTrimmableArray(working);
    if (!target) {
      break;
    }

    target.set([]);
    if (serialize(working, true).length > maxChars) {
      continue;
    }

    let low = 0;
    let high = target.value.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      target.set(target.value.slice(0, mid));
      if (serialize(working, true).length <= maxChars) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    target.set(target.value.slice(0, low));
    onTruncate?.(working.data);
    const reconciled = serialize(working, true);
    if (reconciled.length <= maxChars) {
      return reconciled;
    }
    if (low > 0) {
      target.set(target.value.slice(0, low - 1));
      onTruncate?.(working.data);
      const shrunk = serialize(working, true);
      if (shrunk.length <= maxChars) {
        return shrunk;
      }
    }
    break;
  }

  // Pass 2: trim long strings from the post-Pass-1 snapshot so caps never double-suffix
  const beforeStringTrim = working.data;
  for (const cap of STRING_TRUNCATION_CAPS) {
    working.data = truncateStringsDeep(beforeStringTrim, cap);
    const candidate = serialize(working, true);
    if (candidate.length <= maxChars) {
      return candidate;
    }
  }

  // Pass 3: try compact JSON before dropping data, then degrade declaratively
  const fallbacks: Array<() => string> = [
    () => serialize({ ...working, data: beforeStringTrim }, false),
    () => serialize(working, false),
    () => serialize({ ...working, data: null }, true),
    () => serialize({ ...working, data: null }, false),
    () => serialize({ ...working, hint: "Truncated; narrow filters.", data: null }, false),
    () =>
      JSON.stringify({
        source: base.source,
        retrievedAt: base.retrievedAt,
        cached: base.cached,
        truncated: true,
      }),
    () => JSON.stringify({ source: base.source, truncated: true }),
  ];

  for (const build of fallbacks) {
    const candidate = build();
    if (candidate.length <= maxChars) {
      return candidate;
    }
  }

  return JSON.stringify({ truncated: true });
}

export function formatToolResult(options: FormatToolResultOptions): CallToolResult {
  const maxChars = resolveMaxChars(options.maxResponseChars);

  const payload: TruncatedPayload = {
    source: options.source,
    retrievedAt: options.retrievedAt ?? new Date().toISOString(),
    cached: options.cached ?? false,
    data: options.data,
  };

  return {
    content: [{ type: "text", text: fitWithinBudget(payload, maxChars, options.onTruncate) }],
  };
}

export interface FormatToolErrorOptions {
  source?: string;
  retrievedAt?: string;
  secrets?: readonly string[];
  context?: "input" | "upstream";
  hint?: string;
  maxResponseChars?: number;
}

export interface StructuredToolError {
  code: string;
  message: string;
  hint: string;
  status?: number;
  host?: string;
  retryAfterSeconds?: number;
  issues?: Array<{ path: string; message: string }>;
}

interface ErrorEnvelope {
  source?: string;
  retrievedAt: string;
  error: StructuredToolError;
}

function buildHttpErrorHint(
  status: number,
  retryAfterSeconds?: number,
): { code: string; hint: string } {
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

function fitErrorWithinBudget(payload: ErrorEnvelope, maxChars: number): string {
  const initial = serialize(payload, true);
  if (initial.length <= maxChars) {
    return initial;
  }

  const trimmed: ErrorEnvelope = {
    ...payload,
    error: { ...payload.error },
  };

  for (const cap of [2000, 512, 200, 80]) {
    trimmed.error.message = truncateString(payload.error.message, cap);
    if (payload.error.issues) {
      trimmed.error.issues = payload.error.issues.map((issue) => ({
        path: truncateString(issue.path, 64),
        message: truncateString(issue.message, cap),
      }));
    }
    const candidate = serialize(trimmed, true);
    if (candidate.length <= maxChars) {
      return candidate;
    }
  }

  const fallbacks: Array<() => string> = [
    () => serialize(trimmed, false),
    () => serialize({ ...trimmed, error: { ...trimmed.error, issues: undefined } }, false),
    () =>
      JSON.stringify({
        retrievedAt: payload.retrievedAt,
        error: {
          code: payload.error.code,
          message: truncateString(payload.error.message, 80),
        },
      }),
    () => JSON.stringify({ error: { code: payload.error.code } }),
  ];

  for (const build of fallbacks) {
    const candidate = build();
    if (candidate.length <= maxChars) {
      return candidate;
    }
  }

  return JSON.stringify({ error: { code: payload.error.code } });
}

export function classifyToolError(
  error: unknown,
  options: Pick<FormatToolErrorOptions, "secrets" | "context"> = {},
): StructuredToolError {
  const sanitize = (text: string): string => redactSecrets(text, options.secrets);

  if (error instanceof RateLimitError) {
    const wait = normalizeRetryAfterSeconds(error.retryAfterSeconds);
    const safeHost = sanitize(error.host);
    return {
      code: "RATE_LIMITED",
      message: sanitize(collectErrorMessages(error)),
      hint: `Fair-use rate limit active${safeHost ? ` for ${safeHost}` : ""}. Wait ${wait}s before retrying.`,
      retryAfterSeconds: wait,
      ...(safeHost ? { host: safeHost } : {}),
    };
  }
  if (error instanceof ToolInputError) {
    return {
      code: "INVALID_INPUT",
      message: sanitize(error.message || "Tool input validation failed."),
      hint: "Check the reported input fields against the tool schema and retry.",
      ...(error.issues.length > 0
        ? {
            issues: error.issues.slice(0, 10).map((issue) => ({
              path: issue.path || "(root)",
              message: sanitize(issue.message),
            })),
          }
        : {}),
    };
  }
  if (error instanceof ZodError) {
    const isInput = options.context === "input";
    return {
      code: isInput ? "INVALID_INPUT" : "UPSTREAM_SCHEMA_ERROR",
      message: isInput
        ? "Tool input validation failed."
        : "Upstream API payload did not match the expected schema.",
      hint: isInput
        ? "Check the reported input fields against the tool schema and retry."
        : "Upstream response shape changed unexpectedly. Retry later or narrow the query.",
      issues: error.issues.slice(0, 10).map((issue) => ({
        path: issue.path.join(".") || "(root)",
        message: sanitize(issue.message),
      })),
    };
  }
  if (isTimeoutError(error)) {
    return {
      code: "UPSTREAM_TIMEOUT",
      message: sanitize(collectErrorMessages(error) || "Upstream request timed out."),
      hint: "The upstream public API did not respond before the timeout. Retry or narrow your query.",
    };
  }
  if (error instanceof UpstreamHttpError) {
    const { code, hint } = buildHttpErrorHint(error.status, error.retryAfterSeconds);
    return {
      code,
      status: error.status,
      message: sanitize(collectErrorMessages(error) || `Upstream HTTP ${error.status}`),
      hint,
      ...(error.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
    };
  }
  return {
    code: "TOOL_EXECUTION_ERROR",
    message: sanitize(collectErrorMessages(error) || "Unexpected tool error."),
    hint: "Retry the request or adjust parameters. If the issue persists, check upstream availability.",
  };
}

export function formatToolError(
  error: unknown,
  options: FormatToolErrorOptions = {},
): CallToolResult {
  const retrievedAt = options.retrievedAt ?? new Date().toISOString();
  const maxChars = resolveMaxChars(options.maxResponseChars);
  const sanitize = (text: string): string => redactSecrets(text, options.secrets);
  const structured = classifyToolError(error, options);
  if (options.hint !== undefined) {
    structured.hint = sanitize(options.hint);
  }

  const payload: ErrorEnvelope = {
    ...(options.source ? { source: sanitize(options.source) } : {}),
    retrievedAt,
    error: structured,
  };

  return {
    isError: true,
    content: [{ type: "text", text: fitErrorWithinBudget(payload, maxChars) }],
  };
}
