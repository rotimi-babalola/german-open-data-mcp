import { redactSecrets } from "../src/core/redact.js";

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
export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_ACCEPT_HEADER = "application/json, text/event-stream";

const FORBIDDEN_KEYED_TOOL_SET = new Set<string>(FORBIDDEN_KEYED_TOOLS);
const MAX_DIAGNOSTIC_DETAIL_CHARS = 300;

export type SmokeCheckName = "config" | "url" | "healthz" | "initialize" | "tools/list";

export interface SmokeFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type SmokeFetch = (input: string | URL, init?: SmokeFetchInit) => Promise<Response>;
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
  retryable?: boolean;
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

function sanitizeText(value: string): string {
  const redacted = redactSecrets(value).replace(/\s+/g, " ").trim();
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

export class WorkerSmokeError extends Error {
  readonly check: SmokeCheckName;
  readonly reason: string;
  readonly httpStatus: number | undefined;
  readonly url: string | undefined;
  readonly attempts: number | undefined;
  readonly retryable: boolean;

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
    this.retryable = details.retryable ?? false;
  }
}

function fail(
  check: SmokeCheckName,
  reason: string,
  extra?: Omit<SmokeFailureDetails, "check" | "reason">,
): WorkerSmokeError {
  return new WorkerSmokeError({ check, reason, ...extra });
}

function defaultSleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonContentType(contentType: string | null): boolean {
  return contentType !== null && /\bapplication\/(?:[a-z0-9.+-]+\+)?json\b/i.test(contentType);
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const prefix = error.name && error.name !== "Error" ? `${error.name}: ` : "";
    return sanitizeText(`${prefix}${error.message}`);
  }
  return sanitizeText(String(error));
}

export function normalizeWorkerBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw fail("url", "Worker base URL must not be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw fail(
      "url",
      `Invalid Worker base URL: "${sanitizeText(trimmed)}". Expected an http:// or https:// URL.`,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw fail(
      "url",
      `Unsupported URL protocol "${parsed.protocol}". Expected http:// or https://.`,
    );
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw fail("url", "Worker base URL must not contain embedded credentials.");
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw fail("url", "Worker base URL must not contain query parameters or hash fragments.");
  }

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
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw fail("config", `maxAttempts must be an integer >= 1, received ${String(maxAttempts)}.`);
  }
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) {
    throw fail(
      "config",
      `retryDelayMs must be a finite number >= 0, received ${String(retryDelayMs)}.`,
    );
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw fail("config", `timeoutMs must be a finite number > 0, received ${String(timeoutMs)}.`);
  }

  return {
    fetchFn: options.fetch ?? ((input, init) => globalThis.fetch(input, init as RequestInit)),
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
  init: Omit<SmokeFetchInit, "signal">,
  options: ResolvedSmokeOptions,
  validate: (payload: unknown) => T,
): Promise<T> {
  let response: Response;
  try {
    response = await options.fetchFn(url, {
      ...init,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error: unknown) {
    throw fail(check, `Network or timeout error: ${extractErrorMessage(error)}`, {
      url,
      retryable: true,
    });
  }

  if (response.status !== 200) {
    await cancelBodyQuietly(response);
    throw fail(check, `Expected HTTP 200, received HTTP ${response.status}.`, {
      url,
      httpStatus: response.status,
      retryable: response.status >= 500 && response.status <= 599,
    });
  }

  const contentType = response.headers.get("content-type");
  if (!isJsonContentType(contentType)) {
    await cancelBodyQuietly(response);
    const label = contentType === null ? "none" : `"${sanitizeText(contentType)}"`;
    throw fail(check, `Expected JSON content-type, received ${label}.`, {
      url,
      httpStatus: response.status,
      retryable: false,
    });
  }

  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error: unknown) {
    throw fail(check, `Failed while reading response body: ${extractErrorMessage(error)}`, {
      url,
      httpStatus: response.status,
      retryable: true,
    });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw fail(check, "Response body is not valid JSON.", {
      url,
      httpStatus: response.status,
      retryable: false,
    });
  }

  try {
    return validate(payload);
  } catch (error: unknown) {
    if (error instanceof WorkerSmokeError) {
      throw fail(error.check, error.reason, {
        httpStatus: error.httpStatus ?? response.status,
        url: error.url ?? url,
        retryable: false,
      });
    }
    throw error;
  }
}

async function fetchJsonWithRetry<T>(
  check: Exclude<SmokeCheckName, "config" | "url">,
  url: string,
  init: Omit<SmokeFetchInit, "signal">,
  options: ResolvedSmokeOptions,
  validate: (payload: unknown) => T,
): Promise<{ value: T; attempts: number }> {
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    try {
      return {
        value: await executeSingleJsonCheck(check, url, init, options, validate),
        attempts: attempt,
      };
    } catch (error: unknown) {
      const smokeError =
        error instanceof WorkerSmokeError
          ? error
          : fail(check, `Request failed: ${extractErrorMessage(error)}`, { url, retryable: true });

      if (!smokeError.retryable || attempt >= options.maxAttempts) {
        throw fail(smokeError.check, smokeError.reason, {
          ...(smokeError.httpStatus !== undefined ? { httpStatus: smokeError.httpStatus } : {}),
          url: smokeError.url ?? url,
          attempts: attempt,
          retryable: smokeError.retryable,
        });
      }
      await options.sleepFn(options.retryDelayMs);
    }
  }

  /* c8 ignore next -- unreachable because loop either returns or throws on final attempt */
  throw fail(check, "Smoke check exhausted all retry attempts.", { url });
}

function validateHealthzPayload(payload: unknown): Omit<WorkerSmokeResult["healthz"], "attempts"> {
  if (!isPlainRecord(payload)) {
    throw fail("healthz", "Expected /healthz payload to be a JSON object.");
  }
  if (payload.status !== EXPECTED_HEALTHZ_STATUS) {
    throw fail(
      "healthz",
      `Expected status === "${EXPECTED_HEALTHZ_STATUS}", received ${JSON.stringify(payload.status)}.`,
    );
  }
  if (payload.runtime !== EXPECTED_HEALTHZ_RUNTIME) {
    throw fail(
      "healthz",
      `Expected runtime === "${EXPECTED_HEALTHZ_RUNTIME}", received ${JSON.stringify(payload.runtime)}.`,
    );
  }
  if (payload.defaultTools !== EXPECTED_DEFAULT_TOOL_COUNT) {
    throw fail(
      "healthz",
      `Expected defaultTools === ${EXPECTED_DEFAULT_TOOL_COUNT}, received ${JSON.stringify(payload.defaultTools)}.`,
    );
  }
  return {
    status: EXPECTED_HEALTHZ_STATUS,
    runtime: EXPECTED_HEALTHZ_RUNTIME,
    defaultTools: EXPECTED_DEFAULT_TOOL_COUNT,
    ...(typeof payload.version === "string" ? { version: payload.version } : {}),
  };
}

function validateJsonRpcEnvelope(
  check: "initialize" | "tools/list",
  payload: unknown,
  expectedId: number,
): Record<string, unknown> {
  if (!isPlainRecord(payload)) {
    throw fail(check, "Expected JSON-RPC response payload to be a JSON object.");
  }
  if (payload.error !== undefined) {
    const rpcError = isPlainRecord(payload.error) ? payload.error : {};
    const codePart = rpcError.code !== undefined ? `code ${String(rpcError.code)}` : "unknown code";
    const msgPart =
      typeof rpcError.message === "string"
        ? sanitizeText(rpcError.message)
        : sanitizeText(JSON.stringify(payload.error));
    throw fail(check, `JSON-RPC error (${codePart}): ${msgPart}`);
  }
  if (payload.jsonrpc !== "2.0") {
    throw fail(check, `Expected jsonrpc === "2.0", received ${JSON.stringify(payload.jsonrpc)}.`);
  }
  if (payload.id !== expectedId) {
    throw fail(
      check,
      `Expected JSON-RPC id === ${expectedId}, received ${JSON.stringify(payload.id)}.`,
    );
  }
  if (!isPlainRecord(payload.result)) {
    throw fail(check, "Expected JSON-RPC result to be a JSON object.");
  }
  return payload.result;
}

function validateInitializePayload(
  payload: unknown,
  expectedId: number,
): Omit<WorkerSmokeResult["initialize"], "attempts"> {
  const result = validateJsonRpcEnvelope("initialize", payload, expectedId);
  if (!isPlainRecord(result.serverInfo)) {
    throw fail("initialize", "Missing result.serverInfo object in initialize response.");
  }
  if (result.serverInfo.name !== EXPECTED_SERVER_NAME) {
    throw fail(
      "initialize",
      `Expected result.serverInfo.name === "${EXPECTED_SERVER_NAME}", received ${JSON.stringify(result.serverInfo.name)}.`,
    );
  }
  if (!isPlainRecord(result.capabilities) || !isPlainRecord(result.capabilities.tools)) {
    throw fail(
      "initialize",
      "Expected result.capabilities.tools to be defined in initialize response.",
    );
  }
  return {
    serverName: EXPECTED_SERVER_NAME,
    ...(typeof result.serverInfo.version === "string"
      ? { serverVersion: result.serverInfo.version }
      : {}),
    ...(typeof result.protocolVersion === "string"
      ? { protocolVersion: result.protocolVersion }
      : {}),
  };
}

function validateToolsListPayload(
  payload: unknown,
  expectedId: number,
): Omit<WorkerSmokeResult["toolsList"], "attempts"> {
  const result = validateJsonRpcEnvelope("tools/list", payload, expectedId);
  if (!Array.isArray(result.tools)) {
    throw fail("tools/list", "Expected result.tools to be an array.");
  }

  const toolNames: string[] = [];
  for (let index = 0; index < result.tools.length; index += 1) {
    const entry: unknown = result.tools[index];
    if (!isPlainRecord(entry) || typeof entry.name !== "string" || entry.name.trim().length === 0) {
      throw fail("tools/list", `Expected result.tools[${index}].name to be a non-empty string.`);
    }
    toolNames.push(entry.name);
  }

  const leakedKeyedTools = toolNames.filter((name) => FORBIDDEN_KEYED_TOOL_SET.has(name));
  if (leakedKeyedTools.length > 0) {
    throw fail(
      "tools/list",
      `Keyed tool(s) must not be exposed on unauthenticated tools/list: ${leakedKeyedTools.join(", ")} (received ${toolNames.length} tools).`,
    );
  }

  if (toolNames.length !== EXPECTED_DEFAULT_TOOL_COUNT) {
    throw fail(
      "tools/list",
      `Expected strictly ${EXPECTED_DEFAULT_TOOL_COUNT} tools in unauthenticated tools/list, received ${toolNames.length}.`,
    );
  }

  return { toolCount: toolNames.length, toolNames };
}

export async function verifyWorkerSmoke(
  rawBaseUrl: string,
  options: VerifyWorkerSmokeOptions = {},
): Promise<WorkerSmokeResult> {
  const baseUrl = normalizeWorkerBaseUrl(rawBaseUrl);
  const resolved = resolveOptions(options);
  const mcpUrl = `${baseUrl}/mcp`;
  const mcpHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: MCP_ACCEPT_HEADER,
  };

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
          clientInfo: { name: "german-open-data-mcp-smoke-verifier", version: "0.1.0" },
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
