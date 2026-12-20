import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorkerUrl, runResolveWorkerUrlCli } from "../../scripts/resolve-worker-url.js";
import { WorkerSmokeError } from "../../scripts/worker-smoke.js";

function createBufferedIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write(chunk: string) {
          stdout += chunk;
        },
      },
      stderr: {
        write(chunk: string) {
          stderr += chunk;
        },
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

function withTempGithubOutput<T>(fn: (outputFile: string) => T): T {
  const workDir = mkdtempSync(join(tmpdir(), "resolve-worker-url-"));
  const outputFile = join(workDir, "github-output.txt");
  writeFileSync(outputFile, "", "utf8");
  try {
    return fn(outputFile);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

describe("resolveWorkerUrl", () => {
  it("prefers workflow_dispatch input worker_url over WORKER_URL and Wrangler output and trims trailing slashes", () => {
    const resolved = resolveWorkerUrl({
      inputWorkerUrl: "  https://override.example.com///  ",
      varWorkerUrl: "https://var.example.com",
      wranglerDeploymentUrl: "https://german-open-data-mcp.example.workers.dev",
    });

    expect(resolved).toEqual({
      source: "workflow_dispatch input worker_url",
      url: "https://override.example.com",
    });
  });

  it("falls back to repository variable WORKER_URL when input worker_url is blank", () => {
    const resolved = resolveWorkerUrl({
      inputWorkerUrl: "   ",
      varWorkerUrl: "https://custom.example.com/base/",
      wranglerDeploymentUrl: "https://german-open-data-mcp.example.workers.dev",
    });

    expect(resolved).toEqual({
      source: "repository variable WORKER_URL",
      url: "https://custom.example.com/base",
    });
  });

  it("falls back to wrangler-action deployment-url when no explicit override is set", () => {
    const resolved = resolveWorkerUrl({
      wranglerDeploymentUrl: "https://german-open-data-mcp.example.workers.dev/",
    });

    expect(resolved).toEqual({
      source: "wrangler-action deployment-url output",
      url: "https://german-open-data-mcp.example.workers.dev",
    });
  });

  it("returns null when allowEmpty is true and no candidates are set", () => {
    expect(resolveWorkerUrl({ inputWorkerUrl: "  ", varWorkerUrl: "" }, { allowEmpty: true })).toBe(
      null,
    );
  });

  it("throws DEPLOYMENT.md guidance when no Worker URL candidate is available", () => {
    expect(() => resolveWorkerUrl({})).toThrow(WorkerSmokeError);
    try {
      resolveWorkerUrl({});
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(WorkerSmokeError);
      expect((error as WorkerSmokeError).reason).toContain("DEPLOYMENT.md");
    }
  });

  it.each([
    "http://insecure.example.com",
    "https:no-slashes.example.com",
    "https:///missing-host",
    "not-a-url",
    "https://user:pass@secret.example.com",
    "https://example.com?api_key=leak",
    "https://example.com#frag",
    "https://example.com\\@evil.example.com",
    "https://a.example.com\nhttps://b.example.com",
  ])(
    "rejects invalid or unsafe candidate URL %j without falling back or leaking secrets",
    (badUrl) => {
      let caught: unknown;
      try {
        resolveWorkerUrl({
          inputWorkerUrl: badUrl,
          varWorkerUrl: "https://fallback.example.com",
        });
      } catch (error: unknown) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(WorkerSmokeError);
      const err = caught as WorkerSmokeError;
      expect(err.reason).toContain("workflow_dispatch input worker_url");
      expect(err.reason).toContain("DEPLOYMENT.md");
      expect(err.message).not.toContain("pass");
      expect(err.message).not.toContain("leak");
    },
  );
});

describe("runResolveWorkerUrlCli", () => {
  it("writes worker_url=<normalized> to GITHUB_OUTPUT in default post-deploy mode", () => {
    withTempGithubOutput((outputFile) => {
      const buffered = createBufferedIo();
      const code = runResolveWorkerUrlCli({
        argv: [],
        env: {
          GITHUB_OUTPUT: outputFile,
          INPUT_WORKER_URL: "",
          VAR_WORKER_URL: "",
          WRANGLER_DEPLOYMENT_URL: "https://german-open-data-mcp.example.workers.dev/",
        },
        io: buffered.io,
      });

      expect(code).toBe(0);
      expect(buffered.getStderr()).toBe("");
      expect(buffered.getStdout()).toContain(
        "Resolved live Worker URL (wrangler-action deployment-url output): https://german-open-data-mcp.example.workers.dev",
      );
      expect(readFileSync(outputFile, "utf8")).toBe(
        "worker_url=https://german-open-data-mcp.example.workers.dev\n",
      );
    });
  });

  it("fails with ::error:: when GITHUB_OUTPUT is missing in post-deploy mode", () => {
    const buffered = createBufferedIo();
    const code = runResolveWorkerUrlCli({
      argv: [],
      env: {
        WRANGLER_DEPLOYMENT_URL: "https://german-open-data-mcp.example.workers.dev",
      },
      io: buffered.io,
    });

    expect(code).toBe(1);
    expect(buffered.getStderr()).toContain("::error::GITHUB_OUTPUT is not set.");
  });

  it("exits 0 in --validate-overrides mode when neither override is configured", () => {
    const buffered = createBufferedIo();
    const code = runResolveWorkerUrlCli({
      argv: ["--validate-overrides"],
      env: {
        INPUT_WORKER_URL: "",
        VAR_WORKER_URL: "   ",
      },
      io: buffered.io,
    });

    expect(code).toBe(0);
    expect(buffered.getStderr()).toBe("");
    expect(buffered.getStdout()).toContain("No explicit Worker URL override configured");
  });

  it("exits 0 in --validate-overrides mode when an explicit override is valid https://", () => {
    const buffered = createBufferedIo();
    const code = runResolveWorkerUrlCli({
      argv: ["--validate-overrides"],
      env: {
        INPUT_WORKER_URL: "",
        VAR_WORKER_URL: "https://custom.example.com/",
      },
      io: buffered.io,
    });

    expect(code).toBe(0);
    expect(buffered.getStderr()).toBe("");
    expect(buffered.getStdout()).toContain(
      "Validated Worker URL override (repository variable WORKER_URL): https://custom.example.com",
    );
  });

  it("fails fast with ::error:: in --validate-overrides mode when an explicit override is invalid", () => {
    const buffered = createBufferedIo();
    const code = runResolveWorkerUrlCli({
      argv: ["--validate-overrides"],
      env: {
        INPUT_WORKER_URL: "http://insecure.example.com",
        VAR_WORKER_URL: "https://valid.example.com",
      },
      io: buffered.io,
    });

    expect(code).toBe(1);
    expect(buffered.getStderr()).toContain("::error::");
    expect(buffered.getStderr()).toContain("workflow_dispatch input worker_url");
    expect(buffered.getStderr()).toContain("DEPLOYMENT.md");
  });

  it("fails fast in --validate-overrides mode when VAR_WORKER_URL is invalid and INPUT_WORKER_URL is empty", () => {
    const buffered = createBufferedIo();
    const code = runResolveWorkerUrlCli({
      argv: ["--validate-overrides"],
      env: {
        INPUT_WORKER_URL: "",
        VAR_WORKER_URL: "https://user:secret-pass@example.com",
      },
      io: buffered.io,
    });

    expect(code).toBe(1);
    expect(buffered.getStderr()).toContain("::error::");
    expect(buffered.getStderr()).toContain("repository variable WORKER_URL");
    expect(buffered.getStderr()).not.toContain("secret-pass");
  });

  it("rejects unknown CLI flags with ::error::", () => {
    const buffered = createBufferedIo();
    const code = runResolveWorkerUrlCli({
      argv: ["--unknown-flag"],
      env: {},
      io: buffered.io,
    });

    expect(code).toBe(1);
    expect(buffered.getStderr()).toContain("::error::");
  });
});
