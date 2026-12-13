import { redactSecrets } from "./redact.js";

export function normalizeRetryAfterSeconds(seconds: number): number {
  return Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : 1;
}

export interface ToolInputIssue {
  path: string;
  message: string;
}

export class ToolInputError extends Error {
  readonly issues: readonly ToolInputIssue[];

  constructor(message: string, issues: readonly ToolInputIssue[] = []) {
    super(message);
    this.name = "ToolInputError";
    this.issues = issues;
  }
}

export class RateLimitError extends Error {
  readonly host: string;
  readonly retryAfterSeconds: number;

  constructor(host: string, retryAfterSeconds: number, message?: string) {
    const wait = normalizeRetryAfterSeconds(retryAfterSeconds);
    super(message ?? `Rate limit reached for ${host}. Retry after ${wait}s.`);
    this.name = "RateLimitError";
    this.host = host;
    this.retryAfterSeconds = wait;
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
    this.url = options?.url !== undefined ? redactSecrets(options.url) : undefined;
    this.retryAfterSeconds =
      options?.retryAfterSeconds !== undefined && Number.isFinite(options.retryAfterSeconds)
        ? normalizeRetryAfterSeconds(options.retryAfterSeconds)
        : undefined;
  }
}

export type TimeoutErrorName = "TimeoutError" | "AbortError";

export function getTimeoutErrorName(error: unknown): TimeoutErrorName | undefined {
  if (error !== null && typeof error === "object") {
    const name = (error as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") {
      return name;
    }
  }
  return undefined;
}

export function isTimeoutError(error: unknown): boolean {
  return getTimeoutErrorName(error) !== undefined;
}

export function collectErrorMessages(error: unknown, depth = 0): string {
  if (depth > 3) {
    return "";
  }
  if (error instanceof Error) {
    const causeText =
      "cause" in error && error.cause !== undefined
        ? collectErrorMessages(error.cause, depth + 1)
        : "";
    if (!error.message) {
      return causeText;
    }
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
