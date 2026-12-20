import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isMainModule } from "../src/cli/main-module.js";
import { WorkerSmokeError, normalizeWorkerBaseUrl } from "./worker-smoke.js";

export type WorkerUrlSource =
  | "workflow_dispatch input worker_url"
  | "repository variable WORKER_URL"
  | "wrangler-action deployment-url output";

export interface WorkerUrlCandidates {
  inputWorkerUrl?: string;
  varWorkerUrl?: string;
  wranglerDeploymentUrl?: string;
}

export interface ResolvedWorkerUrl {
  source: WorkerUrlSource;
  url: string;
}

export interface ResolveWorkerUrlStream {
  write(chunk: string): unknown;
}

export interface RunResolveWorkerUrlCliOptions {
  argv?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  io?: {
    stdout?: ResolveWorkerUrlStream;
    stderr?: ResolveWorkerUrlStream;
  };
  appendOutput?: (filePath: string, data: string) => void;
}

export function resolveWorkerUrl(
  candidates: WorkerUrlCandidates,
  options: { allowEmpty: true },
): ResolvedWorkerUrl | null;
export function resolveWorkerUrl(
  candidates: WorkerUrlCandidates,
  options?: { allowEmpty?: false },
): ResolvedWorkerUrl;
export function resolveWorkerUrl(
  candidates: WorkerUrlCandidates,
  options: { allowEmpty?: boolean } = {},
): ResolvedWorkerUrl | null {
  const ordered: Array<{ source: WorkerUrlSource; value: string }> = [
    {
      source: "workflow_dispatch input worker_url",
      value: (candidates.inputWorkerUrl ?? "").trim(),
    },
    {
      source: "repository variable WORKER_URL",
      value: (candidates.varWorkerUrl ?? "").trim(),
    },
    {
      source: "wrangler-action deployment-url output",
      value: (candidates.wranglerDeploymentUrl ?? "").trim(),
    },
  ];

  const selected = ordered.find((candidate) => candidate.value.length > 0);
  if (!selected) {
    if (options.allowEmpty) {
      return null;
    }
    throw new WorkerSmokeError({
      check: "url",
      reason:
        "Unable to resolve live Worker URL for post-deploy smoke verification. Provide worker_url, set WORKER_URL, or ensure wrangler-action emits deployment-url. See DEPLOYMENT.md.",
    });
  }

  try {
    const url = normalizeWorkerBaseUrl(selected.value, { requireHttps: true });
    return { source: selected.source, url };
  } catch (error: unknown) {
    const detail = error instanceof WorkerSmokeError ? error.reason : "Invalid Worker base URL.";
    throw new WorkerSmokeError({
      check: "url",
      reason: `Resolved Worker URL from ${selected.source} is invalid: ${detail} See DEPLOYMENT.md.`,
    });
  }
}

function parseCliFlags(argv: readonly string[]): { validateOverrides: boolean } {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        "validate-overrides": { type: "boolean", default: false },
      },
    });
    if (positionals.length > 0) {
      throw new Error("Unexpected positional arguments.");
    }
    return { validateOverrides: values["validate-overrides"] };
  } catch (error: unknown) {
    throw new WorkerSmokeError({
      check: "config",
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

export function runResolveWorkerUrlCli(options: RunResolveWorkerUrlCliOptions = {}): number {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const stdout = options.io?.stdout ?? process.stdout;
  const stderr = options.io?.stderr ?? process.stderr;
  const appendOutput =
    options.appendOutput ??
    ((filePath: string, data: string) => appendFileSync(filePath, data, "utf8"));

  try {
    const { validateOverrides } = parseCliFlags(argv);

    if (validateOverrides) {
      const resolved = resolveWorkerUrl(
        {
          inputWorkerUrl: env.INPUT_WORKER_URL,
          varWorkerUrl: env.VAR_WORKER_URL,
        },
        { allowEmpty: true },
      );
      if (resolved !== null) {
        stdout.write(`Validated Worker URL override (${resolved.source}): ${resolved.url}\n`);
      } else {
        stdout.write(
          "No explicit Worker URL override configured; will resolve Wrangler deployment-url after deploy.\n",
        );
      }
      return 0;
    }

    const resolved = resolveWorkerUrl({
      inputWorkerUrl: env.INPUT_WORKER_URL,
      varWorkerUrl: env.VAR_WORKER_URL,
      wranglerDeploymentUrl: env.WRANGLER_DEPLOYMENT_URL,
    });

    const githubOutputPath = env.GITHUB_OUTPUT?.trim();
    if (!githubOutputPath) {
      throw new WorkerSmokeError({
        check: "config",
        reason: "GITHUB_OUTPUT is not set.",
      });
    }

    stdout.write(`Resolved live Worker URL (${resolved.source}): ${resolved.url}\n`);
    appendOutput(githubOutputPath, `worker_url=${resolved.url}\n`);
    return 0;
  } catch (error: unknown) {
    const safeError =
      error instanceof WorkerSmokeError
        ? error
        : new WorkerSmokeError({
            check: "config",
            reason: error instanceof Error ? error.message : String(error),
          });
    stderr.write(`::error::${safeError.reason}\n`);
    return 1;
  }
}

if (isMainModule(process.argv[1], import.meta.url)) {
  process.exitCode = runResolveWorkerUrlCli();
}
