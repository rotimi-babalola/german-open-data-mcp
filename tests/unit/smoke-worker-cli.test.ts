import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { formatSmokeHelpText, runSmokeCli } from "../../scripts/smoke-worker.js";
import { WorkerSmokeError, type WorkerSmokeResult } from "../../scripts/worker-smoke.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const tsxCliPath = resolve(repoRoot, "node_modules/tsx/dist/cli.mjs");
const smokeCliScriptPath = resolve(repoRoot, "scripts/smoke-worker.ts");

function createMemoryIo() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  return {
    io: {
      stdout: {
        write(chunk: string) {
          stdoutChunks.push(chunk);
          return true;
        },
      },
      stderr: {
        write(chunk: string) {
          stderrChunks.push(chunk);
          return true;
        },
      },
    },
    getStdout: () => stdoutChunks.join(""),
    getStderr: () => stderrChunks.join(""),
  };
}

function makePassResult(baseUrl = "https://mcp.example.dev"): WorkerSmokeResult {
  return {
    baseUrl,
    healthz: {
      status: "ok",
      runtime: "cloudflare-workers",
      defaultTools: 16,
      version: "0.1.0",
      attempts: 1,
    },
    initialize: {
      serverName: "german-open-data-mcp",
      serverVersion: "0.1.0",
      protocolVersion: "2025-03-26",
      attempts: 1,
    },
    toolsList: {
      toolCount: 16,
      toolNames: Array.from({ length: 16 }, (_, idx) => `tool_${idx + 1}`),
      attempts: 1,
    },
  };
}

describe("smoke-worker CLI entrypoint", () => {
  it("prints help text to stdout and exits 0 on --help", async () => {
    const capture = createMemoryIo();
    const verify = vi.fn();

    const code = await runSmokeCli({
      argv: ["--help"],
      env: {},
      io: capture.io,
      verify,
    });

    expect(code).toBe(0);
    expect(capture.getStdout()).toBe(`${formatSmokeHelpText()}\n`);
    expect(capture.getStderr()).toBe("");
    expect(verify).not.toHaveBeenCalled();
  });

  it("verifies a positional Worker URL, prints summary to stdout, and exits 0", async () => {
    const capture = createMemoryIo();
    const verify = vi.fn().mockResolvedValue(makePassResult("https://worker.example.dev"));

    const code = await runSmokeCli({
      argv: ["https://worker.example.dev/"],
      env: {},
      io: capture.io,
      verify,
    });

    expect(code).toBe(0);
    expect(verify).toHaveBeenCalledWith("https://worker.example.dev/", {});
    expect(capture.getStdout()).toContain(
      "PASS Worker live smoke checks succeeded for https://worker.example.dev",
    );
    expect(capture.getStderr()).toBe("");
  });

  it("falls back to WORKER_URL environment variable when no CLI URL is passed", async () => {
    const capture = createMemoryIo();
    const verify = vi.fn().mockResolvedValue(makePassResult("https://env.example.dev"));

    const code = await runSmokeCli({
      argv: [],
      env: { WORKER_URL: "https://env.example.dev" },
      io: capture.io,
      verify,
    });

    expect(code).toBe(0);
    expect(verify).toHaveBeenCalledWith("https://env.example.dev", {});
    expect(capture.getStderr()).toBe("");
  });

  it("prefers CLI --url and numeric override flags over WORKER_URL", async () => {
    const capture = createMemoryIo();
    const verify = vi.fn().mockResolvedValue(makePassResult("https://cli.example.dev"));

    const code = await runSmokeCli({
      argv: [
        "--url",
        "https://cli.example.dev",
        "--max-attempts",
        "2",
        "--retry-delay-ms=500",
        "--timeout-ms",
        "4000",
      ],
      env: { WORKER_URL: "https://env.example.dev" },
      io: capture.io,
      verify,
    });

    expect(code).toBe(0);
    expect(verify).toHaveBeenCalledWith("https://cli.example.dev", {
      maxAttempts: 2,
      retryDelayMs: 500,
      timeoutMs: 4000,
    });
  });

  it("prints structured secret-safe diagnostics to stderr and exits 1 when verification fails", async () => {
    const capture = createMemoryIo();
    const verify = vi.fn().mockRejectedValue(
      new WorkerSmokeError({
        check: "tools/list",
        url: "https://mcp.example.dev/mcp",
        httpStatus: 200,
        attempts: 1,
        reason: "Keyed tool leaked: de_fuel_prices (Authorization: Bearer super-secret-xyz)",
      }),
    );

    const code = await runSmokeCli({
      argv: ["https://mcp.example.dev"],
      env: {},
      io: capture.io,
      verify,
    });

    expect(code).toBe(1);
    expect(capture.getStdout()).toBe("");
    expect(capture.getStderr()).toContain("FAIL Worker live smoke check failed");
    expect(capture.getStderr()).toContain("check: tools/list");
    expect(capture.getStderr()).toContain("httpStatus: 200");
    expect(capture.getStderr()).toContain("[REDACTED]");
    expect(capture.getStderr()).not.toContain("super-secret-xyz");
  });

  it("fails fast with exit code 1 when no URL is supplied via CLI or WORKER_URL", async () => {
    const capture = createMemoryIo();
    const verify = vi.fn();

    const code = await runSmokeCli({
      argv: [],
      env: {},
      io: capture.io,
      verify,
    });

    expect(code).toBe(1);
    expect(capture.getStdout()).toBe("");
    expect(capture.getStderr()).toContain("WORKER_URL");
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects unknown flags and invalid numeric flag values with exit code 1", async () => {
    const unknownFlag = createMemoryIo();
    expect(
      await runSmokeCli({
        argv: ["--unknown-flag"],
        env: {},
        io: unknownFlag.io,
      }),
    ).toBe(1);
    expect(unknownFlag.getStderr()).toContain("Unknown option");

    const badNumber = createMemoryIo();
    expect(
      await runSmokeCli({
        argv: ["https://mcp.example.dev", "--max-attempts", "abc"],
        env: {},
        io: badNumber.io,
      }),
    ).toBe(1);
    expect(badNumber.getStderr()).toContain("--max-attempts");
  });

  it("executes cleanly via tsx for --help and exits non-zero on invalid URL", () => {
    const helpRun = spawnSync(process.execPath, [tsxCliPath, smokeCliScriptPath, "--help"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(helpRun.status).toBe(0);
    expect(helpRun.stdout).toContain("Usage:");
    expect(helpRun.stderr).toBe("");

    const invalidRun = spawnSync(
      process.execPath,
      [tsxCliPath, smokeCliScriptPath, "ftp://invalid.example.dev"],
      {
        cwd: repoRoot,
        encoding: "utf8",
      },
    );
    expect(invalidRun.status).toBe(1);
    expect(invalidRun.stdout).toBe("");
    expect(invalidRun.stderr).toContain("check: url");
  });
});
