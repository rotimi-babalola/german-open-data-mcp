import { parseArgs } from "node:util";
import { isMainModule } from "../src/cli/main-module.js";
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  WorkerSmokeError,
  formatSmokeError,
  formatSmokeSuccess,
  verifyWorkerSmoke,
  type VerifyWorkerSmokeOptions,
  type WorkerSmokeResult,
} from "./worker-smoke.js";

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

function parseIntOption(
  flagName: string,
  rawValue: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!/^\d+$/.test(rawValue)) {
    const requirement = min >= 1 ? `an integer >= ${min}` : "a non-negative integer";
    throw new WorkerSmokeError({
      check: "config",
      reason: `Option ${flagName} expects ${requirement}, received "${rawValue}".`,
    });
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `>= ${min}` : `between ${min} and ${max}`;
    throw new WorkerSmokeError({
      check: "config",
      reason: `Option ${flagName} must be an integer ${range}, received "${rawValue}".`,
    });
  }
  return parsed;
}

function parseRawArgs(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: true,
      options: {
        url: { type: "string", multiple: true },
        "max-attempts": { type: "string" },
        "retry-delay-ms": { type: "string" },
        "timeout-ms": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error: unknown) {
    throw new WorkerSmokeError({
      check: "config",
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const { values, positionals } = parseRawArgs(argv);
  if (values.help) {
    return { help: true, options: {} };
  }

  const urlFlags = values.url ?? [];
  if (urlFlags.some((val) => val.length === 0)) {
    throw new WorkerSmokeError({ check: "config", reason: "Option --url requires a value." });
  }
  if (urlFlags.length > 1 || (urlFlags.length === 1 && positionals.length > 0)) {
    throw new WorkerSmokeError({
      check: "config",
      reason: "Target Worker URL was provided more than once.",
    });
  }
  if (positionals.length > 1) {
    throw new WorkerSmokeError({
      check: "config",
      reason: "Unexpected extra positional argument. Pass a single Worker base URL.",
    });
  }

  const options: VerifyWorkerSmokeOptions = {};
  if (values["max-attempts"] !== undefined) {
    options.maxAttempts = parseIntOption("--max-attempts", values["max-attempts"], 1);
  }
  if (values["retry-delay-ms"] !== undefined) {
    options.retryDelayMs = parseIntOption(
      "--retry-delay-ms",
      values["retry-delay-ms"],
      0,
      MAX_TIMEOUT_MS,
    );
  }
  if (values["timeout-ms"] !== undefined) {
    options.timeoutMs = parseIntOption("--timeout-ms", values["timeout-ms"], 1, MAX_TIMEOUT_MS);
  }

  const url = urlFlags[0] ?? positionals[0];
  return { help: false, ...(url !== undefined ? { url } : {}), options };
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

if (isMainModule(process.argv[1], import.meta.url)) {
  runSmokeCli()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${formatSmokeError(error)}\n`);
      process.exitCode = 1;
    });
}
