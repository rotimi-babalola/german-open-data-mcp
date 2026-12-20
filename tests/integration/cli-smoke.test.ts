import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_VERSION } from "../../src/core/http.js";
import { SERVER_NAME } from "../../src/server.js";
import { readStatusResource } from "../helpers/mcp-tool-harness.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const tsupCliPath = resolve(repoRoot, "node_modules/tsup/dist/cli-default.js");
const distCliPath = resolve(repoRoot, "dist/cli.js");
const distCliExtensionlessPath = resolve(repoRoot, "dist/cli");
const distDtsPath = resolve(repoRoot, "dist/cli.d.ts");

const MCP_INITIALIZE_REQUEST = `${JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "cli-smoke-test", version: "0.1.0" },
  },
})}\n`;

async function connectStdioClient(
  options: {
    args?: string[];
    env?: Record<string, string>;
  } = {},
) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [distCliPath, ...(options.args ?? [])],
    cwd: repoRoot,
    stderr: "pipe",
    ...(options.env !== undefined ? { env: options.env } : {}),
  });

  const stderrChunks: string[] = [];
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  });

  const client = new Client({ name: "cli-smoke-test-client", version: "0.1.0" });
  await client.connect(transport);

  return {
    client,
    getStderr: () => stderrChunks.join(""),
    async close() {
      await client.close();
    },
  };
}

describe("built CLI & package script boundary", () => {
  let symlinkDir = "";
  let distCliSymlinkPath = "";

  const resolveInvocationPath = (kind: "explicit" | "extensionless" | "symlink"): string => {
    if (kind === "explicit") return distCliPath;
    if (kind === "extensionless") return distCliExtensionlessPath;
    return distCliSymlinkPath;
  };

  beforeAll(() => {
    const buildResult = spawnSync(process.execPath, [tsupCliPath], {
      cwd: repoRoot,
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

    symlinkDir = mkdtempSync(join(tmpdir(), "de-mcp-bin-symlink-"));
    distCliSymlinkPath = join(symlinkDir, "german-open-data-mcp");
    symlinkSync(distCliPath, distCliSymlinkPath);
  });

  afterAll(() => {
    if (symlinkDir) {
      rmSync(symlinkDir, { recursive: true, force: true });
    }
  });

  it("emits dist/cli.js with a single Node shebang, executable mode, and TypeScript declarations", () => {
    expect(existsSync(distCliPath)).toBe(true);
    expect(existsSync(distDtsPath)).toBe(true);

    if (process.platform !== "win32") {
      expect(statSync(distCliPath).mode & 0o111).toBeGreaterThan(0);
    }

    const content = readFileSync(distCliPath, "utf8");
    const [firstLine] = content.split(/\r?\n/);

    expect(firstLine).toBe("#!/usr/bin/env node");
    expect(content.match(/^#!.*$/gm)).toEqual(["#!/usr/bin/env node"]);
  });

  it("does not auto-execute main() when imported programmatically while stdin stays open", async () => {
    const cliUrl = pathToFileURL(distCliPath).href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const mod = await import(${JSON.stringify(cliUrl)}); if (typeof mod.main !== "function" || typeof mod.runCli !== "function") process.exit(2);`,
      ],
      { cwd: repoRoot, stdio: ["pipe", "pipe", "pipe"] },
    );

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

    try {
      const exitResult = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
      }>((resolveExit, rejectExit) => {
        child.once("error", rejectExit);
        child.once("exit", (code, signal) => resolveExit({ code, signal }));
      });

      expect(exitResult).toEqual({ code: 0, signal: null });
      expect(stdoutChunks.join("")).toBe("");
      expect(stderrChunks.join("")).toBe("");
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  });

  it.each(["--help", "-h"])(
    "prints usage, flags, defaults, and env vars to stdout with zero stderr and exit 0 for %s",
    (flag) => {
      const runResult = spawnSync(process.execPath, [distCliPath, flag], {
        cwd: repoRoot,
        encoding: "utf8",
      });

      expect(runResult.error).toBeUndefined();
      expect(runResult.status).toBe(0);
      expect(runResult.stderr).toBe("");
      expect(runResult.stdout).toContain("--packs");
      expect(runResult.stdout).toContain("--transport");
      expect(runResult.stdout).toContain("--port");
      expect(runResult.stdout).toContain("--host");
      expect(runResult.stdout).toContain("DE_MCP_PACKS");
      expect(runResult.stdout).toContain("TANKERKOENIG_API_KEY");
    },
  );

  it.each(["--version", "-v"])(
    "prints server version to stdout with zero stderr and exit 0 for %s",
    (flag) => {
      const runResult = spawnSync(process.execPath, [distCliPath, flag], {
        cwd: repoRoot,
        encoding: "utf8",
      });

      expect(runResult.error).toBeUndefined();
      expect(runResult.status).toBe(0);
      expect(runResult.stderr).toBe("");
      expect(runResult.stdout).toBe(`${DEFAULT_VERSION}\n`);
    },
  );

  it.each([
    ["unknown flag", ["--unknown-flag"]],
    ["unknown pack", ["--packs", "geo,invalid"]],
    ["invalid port", ["--port", "not-a-port"]],
  ])("exits 1 with redacted stderr message, --help hint, and zero stdout on %s", (_label, args) => {
    const runResult = spawnSync(process.execPath, [distCliPath, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(runResult.error).toBeUndefined();
    expect(runResult.status).toBe(1);
    expect(runResult.stdout).toBe("");
    expect(runResult.stderr).toContain("Error:");
    expect(runResult.stderr).toContain("--help");
  });

  it("redacts active env secrets from validation errors on stderr and writes zero stdout", () => {
    const secret = "tk-cli-smoke-secret-123";
    const runResult = spawnSync(process.execPath, [distCliPath, "--packs", secret], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, TANKERKOENIG_API_KEY: secret },
    });

    expect(runResult.error).toBeUndefined();
    expect(runResult.status).toBe(1);
    expect(runResult.stdout).toBe("");
    expect(runResult.stderr).not.toContain(secret);
    expect(runResult.stderr).toContain("[REDACTED]");
    expect(runResult.stderr).toContain("--help");
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "launches local HTTP server via compiled binary (--transport http --port 0), serves /healthz with zero stdout, and exits 0 cleanly on %s",
    async (signal) => {
      const child = spawn(
        process.execPath,
        [distCliPath, "--transport", "http", "--port", "0", "--host", "127.0.0.1"],
        {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => stdoutChunks.push(chunk));

      try {
        const baseUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
          const onEarlyExit = (code: number | null, exitSignal: NodeJS.Signals | null) => {
            rejectUrl(
              new Error(
                `HTTP CLI exited before listening (code=${String(code)}, signal=${String(exitSignal)}): ${stderrChunks.join("")}`,
              ),
            );
          };
          child.once("error", rejectUrl);
          child.once("exit", onEarlyExit);
          child.stderr.on("data", (chunk: string) => {
            stderrChunks.push(chunk);
            const match = stderrChunks.join("").match(/http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
            if (match) {
              child.off("exit", onEarlyExit);
              resolveUrl(`http://127.0.0.1:${match[1]}`);
            }
          });
        });

        const healthz = await fetch(`${baseUrl}/healthz`);
        expect(healthz.status).toBe(200);
        expect(await healthz.json()).toEqual({
          status: "ok",
          version: DEFAULT_VERSION,
          tools: 16,
        });

        const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolveExit) => {
            child.once("exit", (code, exitSignal) => resolveExit({ code, signal: exitSignal }));
          },
        );

        child.kill(signal);
        const exitResult = await exitPromise;

        expect(exitResult).toEqual({ code: 0, signal: null });
        expect(stdoutChunks.join("")).toBe("");
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }
    },
  );

  it.each([
    ["explicit .js path", "explicit"],
    ["extensionless path", "extensionless"],
    ["symlink path", "symlink"],
  ] as const)(
    "launches main() and exits 0 cleanly on closed stdin via %s",
    (_label, invocationKind) => {
      const targetPath = resolveInvocationPath(invocationKind);

      const versionRun = spawnSync(process.execPath, [targetPath, "--version"], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 5_000,
      });
      expect(versionRun.error).toBeUndefined();
      expect(versionRun.status).toBe(0);
      expect(versionRun.stdout).toBe(`${DEFAULT_VERSION}\n`);
      expect(versionRun.stderr).toBe("");

      const eofRun = spawnSync(process.execPath, [targetPath], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 5_000,
      });
      expect(eofRun.error).toBeUndefined();
      expect(eofRun.status).toBe(0);
      expect(eofRun.stdout).toBe("");
      expect(eofRun.stderr).toBe("");
    },
  );

  it.each(["SIGINT", "SIGTERM"] as const)(
    "exits 0 cleanly on %s while stdin remains open with zero stderr pollution",
    async (signal) => {
      const child = spawn(process.execPath, [distCliPath], {
        cwd: repoRoot,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

      try {
        const ready = new Promise<void>((resolveReady, rejectReady) => {
          let buffer = "";
          const onEarlyExit = (code: number | null, exitSignal: NodeJS.Signals | null) => {
            rejectReady(
              new Error(
                `CLI exited before responding to initialize (code=${String(code)}, signal=${String(exitSignal)}): ${stderrChunks.join("")}`,
              ),
            );
          };
          child.once("error", rejectReady);
          child.once("exit", onEarlyExit);
          child.stdout.on("data", (chunk: string) => {
            stdoutChunks.push(chunk);
            buffer += chunk;
            if (buffer.includes("\n")) {
              child.off("exit", onEarlyExit);
              resolveReady();
            }
          });
        });

        child.stdin.write(MCP_INITIALIZE_REQUEST);
        await ready;

        const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolveExit) => {
            child.once("exit", (code, exitSignal) => resolveExit({ code, signal: exitSignal }));
          },
        );

        child.kill(signal);
        const exitResult = await exitPromise;

        expect(exitResult).toEqual({ code: 0, signal: null });
        expect(stderrChunks.join("")).toBe("");
        const lines = stdoutChunks.join("").trim().split("\n");
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
          jsonrpc: "2.0",
          id: 1,
          result: { serverInfo: { name: SERVER_NAME, version: DEFAULT_VERSION } },
        });
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }
    },
  );

  it("completes a live StdioClientTransport handshake listing 16 default tools and reading de://status without stderr noise", async () => {
    const conn = await connectStdioClient();
    try {
      expect(conn.client.getServerVersion()).toEqual({
        name: SERVER_NAME,
        version: DEFAULT_VERSION,
      });

      const { tools } = await conn.client.listTools();
      expect(tools).toHaveLength(16);

      const { payload } = await readStatusResource(conn.client);
      expect(payload.name).toBe(SERVER_NAME);
      expect(payload.version).toBe(DEFAULT_VERSION);
      expect(payload.toolCount).toBe(16);
      expect(payload.activePacks).toEqual(["geo", "weather", "mobility", "business", "civic"]);
      expect(payload.skippedPacks).toEqual(["keyed"]);
      expect(payload.availableWithKey).toHaveLength(3);
      expect(conn.getStderr()).toBe("");
    } finally {
      await conn.close();
    }
  });

  it.each([
    ["--packs geo,mobility flag", { args: ["--packs", "geo,mobility"] }],
    ["DE_MCP_PACKS=geo,mobility env", { env: { DE_MCP_PACKS: "geo,mobility" } }],
  ])("lists exactly 6 tools over StdioClientTransport with %s", async (_label, clientOptions) => {
    const conn = await connectStdioClient(clientOptions);
    try {
      const { tools } = await conn.client.listTools();
      expect(tools).toHaveLength(6);
      expect(tools.map((tool) => tool.name)).toEqual([
        "de_lookup_postcode",
        "de_geocode",
        "de_public_holidays",
        "de_school_holidays",
        "de_autobahn_status",
        "de_electricity_grid",
      ]);
      expect(conn.getStderr()).toBe("");
    } finally {
      await conn.close();
    }
  });

  it("unlocks de_fuel_prices (17 tools) over StdioClientTransport with TANKERKOENIG_API_KEY without leaking the key in de://status", async () => {
    const secret = "tk-live-stdio-secret-999";
    const conn = await connectStdioClient({ env: { TANKERKOENIG_API_KEY: secret } });
    try {
      const { tools } = await conn.client.listTools();
      expect(tools).toHaveLength(17);
      expect(tools.map((tool) => tool.name)).toContain("de_fuel_prices");

      const { rawText, payload } = await readStatusResource(conn.client);
      expect(payload.toolCount).toBe(17);
      expect(payload.activePacks).toContain("keyed");
      expect(payload.availableWithKey.map((item) => item.tool)).toEqual([
        "de_bundestag_bills",
        "de_lobbyregister",
      ]);
      expect(rawText).not.toContain(secret);
      expect(conn.getStderr()).toBe("");
    } finally {
      await conn.close();
    }
  });
});
