import { collectErrorMessages } from "../src/core/errors.js";
import { DEFAULT_VERSION } from "../src/core/http.js";
import { REDACTED, redactSecrets } from "../src/core/redact.js";

export const EXPECTED_HEALTHZ_STATUS = "ok";
export const EXPECTED_HEALTHZ_RUNTIME = "cloudflare-workers";
export const EXPECTED_DEFAULT_TOOL_COUNT = 16;
export const EXPECTED_SERVER_NAME = "german-open-data-mcp";
export const FORBIDDEN_KEYED_TOOLS = [
  "de_fuel_prices",
  "de_bundestag_bills",
  "de_lobbyregister",
] as const;

export const DEFAULT_MAX_ATTEMPTS = 4;
export const DEFAULT_RETRY_DELAY_MS = 2_000;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 2_147_483_647;
export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_ACCEPT_HEADER = "application/json, text/event-stream";

const FORBIDDEN_KEYED_TOOL_SET = new Set<string>(FORBIDDEN_KEYED_TOOLS);
const MAX_DIAGNOSTIC_DETAIL_CHARS = 300;
const URL_USERINFO_PATTERN = /(:\/\/)[^/\s?#]+@/g;

export type SmokeCheckName = "config" | "url" | "healthz" | "initialize" | "tools/list";
export type SmokeFetch = (input: string, init?: RequestInit) => Promise<Response>;
export type SmokeSleep = (ms: number) => Promise<void>;

export interface VerifyWorkerSmokeOptions {
  fetch?: SmokeFetch;
  sleep?: SmokeSleep;
  maxAttempts?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
}

export interface SmokeFailureDetails {
  check: SmokeCheckName;
  reason: string;
  httpStatus?: number;
  url?: string;
  attempts?: number;
}

export interface WorkerSmokeResult {
  baseUrl: string;
  healthz: {
    status: typeof EXPECTED_HEALTHZ_STATUS;
    runtime: typeof EXPECTED_HEALTHZ_RUNTIME;
    defaultTools: number;
    version?: string;
    attempts: number;
  };
  initialize: {
    serverName: string;
    serverVersion?: string;
    protocolVersion?: string;
    attempts: number;
  };
  toolsList: {
    toolCount: number;
    toolNames: string[];
    attempts: number;
  };
}

type ValidationOutcome<T> = { ok: true; value: T } | { ok: false; reason: string };
type CheckAttempt<T> =
  | { ok: true; value: T }
  | { ok: false; failure: Omit<SmokeFailureDetails, "attempts">; retryable: boolean };

const ok = <T>(value: T): ValidationOutcome<T> => ({ ok: true, value });
const invalid = (reason: string): ValidationOutcome<never> => ({ ok: false, reason });

function sanitizeText(value: string): string {
  const redacted = redactSecrets(value)
    .replace(URL_USERINFO_PATTERN, `$1${REDACTED}@`)
    .replace(/\s+/g, " ")
    .trim();
  return redacted.length <= MAX_DIAGNOSTIC_DETAIL_CHARS
    ? redacted
    : `${redacted.slice(0, MAX_DIAGNOSTIC_DETAIL_CHARS - 3)}...`;
}

function sanitizeUrlForDiagnostics(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    return redactSecrets(parsed.href);
  } catch {
    return sanitizeText(rawUrl);
  }
}

function extractErrorMessage(error: unknown): string {
  const collected = collectErrorMessages(error);
  if (error instanceof Error && error.name && error.name !== "Error") {
    return sanitizeText(collected ? `${error.name}: ${collected}` : error.name);
  }
  return sanitizeText(collected || String(error));
}

export class WorkerSmokeError extends Error {
  readonly check: SmokeCheckName;
  readonly reason: string;
  readonly httpStatus: number | undefined;
  readonly url: string | undefined;
  readonly attempts: number | undefined;

  constructor(details: SmokeFailureDetails) {
    const safeReason = sanitizeText(details.reason);
    const safeUrl = details.url !== undefined ? sanitizeUrlForDiagnostics(details.url) : undefined;
    const summaryParts = [
      `[${details.check}]`,
      ...(details.httpStatus !== undefined ? [`HTTP ${details.httpStatus}`] : []),
      safeReason,
      ...(details.attempts !== undefined && details.attempts > 1
        ? [`(after ${details.attempts} attempts)`]
        : []),
    ];
    super(summaryParts.join(" "));
    this.name = "WorkerSmokeError";
    this.check = details.check;
    this.reason = safeReason;
    this.httpStatus = details.httpStatus;
    this.url = safeUrl;
    this.attempts = details.attempts;
  }
}

const defaultSleep: SmokeSleep = (ms) =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isJsonContentType = (contentType: string | null): boolean =>
  contentType !== null && /\bapplication\/(?:[a-z0-9.+-]+\+)?json\b/i.test(contentType);

const assertCheck = (condition: boolean, check: "url" | "config", reason: string): void => {
  if (!condition) {
    throw new WorkerSmokeError({ check, reason });
  }
};

export interface NormalizeWorkerBaseUrlOptions {
  requireHttps?: boolean;
}

function hasForbiddenUrlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f || value[index] === "\\") {
      return true;
    }
  }
  return /\s/.test(value);
}

export function normalizeWorkerBaseUrl(
  rawUrl: string,
  options: NormalizeWorkerBaseUrlOptions = {},
): string {
  const { requireHttps = false } = options;
  const expectedProtocols = requireHttps ? "https://" : "http:// or https://";
  const trimmed = rawUrl.trim();
  assertCheck(trimmed.length > 0, "url", "Worker base URL must not be empty.");
  assertCheck(
    !hasForbiddenUrlChars(trimmed),
    "url",
    `Invalid Worker base URL. Expected a valid ${expectedProtocols} URL without whitespace, backslashes, or control characters.`,
  );

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    const detail =
      trimmed.includes("@") || trimmed.includes("?")
        ? "Invalid Worker base URL."
        : `Invalid Worker base URL: "${sanitizeText(trimmed)}".`;
    throw new WorkerSmokeError({
      check: "url",
      reason: `${detail} Expected a valid ${expectedProtocols} URL.`,
    });
  }

  assertCheck(
    requireHttps
      ? parsed.protocol === "https:"
      : parsed.protocol === "http:" || parsed.protocol === "https:",
    "url",
    `Unsupported URL protocol "${parsed.protocol}". Expected ${expectedProtocols}.`,
  );

  const lower = trimmed.toLowerCase();
  const schemePrefix = `${parsed.protocol}//`;
  assertCheck(
    lower.startsWith(schemePrefix) &&
      !lower.startsWith(`${schemePrefix}/`) &&
      parsed.hostname.length > 0,
    "url",
    `Invalid Worker base URL. Expected a valid ${expectedProtocols} host.`,
  );
  assertCheck(
    parsed.username.length === 0 && parsed.password.length === 0,
    "url",
    "Worker base URL must not contain embedded credentials.",
  );
  assertCheck(
    parsed.search.length === 0 && parsed.hash.length === 0,
    "url",
    "Worker base URL must not contain query parameters or hash fragments.",
  );

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

interface ResolvedSmokeOptions {
  fetchFn: SmokeFetch;
  sleepFn: SmokeSleep;
  maxAttempts: number;
  retryDelayMs: number;
  timeoutMs: number;
}

function resolveOptions(options: VerifyWorkerSmokeOptions): ResolvedSmokeOptions {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  assertCheck(
    Number.isInteger(maxAttempts) && maxAttempts >= 1,
    "config",
    `maxAttempts must be an integer >= 1, received ${String(maxAttempts)}.`,
  );
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  assertCheck(
    Number.isFinite(retryDelayMs) && retryDelayMs >= 0 && retryDelayMs <= MAX_TIMEOUT_MS,
    "config",
    `retryDelayMs must be a finite number between 0 and ${MAX_TIMEOUT_MS}, received ${String(retryDelayMs)}.`,
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  assertCheck(
    Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS,
    "config",
    `timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}, received ${String(timeoutMs)}.`,
  );

  return {
    fetchFn: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    sleepFn: options.sleep ?? defaultSleep,
    maxAttempts,
    retryDelayMs,
    timeoutMs,
  };
}

async function cancelBodyQuietly(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort connection cleanup
  }
}

async function executeSingleJsonCheck<T>(
  check: Exclude<SmokeCheckName, "config" | "url">,
  url: string,
  init: Omit<RequestInit, "signal">,
  options: ResolvedSmokeOptions,
  validate: (payload: unknown) => ValidationOutcome<T>,
): Promise<CheckAttempt<T>> {
  const failAttempt = (
    reason: string,
    retryable: boolean,
    httpStatus?: number,
  ): CheckAttempt<T> => ({
    ok: false,
    failure: { check, url, reason, ...(httpStatus !== undefined ? { httpStatus } : {}) },
    retryable,
  });

  let response: Response;
  try {
    response = await options.fetchFn(url, {
      ...init,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error: unknown) {
    return failAttempt(`Network or timeout error: ${extractErrorMessage(error)}`, true);
  }

  if (response.status !== 200) {
    await cancelBodyQuietly(response);
    return failAttempt(
      `Expected HTTP 200, received HTTP ${response.status}.`,
      response.status >= 500 && response.status <= 599,
      response.status,
    );
  }

  const contentType = response.headers.get("content-type");
  if (!isJsonContentType(contentType)) {
    await cancelBodyQuietly(response);
    const label = contentType === null ? "none" : `"${sanitizeText(contentType)}"`;
    return failAttempt(`Expected JSON content-type, received ${label}.`, false, response.status);
  }

  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error: unknown) {
    return failAttempt(
      `Failed while reading response body: ${extractErrorMessage(error)}`,
      true,
      response.status,
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return failAttempt("Response body is not valid JSON.", false, response.status);
  }

  const validation = validate(payload);
  return validation.ok
    ? { ok: true, value: validation.value }
    : failAttempt(validation.reason, false, response.status);
}

async function fetchJsonWithRetry<T>(
  check: Exclude<SmokeCheckName, "config" | "url">,
  url: string,
  init: Omit<RequestInit, "signal">,
  options: ResolvedSmokeOptions,
  validate: (payload: unknown) => ValidationOutcome<T>,
): Promise<{ value: T; attempts: number }> {
  for (let attempt = 1; ; attempt += 1) {
    const outcome = await executeSingleJsonCheck(check, url, init, options, validate);
    if (outcome.ok) {
      return { value: outcome.value, attempts: attempt };
    }
    if (!outcome.retryable || attempt >= options.maxAttempts) {
      throw new WorkerSmokeError({ ...outcome.failure, attempts: attempt });
    }
    await options.sleepFn(options.retryDelayMs);
  }
}

function validateHealthzPayload(
  payload: unknown,
): ValidationOutcome<Omit<WorkerSmokeResult["healthz"], "attempts">> {
  if (!isPlainRecord(payload)) {
    return invalid("Expected /healthz payload to be a JSON object.");
  }
  if (payload.status !== EXPECTED_HEALTHZ_STATUS) {
    return invalid(
      `Expected status === "${EXPECTED_HEALTHZ_STATUS}", received ${JSON.stringify(payload.status)}.`,
    );
  }
  if (payload.runtime !== EXPECTED_HEALTHZ_RUNTIME) {
    return invalid(
      `Expected runtime === "${EXPECTED_HEALTHZ_RUNTIME}", received ${JSON.stringify(payload.runtime)}.`,
    );
  }
  if (payload.defaultTools !== EXPECTED_DEFAULT_TOOL_COUNT) {
    return invalid(
      `Expected defaultTools === ${EXPECTED_DEFAULT_TOOL_COUNT}, received ${JSON.stringify(payload.defaultTools)}.`,
    );
  }
  return ok({
    status: EXPECTED_HEALTHZ_STATUS,
    runtime: EXPECTED_HEALTHZ_RUNTIME,
    defaultTools: EXPECTED_DEFAULT_TOOL_COUNT,
    ...(typeof payload.version === "string" ? { version: payload.version } : {}),
  });
}

function validateJsonRpcEnvelope(
  payload: unknown,
  expectedId: number,
): ValidationOutcome<Record<string, unknown>> {
  if (!isPlainRecord(payload)) {
    return invalid("Expected JSON-RPC response payload to be a JSON object.");
  }
  if (payload.error !== undefined) {
    const rpcError = isPlainRecord(payload.error) ? payload.error : {};
    const codePart = rpcError.code !== undefined ? `code ${String(rpcError.code)}` : "unknown code";
    const msgPart =
      typeof rpcError.message === "string" ? rpcError.message : JSON.stringify(payload.error);
    return invalid(`JSON-RPC error (${codePart}): ${sanitizeText(msgPart)}`);
  }
  if (payload.jsonrpc !== "2.0") {
    return invalid(`Expected jsonrpc === "2.0", received ${JSON.stringify(payload.jsonrpc)}.`);
  }
  if (payload.id !== expectedId) {
    return invalid(
      `Expected JSON-RPC id === ${expectedId}, received ${JSON.stringify(payload.id)}.`,
    );
  }
  return isPlainRecord(payload.result)
    ? ok(payload.result)
    : invalid("Expected JSON-RPC result to be a JSON object.");
}

function validateInitializePayload(
  payload: unknown,
  expectedId: number,
): ValidationOutcome<Omit<WorkerSmokeResult["initialize"], "attempts">> {
  const envelope = validateJsonRpcEnvelope(payload, expectedId);
  if (!envelope.ok) return envelope;

  const result = envelope.value;
  if (!isPlainRecord(result.serverInfo)) {
    return invalid("Missing result.serverInfo object in initialize response.");
  }
  if (result.serverInfo.name !== EXPECTED_SERVER_NAME) {
    return invalid(
      `Expected result.serverInfo.name === "${EXPECTED_SERVER_NAME}", received ${JSON.stringify(result.serverInfo.name)}.`,
    );
  }
  if (!isPlainRecord(result.capabilities) || !isPlainRecord(result.capabilities.tools)) {
    return invalid("Expected result.capabilities.tools to be defined in initialize response.");
  }
  return ok({
    serverName: EXPECTED_SERVER_NAME,
    ...(typeof result.serverInfo.version === "string"
      ? { serverVersion: result.serverInfo.version }
      : {}),
    ...(typeof result.protocolVersion === "string"
      ? { protocolVersion: result.protocolVersion }
      : {}),
  });
}

function validateToolsListPayload(
  payload: unknown,
  expectedId: number,
): ValidationOutcome<Omit<WorkerSmokeResult["toolsList"], "attempts">> {
  const envelope = validateJsonRpcEnvelope(payload, expectedId);
  if (!envelope.ok) return envelope;

  const { tools } = envelope.value;
  if (!Array.isArray(tools)) {
    return invalid("Expected result.tools to be an array.");
  }

  const toolNames: string[] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (let index = 0; index < tools.length; index += 1) {
    const entry: unknown = tools[index];
    if (!isPlainRecord(entry) || typeof entry.name !== "string" || entry.name.trim().length === 0) {
      return invalid(`Expected result.tools[${index}].name to be a non-empty string.`);
    }
    if (seen.has(entry.name)) duplicates.add(entry.name);
    seen.add(entry.name);
    toolNames.push(entry.name);
  }

  const leakedKeyedTools = toolNames.filter((name) => FORBIDDEN_KEYED_TOOL_SET.has(name));
  if (leakedKeyedTools.length > 0) {
    return invalid(
      `Keyed tool(s) must not be exposed on unauthenticated tools/list: ${leakedKeyedTools.join(", ")} (received ${toolNames.length} tools).`,
    );
  }
  if (duplicates.size > 0) {
    return invalid(`Duplicate tool name(s) in tools/list: ${[...duplicates].join(", ")}.`);
  }
  if (toolNames.length !== EXPECTED_DEFAULT_TOOL_COUNT) {
    return invalid(
      `Expected strictly ${EXPECTED_DEFAULT_TOOL_COUNT} tools in unauthenticated tools/list, received ${toolNames.length}.`,
    );
  }

  return ok({ toolCount: toolNames.length, toolNames });
}

export async function verifyWorkerSmoke(
  rawBaseUrl: string,
  options: VerifyWorkerSmokeOptions = {},
): Promise<WorkerSmokeResult> {
  const baseUrl = normalizeWorkerBaseUrl(rawBaseUrl);
  const resolved = resolveOptions(options);
  const mcpUrl = `${baseUrl}/mcp`;
  const mcpHeaders = { "Content-Type": "application/json", Accept: MCP_ACCEPT_HEADER };

  const healthz = await fetchJsonWithRetry(
    "healthz",
    `${baseUrl}/healthz`,
    { method: "GET", headers: { Accept: "application/json" } },
    resolved,
    validateHealthzPayload,
  );

  const initialize = await fetchJsonWithRetry(
    "initialize",
    mcpUrl,
    {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "german-open-data-mcp-smoke-verifier", version: DEFAULT_VERSION },
        },
      }),
    },
    resolved,
    (payload) => validateInitializePayload(payload, 1),
  );

  const toolsList = await fetchJsonWithRetry(
    "tools/list",
    mcpUrl,
    {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    },
    resolved,
    (payload) => validateToolsListPayload(payload, 2),
  );

  return {
    baseUrl,
    healthz: { ...healthz.value, attempts: healthz.attempts },
    initialize: { ...initialize.value, attempts: initialize.attempts },
    toolsList: { ...toolsList.value, attempts: toolsList.attempts },
  };
}

export function formatSmokeSuccess(result: WorkerSmokeResult): string {
  const versionNote =
    result.healthz.version !== undefined ? `, version=${result.healthz.version}` : "";
  return [
    `PASS Worker live smoke checks succeeded for ${result.baseUrl}`,
    `  - GET /healthz: status=${result.healthz.status}, runtime=${result.healthz.runtime}, defaultTools=${result.healthz.defaultTools}${versionNote} (attempts=${result.healthz.attempts})`,
    `  - POST /mcp initialize: server=${result.initialize.serverName} (attempts=${result.initialize.attempts})`,
    `  - POST /mcp tools/list: ${result.toolsList.toolCount} zero-key tools verified, 0 keyed tools exposed (attempts=${result.toolsList.attempts})`,
  ].join("\n");
}

export function formatSmokeError(error: unknown): string {
  if (error instanceof WorkerSmokeError) {
    return [
      "FAIL Worker live smoke check failed",
      `  check: ${error.check}`,
      ...(error.url !== undefined ? [`  url: ${error.url}`] : []),
      ...(error.httpStatus !== undefined ? [`  httpStatus: ${error.httpStatus}`] : []),
      ...(error.attempts !== undefined ? [`  attempts: ${error.attempts}`] : []),
      `  reason: ${error.reason}`,
    ].join("\n");
  }
  return ["FAIL Worker live smoke check failed", `  reason: ${extractErrorMessage(error)}`].join(
    "\n",
  );
}
