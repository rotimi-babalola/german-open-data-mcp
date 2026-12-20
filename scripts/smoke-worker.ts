import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  WorkerSmokeError,
  formatSmokeError,
  formatSmokeSuccess,
  verifyWorkerSmoke,
  type VerifyWorkerSmokeOptions,
  type WorkerSmokeResult,
} from "./worker-smoke.js";

const EXTENSION_CANDIDATES = ["", ".ts", ".js", ".mjs", ".cjs"] as const;

export interface SmokeCliStream {
  write(chunk: string): unknown;
}

export interface SmokeCliIo {
  stdout?: SmokeCliStream;
  stderr?: SmokeCliStream;
}

export interface RunSmokeCliOptions {
  argv?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  io?: SmokeCliIo;
  verify?: (baseUrl: string, options?: VerifyWorkerSmokeOptions) => Promise<WorkerSmokeResult>;
}

interface ParsedCliArgs {
  help: boolean;
  url?: string;
  options: VerifyWorkerSmokeOptions;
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

export function formatSmokeHelpText(): string {
  return [
    "Post-deploy live smoke verifier for the german-open-data-mcp Cloudflare Worker.",
    "",
    "Usage:",
    "  npm run smoke:worker -- <worker-base-url> [options]",
    "  WORKER_URL=<worker-base-url> npm run smoke:worker",
    "",
    "Options:",
    "  --url <url>              Target Worker base URL (overrides WORKER_URL)",
    `  --max-attempts <n>       Maximum attempts per check (default: ${DEFAULT_MAX_ATTEMPTS})`,
    `  --retry-delay-ms <ms>    Delay between retries in ms (default: ${DEFAULT_RETRY_DELAY_MS})`,
    `  --timeout-ms <ms>        Per-request timeout in ms (default: ${DEFAULT_TIMEOUT_MS})`,
    "  -h, --help               Show this help message and exit",
    "",
    "Environment variables:",
    "  WORKER_URL               Default target Worker base URL when no CLI URL is given",
  ].join("\n");
}

function parseNonNegativeIntegerFlag(flagName: string, rawValue: string): number {
  if (!/^\d+$/.test(rawValue)) {
    throw new WorkerSmokeError({
      check: "config",
      reason: `Option ${flagName} expects a non-negative integer, received "${rawValue}".`,
    });
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new WorkerSmokeError({
      check: "config",
      reason: `Option ${flagName} value is out of range: "${rawValue}".`,
    });
  }
  return parsed;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let help = false;
  let url: string | undefined;
  const options: VerifyWorkerSmokeOptions = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;

    if (token === "-h" || token === "--help") {
      help = true;
      continue;
    }

    if (token.startsWith("--")) {
      const eqIndex = token.indexOf("=");
      const flagName = eqIndex === -1 ? token : token.slice(0, eqIndex);

      if (
        flagName !== "--url" &&
        flagName !== "--max-attempts" &&
        flagName !== "--retry-delay-ms" &&
        flagName !== "--timeout-ms"
      ) {
        throw new WorkerSmokeError({
          check: "config",
          reason: `Unknown option "${flagName}". Run with --help for usage.`,
        });
      }

      let rawValue: string | undefined;
      if (eqIndex !== -1) {
        rawValue = token.slice(eqIndex + 1);
      } else {
        i += 1;
        rawValue = argv[i];
      }

      if (rawValue === undefined || rawValue.length === 0) {
        throw new WorkerSmokeError({
          check: "config",
          reason: `Option ${flagName} requires a value.`,
        });
      }

      switch (flagName) {
        case "--url": {
          if (url !== undefined) {
            throw new WorkerSmokeError({
              check: "config",
              reason: "Target Worker URL was provided more than once.",
            });
          }
          url = rawValue;
          break;
        }
        case "--max-attempts": {
          options.maxAttempts = parseNonNegativeIntegerFlag(flagName, rawValue);
          break;
        }
        case "--retry-delay-ms": {
          options.retryDelayMs = parseNonNegativeIntegerFlag(flagName, rawValue);
          break;
        }
        case "--timeout-ms": {
          options.timeoutMs = parseNonNegativeIntegerFlag(flagName, rawValue);
          break;
        }
      }
      continue;
    }

    if (token.startsWith("-")) {
      throw new WorkerSmokeError({
        check: "config",
        reason: `Unknown option "${token}". Run with --help for usage.`,
      });
    }

    if (url !== undefined) {
      throw new WorkerSmokeError({
        check: "config",
        reason: "Unexpected extra positional argument. Pass a single Worker base URL.",
      });
    }
    url = token;
  }

  return {
    help,
    ...(url !== undefined ? { url } : {}),
    options,
  };
}

export async function runSmokeCli(options: RunSmokeCliOptions = {}): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const stdout = options.io?.stdout ?? process.stdout;
  const stderr = options.io?.stderr ?? process.stderr;
  const verify = options.verify ?? verifyWorkerSmoke;

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.help) {
      stdout.write(`${formatSmokeHelpText()}\n`);
      return 0;
    }

    const targetUrl = parsed.url ?? env.WORKER_URL?.trim();
    if (!targetUrl) {
      throw new WorkerSmokeError({
        check: "url",
        reason:
          "Missing target Worker URL. Pass a URL argument (or --url <url>) or set WORKER_URL.",
      });
    }

    const result = await verify(targetUrl, parsed.options);
    stdout.write(`${formatSmokeSuccess(result)}\n`);
    return 0;
  } catch (error: unknown) {
    stderr.write(`${formatSmokeError(error)}\n`);
    return 1;
  }
}

if (isMainModule(process.argv[1])) {
  runSmokeCli()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${formatSmokeError(error)}\n`);
      process.exitCode = 1;
    });
}
