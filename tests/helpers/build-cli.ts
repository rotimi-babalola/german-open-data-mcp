import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";

const currentDir = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(currentDir, "../..");
export const DIST_CLI_PATH = resolve(REPO_ROOT, "dist/cli.js");
export const DIST_DTS_PATH = resolve(REPO_ROOT, "dist/cli.d.ts");

const TSUP_CLI_PATH = resolve(REPO_ROOT, "node_modules/tsup/dist/cli-default.js");
const LOCK_WAIT_MS = 50;
const LOCK_TIMEOUT_MS = 60_000;
const STALE_LOCK_MS = 60_000;

const repoHash = createHash("sha256").update(REPO_ROOT).digest("hex").slice(0, 12);
const lockDirPath = join(tmpdir(), `de-mcp-cli-build-${repoHash}.lock`);
const stampFilePath = join(tmpdir(), `de-mcp-cli-build-${repoHash}.stamp`);
const sleepArray = new Int32Array(new SharedArrayBuffer(4));

function currentTestRunKey(): string {
  return isMainThread ? `fork-parent-${process.ppid}` : `thread-proc-${process.pid}`;
}

function isBuildFresh(runKey: string): boolean {
  if (!existsSync(DIST_CLI_PATH) || !existsSync(DIST_DTS_PATH) || !existsSync(stampFilePath)) {
    return false;
  }

  try {
    return readFileSync(stampFilePath, "utf8").trim() === runKey;
  } catch {
    return false;
  }
}

function acquireBuildLock(): void {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;

  while (true) {
    try {
      mkdirSync(lockDirPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw error;
      }

      try {
        const lockAgeMs = Date.now() - statSync(lockDirPath).mtimeMs;
        if (lockAgeMs > STALE_LOCK_MS) {
          rmSync(lockDirPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        // Lock was released between EEXIST and statSync; retry immediately.
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for CLI build lock at ${lockDirPath}`);
      }

      Atomics.wait(sleepArray, 0, 0, LOCK_WAIT_MS);
    }
  }
}

/**
 * Ensures `dist/cli.js` and `dist/cli.d.ts` are freshly built once per test run,
 * synchronizing concurrent Vitest workers so `tsup`'s `clean: true` never wipes
 * `dist/` while another integration test reads it.
 */
export function ensureCliBuilt(): void {
  const runKey = currentTestRunKey();
  if (isBuildFresh(runKey)) {
    return;
  }

  acquireBuildLock();
  try {
    if (isBuildFresh(runKey)) {
      return;
    }

    const buildResult = spawnSync(process.execPath, [TSUP_CLI_PATH], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });

    if (buildResult.error) {
      throw buildResult.error;
    }

    if (buildResult.status !== 0) {
      throw new Error(
        `tsup build failed (exit ${String(buildResult.status)}):\n${buildResult.stdout}\n${buildResult.stderr}`,
      );
    }

    writeFileSync(stampFilePath, runKey, "utf8");
  } finally {
    rmSync(lockDirPath, { recursive: true, force: true });
  }
}
