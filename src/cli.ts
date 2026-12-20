import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ALL_PACK_NAMES,
  ConfigValidationError,
  DEFAULT_HOST,
  DEFAULT_PORT,
  KEY_ENV_VARS,
  parseCliConfig,
  type CliParseResult,
  type EnvRecord,
  type ServerConfig,
} from "./core/config.js";
import { collectErrorMessages } from "./core/errors.js";
import { DEFAULT_VERSION } from "./core/http.js";
import { redactSecrets } from "./core/redact.js";
import {
  startHttpServer,
  type StartHttpServerOptions,
  type StartedHttpServer,
} from "./cli/http-server.js";
import { SERVER_NAME, createMcpServer } from "./server.js";

export {
  startHttpServer,
  type StartHttpServerOptions,
  type StartedHttpServer,
} from "./cli/http-server.js";

const EXTENSION_CANDIDATES = ["", ".js", ".mjs", ".cjs", ".ts"] as const;

export interface SignalTarget {
  on(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  off(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

export interface CliIo {
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Writable;
  signalTarget?: SignalTarget;
}

export interface ConnectableMcpServer {
  connect(transport: StdioServerTransport): Promise<void>;
  close(): Promise<void>;
}

export type CliServerFactory = (
  config: ServerConfig,
  options: { edgeCache: null; version: string },
) => ConnectableMcpServer;

export type RunningHttpServer = Pick<StartedHttpServer, "url" | "close">;

export type CliHttpServerLauncher = (
  config: ServerConfig,
  options?: StartHttpServerOptions,
) => Promise<RunningHttpServer>;

export interface RunCliOptions {
  argv?: readonly string[];
  env?: EnvRecord;
  io?: CliIo;
  version?: string;
  createServer?: CliServerFactory;
  startHttp?: CliHttpServerLauncher;
}

function tryRealpath(filePath: string): string | null {
  try {
    return realpathSync(filePath);
  } catch {
    return null;
  }
}

export function isMainModule(
  argv1: string | undefined,
  moduleUrl: string = import.meta.url,
): boolean {
  if (!argv1) {
    return false;
  }

  const modulePath = fileURLToPath(moduleUrl);
  const realModulePath = tryRealpath(modulePath) ?? resolve(modulePath);
  const resolvedArgv = resolve(argv1);

  for (const ext of EXTENSION_CANDIDATES) {
    if (tryRealpath(`${resolvedArgv}${ext}`) === realModulePath) {
      return true;
    }
  }

  return false;
}

export function formatHelpText(version: string = DEFAULT_VERSION): string {
  const packList = ALL_PACK_NAMES.join(", ");
  return [
    `${SERVER_NAME} v${version}`,
    "",
    "Usage:",
    `  ${SERVER_NAME} [options]`,
    `  npx -y ${SERVER_NAME} [options]`,
    "",
    "Options:",
    `  --packs <csv|all>        Comma-separated tool packs (${packList}, or all). Default: all`,
    "  --transport <stdio|http> Transport mode (stdio or http). Default: stdio",
    `  --port <number>          Port for HTTP transport (0-65535). Default: ${DEFAULT_PORT}`,
    `  --host <string>          Bind host for HTTP transport. Default: ${DEFAULT_HOST}`,
    "  -h, --help               Show this help message and exit",
    "  -v, --version            Show server version and exit",
    "",
    "Environment variables:",
    "  DE_MCP_PACKS             Default pack filter (overridden by --packs)",
    "  DE_MCP_TRANSPORT         Default transport mode (overridden by --transport)",
    "  DE_MCP_PORT              Default HTTP port (overridden by --port)",
    `  ${KEY_ENV_VARS.tankerkoenig}     Optional API key to unlock de_fuel_prices`,
    `  ${KEY_ENV_VARS.bundestagDip}    Optional API key to unlock de_bundestag_bills`,
    `  ${KEY_ENV_VARS.lobbyregister}    Optional API key to unlock de_lobbyregister`,
    "",
    "Examples:",
    `  npx -y ${SERVER_NAME}`,
    `  npx -y ${SERVER_NAME} --packs geo,weather,mobility`,
    `  npx -y ${SERVER_NAME} --transport http --port ${DEFAULT_PORT}`,
    "",
  ].join("\n");
}

function collectEnvSecrets(env: EnvRecord): string[] {
  const secrets = new Set<string>();
  for (const envVar of Object.values(KEY_ENV_VARS)) {
    const raw = env[envVar];
    if (typeof raw !== "string") {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      secrets.add(raw);
      secrets.add(trimmed);
    }
  }
  return [...secrets];
}

function writeRedactedError(
  stderr: Writable,
  error: unknown,
  secrets: readonly string[],
  options: { prefix?: string; helpHint?: boolean } = {},
): void {
  const prefix = options.prefix ?? "Error";
  const safeMessage = redactSecrets(collectErrorMessages(error), secrets);
  const suffix = options.helpHint ? "\nRun with --help for usage." : "";
  stderr.write(`${prefix}: ${safeMessage}${suffix}\n`);
}

async function runStdioServer(
  config: ServerConfig,
  options: {
    stdin: Readable;
    stdout: Writable;
    stderr: Writable;
    signalTarget: SignalTarget;
    version: string;
    activeSecrets: readonly string[];
    createServer: CliServerFactory;
  },
): Promise<void> {
  const { stdin, stdout, stderr, signalTarget, version, activeSecrets, createServer } = options;
  const server = createServer(config, { edgeCache: null, version });
  const transport = new StdioServerTransport(stdin, stdout);

  let triggerShutdown!: () => void;
  const shutdownTriggered = new Promise<void>((resolve) => {
    triggerShutdown = resolve;
  });

  const cleanupListeners = (): void => {
    signalTarget.off("SIGINT", triggerShutdown);
    signalTarget.off("SIGTERM", triggerShutdown);
    stdin.off("end", triggerShutdown);
    stdin.off("close", triggerShutdown);
  };

  signalTarget.on("SIGINT", triggerShutdown);
  signalTarget.on("SIGTERM", triggerShutdown);
  stdin.on("end", triggerShutdown);
  stdin.on("close", triggerShutdown);
  transport.onclose = triggerShutdown;
  transport.onerror = (error) => {
    writeRedactedError(stderr, error, activeSecrets, { prefix: "Transport error" });
  };

  let connected = false;
  try {
    await server.connect(transport);
    connected = true;
    if (!stdin.readableEnded && !stdin.destroyed) {
      await shutdownTriggered;
    }
  } finally {
    cleanupListeners();
    if (connected) {
      try {
        await server.close();
      } catch (error: unknown) {
        writeRedactedError(stderr, error, activeSecrets, { prefix: "Error during shutdown" });
      }
      const unrefable = stdin as Readable & { unref?: () => void };
      if (typeof unrefable.unref === "function") {
        unrefable.unref();
      }
    }
  }
}

async function runHttpServer(
  config: ServerConfig,
  options: {
    stderr: Writable;
    signalTarget: SignalTarget;
    version: string;
    activeSecrets: readonly string[];
    startHttp: CliHttpServerLauncher;
  },
): Promise<void> {
  const { stderr, signalTarget, version, activeSecrets, startHttp } = options;

  let shutdownRequested = false;
  let triggerShutdown!: () => void;
  const shutdownTriggered = new Promise<void>((resolve) => {
    triggerShutdown = () => {
      shutdownRequested = true;
      resolve();
    };
  });

  const cleanupListeners = (): void => {
    signalTarget.off("SIGINT", triggerShutdown);
    signalTarget.off("SIGTERM", triggerShutdown);
  };

  signalTarget.on("SIGINT", triggerShutdown);
  signalTarget.on("SIGTERM", triggerShutdown);

  let started: RunningHttpServer | undefined;
  try {
    started = await startHttp(config, { version });
    stderr.write(
      `${SERVER_NAME} v${version} listening on ${started.url}/mcp (health: ${started.url}/healthz)\n`,
    );
    if (!shutdownRequested) {
      await shutdownTriggered;
    }
  } finally {
    cleanupListeners();
    if (started !== undefined) {
      try {
        await started.close();
      } catch (error: unknown) {
        writeRedactedError(stderr, error, activeSecrets, { prefix: "Error during shutdown" });
      }
    }
  }
}

export async function runCli(options: RunCliOptions = {}): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const stdin = options.io?.stdin ?? process.stdin;
  const stdout = options.io?.stdout ?? process.stdout;
  const stderr = options.io?.stderr ?? process.stderr;
  const signalTarget = options.io?.signalTarget ?? process;
  const version = options.version ?? DEFAULT_VERSION;
  const createServer = options.createServer ?? createMcpServer;
  const startHttp = options.startHttp ?? startHttpServer;
  const activeSecrets = collectEnvSecrets(env);

  let parsed: CliParseResult;
  try {
    parsed = parseCliConfig(argv, env);
  } catch (error: unknown) {
    writeRedactedError(stderr, error, activeSecrets, {
      helpHint: error instanceof ConfigValidationError,
    });
    return 1;
  }

  if (parsed.action === "help") {
    stdout.write(formatHelpText(version));
    return 0;
  }

  if (parsed.action === "version") {
    stdout.write(`${version}\n`);
    return 0;
  }

  try {
    if (parsed.config.transport === "http") {
      await runHttpServer(parsed.config, {
        stderr,
        signalTarget,
        version,
        activeSecrets,
        startHttp,
      });
    } else {
      await runStdioServer(parsed.config, {
        stdin,
        stdout,
        stderr,
        signalTarget,
        version,
        activeSecrets,
        createServer,
      });
    }
    return 0;
  } catch (error: unknown) {
    writeRedactedError(stderr, error, activeSecrets);
    return 1;
  }
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: EnvRecord = process.env,
): Promise<void> {
  const exitCode = await runCli({ argv, env });
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}

if (isMainModule(process.argv[1], import.meta.url)) {
  void main().catch((error: unknown) => {
    writeRedactedError(process.stderr, error, collectEnvSecrets(process.env));
    process.exitCode = 1;
  });
}
