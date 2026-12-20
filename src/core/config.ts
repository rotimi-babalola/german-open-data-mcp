export const ALL_PACK_NAMES = ["geo", "weather", "mobility", "business", "civic", "keyed"] as const;

export type PackName = (typeof ALL_PACK_NAMES)[number];

export type TransportKind = "stdio" | "http";

export const KEY_SLOTS = ["tankerkoenig", "bundestagDip", "lobbyregister"] as const;

export type ApiKeySlot = (typeof KEY_SLOTS)[number];

export type ApiKeysConfig = Partial<Record<ApiKeySlot, string>>;

export interface ServerConfig {
  transport: TransportKind;
  port: number;
  host: string;
  enabledPacks: Set<PackName>;
  requestTimeoutMs: number;
  maxResponseChars: number;
  keys: ApiKeysConfig;
}

export const DEFAULT_PORT = 3333;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
export const DEFAULT_MAX_RESPONSE_CHARS = 16000;

export const KEY_HEADERS: Readonly<Record<ApiKeySlot, string>> = {
  tankerkoenig: "X-Tankerkoenig-Api-Key",
  bundestagDip: "X-Bundestag-Dip-Api-Key",
  lobbyregister: "X-Lobbyregister-Api-Key",
};

export const KEY_ENV_VARS: Readonly<Record<ApiKeySlot, string>> = {
  tankerkoenig: "TANKERKOENIG_API_KEY",
  bundestagDip: "BUNDESTAG_DIP_API_KEY",
  lobbyregister: "LOBBYREGISTER_API_KEY",
};

export const PACKS_HEADER = "X-Mcp-Packs";

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export type HeadersInput =
  | { get(name: string): string | null }
  | Readonly<Record<string, string | readonly string[] | undefined>>;

export interface ResolveRequestConfigInput {
  baseConfig?: Partial<ServerConfig>;
  baseEnv?: EnvRecord;
  headers?: HeadersInput;
  url?: URL | string;
}

const VALID_PACK_SET = new Set<string>(ALL_PACK_NAMES);

const KEY_HEADER_LOWER_SET = new Set<string>(
  Object.values(KEY_HEADERS).map((name) => name.toLowerCase()),
);

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRawHeader(headers: HeadersInput | undefined, targetName: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  if (typeof (headers as { get?: unknown }).get === "function") {
    const value = (headers as { get(name: string): string | null }).get(targetName);
    return value === null ? undefined : value;
  }
  const lowerTarget = targetName.toLowerCase();
  for (const [key, rawValue] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerTarget) {
      continue;
    }
    if (Array.isArray(rawValue)) {
      return rawValue.join(",");
    }
    return typeof rawValue === "string" ? rawValue : undefined;
  }
  return undefined;
}

function readHeader(headers: HeadersInput | undefined, targetName: string): string | undefined {
  return normalizeOptionalString(readRawHeader(headers, targetName));
}

function readQueryParam(url: URL | string | undefined, param: string): string | undefined {
  if (!url) {
    return undefined;
  }
  let parsed: URL;
  if (url instanceof URL) {
    parsed = url;
  } else {
    try {
      parsed = new URL(url, "http://localhost");
    } catch {
      throw new ConfigValidationError(`Invalid request URL: "${url}"`);
    }
  }
  const values = parsed.searchParams.getAll(param);
  return values.length === 0 ? undefined : values.join(",");
}

export function collectHeaderSecrets(headers: HeadersInput | undefined): string[] {
  if (!headers) {
    return [];
  }
  const secrets = new Set<string>();
  const addSecret = (raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      secrets.add(raw);
      secrets.add(trimmed);
    }
  };

  if (typeof (headers as { get?: unknown }).get === "function") {
    const getter = headers as { get(name: string): string | null };
    for (const headerName of Object.values(KEY_HEADERS)) {
      const raw = getter.get(headerName);
      if (raw !== null) {
        addSecret(raw);
      }
    }
    return [...secrets];
  }

  for (const [key, rawValue] of Object.entries(headers)) {
    if (!KEY_HEADER_LOWER_SET.has(key.toLowerCase())) {
      continue;
    }
    if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        if (typeof item === "string") {
          addSecret(item);
        }
      }
      if (rawValue.length > 1) {
        addSecret(rawValue.join(","));
      }
    } else if (typeof rawValue === "string") {
      addSecret(rawValue);
    }
  }
  return [...secrets];
}

export function parsePacksList(raw: string): Set<PackName> {
  const rawTokens = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (rawTokens.length === 0) {
    throw new ConfigValidationError(
      `Pack list cannot be empty. Valid packs: ${ALL_PACK_NAMES.join(", ")}, or "all".`,
    );
  }

  const result = new Set<PackName>();
  for (const rawToken of rawTokens) {
    const normalized = rawToken.toLowerCase();
    if (normalized === "all") {
      for (const pack of ALL_PACK_NAMES) {
        result.add(pack);
      }
      continue;
    }
    if (!VALID_PACK_SET.has(normalized)) {
      throw new ConfigValidationError(
        `Unknown pack "${rawToken}". Valid packs: ${ALL_PACK_NAMES.join(", ")}, or "all".`,
      );
    }
    result.add(normalized as PackName);
  }

  return result;
}

function resolveKeys(
  baseEnv: EnvRecord | undefined,
  headers: HeadersInput | undefined,
  baseKeys?: ApiKeysConfig,
): ApiKeysConfig {
  const keys: ApiKeysConfig = {};

  for (const slot of KEY_SLOTS) {
    const resolved =
      readHeader(headers, KEY_HEADERS[slot]) ??
      normalizeOptionalString(baseEnv?.[KEY_ENV_VARS[slot]]) ??
      normalizeOptionalString(baseKeys?.[slot]);
    if (resolved !== undefined) {
      keys[slot] = resolved;
    }
  }

  return keys;
}

export function resolveRequestConfig(input: ResolveRequestConfigInput = {}): ServerConfig {
  const { baseConfig, baseEnv, headers, url } = input;

  const queryPacks = readQueryParam(url, "packs");
  const headerPacks = readRawHeader(headers, PACKS_HEADER);
  const envPacks = normalizeOptionalString(baseEnv?.["DE_MCP_PACKS"]);

  const rawPacks = queryPacks ?? headerPacks ?? envPacks;
  const enabledPacks =
    rawPacks !== undefined
      ? parsePacksList(rawPacks)
      : baseConfig?.enabledPacks !== undefined
        ? new Set<PackName>(baseConfig.enabledPacks)
        : new Set<PackName>(ALL_PACK_NAMES);

  const envPort = normalizeOptionalString(baseEnv?.["DE_MCP_PORT"]);
  const port = baseConfig?.port ?? (envPort !== undefined ? parsePort(envPort) : DEFAULT_PORT);

  return {
    transport: "http",
    port,
    host: baseConfig?.host ?? DEFAULT_HOST,
    enabledPacks,
    requestTimeoutMs: baseConfig?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    maxResponseChars: baseConfig?.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS,
    keys: resolveKeys(baseEnv, headers, baseConfig?.keys),
  };
}

export type CliParseResult =
  { action: "help" } | { action: "version" } | { action: "run"; config: ServerConfig };

function parseTransport(raw: string): TransportKind {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "stdio" || normalized === "http") {
    return normalized;
  }
  throw new ConfigValidationError(`Invalid transport "${raw}". Expected "stdio" or "http".`);
}

function parsePort(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ConfigValidationError(
      `Invalid port "${raw}". Expected an integer between 0 and 65535.`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new ConfigValidationError(
      `Invalid port "${raw}". Expected an integer between 0 and 65535.`,
    );
  }
  return parsed;
}

function parseHost(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ConfigValidationError("Host cannot be empty.");
  }
  return trimmed;
}

function looksLikeFlagToken(token: string): boolean {
  return token.startsWith("--") || token === "-h" || token === "-v";
}

export function parseCliConfig(argv: readonly string[], env: EnvRecord = {}): CliParseResult {
  let cliPacks: string | undefined;
  let cliTransport: string | undefined;
  let cliPort: string | undefined;
  let cliHost: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      return { action: "help" };
    }
    if (arg === "--version" || arg === "-v") {
      return { action: "version" };
    }

    if (!arg.startsWith("-")) {
      throw new ConfigValidationError(`Unexpected positional argument "${arg}".`);
    }

    const eqIndex = arg.indexOf("=");
    const flagName = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : arg.slice(eqIndex + 1);

    const requireValue = (): string => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }
      const next = argv[i + 1];
      if (next === undefined || looksLikeFlagToken(next)) {
        throw new ConfigValidationError(`Missing value for flag "${flagName}".`);
      }
      i += 1;
      return next;
    };

    switch (flagName) {
      case "--packs":
        cliPacks = requireValue();
        break;
      case "--transport":
        cliTransport = requireValue();
        break;
      case "--port":
        cliPort = requireValue();
        break;
      case "--host":
        cliHost = requireValue();
        break;
      default:
        throw new ConfigValidationError(`Unknown CLI flag "${flagName}".`);
    }
  }

  const rawPacks = cliPacks ?? normalizeOptionalString(env["DE_MCP_PACKS"]);
  const enabledPacks =
    rawPacks !== undefined ? parsePacksList(rawPacks) : new Set<PackName>(ALL_PACK_NAMES);

  const rawTransport = cliTransport ?? normalizeOptionalString(env["DE_MCP_TRANSPORT"]);
  const transport = rawTransport !== undefined ? parseTransport(rawTransport) : "stdio";

  const rawPort = cliPort ?? normalizeOptionalString(env["DE_MCP_PORT"]);
  const port = rawPort !== undefined ? parsePort(rawPort) : DEFAULT_PORT;

  const host = cliHost !== undefined ? parseHost(cliHost) : DEFAULT_HOST;

  return {
    action: "run",
    config: {
      transport,
      port,
      host,
      enabledPacks,
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      maxResponseChars: DEFAULT_MAX_RESPONSE_CHARS,
      keys: resolveKeys(env, undefined),
    },
  };
}
