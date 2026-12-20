import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatHelpText, isMainModule, runCli, type CliIo } from "../../src/cli.js";
import { DEFAULT_VERSION } from "../../src/core/http.js";

function createTestIo() {
  const stdin = new PassThrough();
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  const stdout = new PassThrough();
  stdout.setEncoding("utf8");
  stdout.on("data", (chunk: string) => stdoutChunks.push(chunk));

  const stderr = new PassThrough();
  stderr.setEncoding("utf8");
  stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

  const signalTarget = new EventEmitter();
  const io: CliIo = { stdin, stdout, stderr, signalTarget };

  return {
    io,
    stdin,
    stdout,
    stderr,
    signalTarget,
    getStdout: () => stdoutChunks.join(""),
    getStderr: () => stderrChunks.join(""),
  };
}

describe("CLI entrypoint guard (isMainModule)", () => {
  const tempDirs: string[] = [];

  function createFixtureDir() {
    const dir = mkdtempSync(join(tmpdir(), "de-mcp-cli-guard-"));
    tempDirs.push(dir);
    const cliFile = join(dir, "cli.js");
    const otherFile = join(dir, "other.js");
    const symlinkFile = join(dir, "german-open-data-mcp");
    writeFileSync(cliFile, "// cli\n");
    writeFileSync(otherFile, "// other\n");
    symlinkSync(cliFile, symlinkFile);
    return { dir, cliFile, otherFile, symlinkFile, moduleUrl: pathToFileURL(cliFile).href };
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("matches explicit .js path", () => {
    const { cliFile, moduleUrl } = createFixtureDir();
    expect(isMainModule(cliFile, moduleUrl)).toBe(true);
  });

  it("matches extensionless path even when a sibling directory shares the basename", () => {
    const { dir, moduleUrl } = createFixtureDir();
    const extensionlessPath = join(dir, "cli");
    expect(isMainModule(extensionlessPath, moduleUrl)).toBe(true);

    mkdirSync(extensionlessPath);
    expect(isMainModule(extensionlessPath, moduleUrl)).toBe(true);
  });

  it("matches symlink path pointing to the module", () => {
    const { symlinkFile, moduleUrl } = createFixtureDir();
    expect(isMainModule(symlinkFile, moduleUrl)).toBe(true);
  });

  it("rejects unrelated, missing, or undefined argv1 paths", () => {
    const { dir, otherFile, moduleUrl } = createFixtureDir();
    expect(isMainModule(otherFile, moduleUrl)).toBe(false);
    expect(isMainModule(join(dir, "missing"), moduleUrl)).toBe(false);
    expect(isMainModule(undefined, moduleUrl)).toBe(false);
  });
});

describe("CLI runner (runCli)", () => {
  it.each(["--help", "-h"])(
    "prints usage, flags, defaults, env vars, and examples to stdout with exit 0 for %s",
    async (flag) => {
      const harness = createTestIo();
      const exitCode = await runCli({ argv: [flag], env: {}, io: harness.io });

      expect(exitCode).toBe(0);
      expect(harness.getStderr()).toBe("");
      const output = harness.getStdout();
      expect(output).toBe(formatHelpText());
      for (const expected of [
        "--packs",
        "--transport",
        "--port",
        "--host",
        "--help",
        "-h",
        "--version",
        "-v",
        "3333",
        "127.0.0.1",
        "stdio",
        "DE_MCP_PACKS",
        "DE_MCP_TRANSPORT",
        "DE_MCP_PORT",
        "TANKERKOENIG_API_KEY",
        "BUNDESTAG_DIP_API_KEY",
        "LOBBYREGISTER_API_KEY",
      ]) {
        expect(output).toContain(expected);
      }
    },
  );

  it.each(["--version", "-v"])(
    "prints the server version string to stdout with zero stderr and exit 0 for %s",
    async (flag) => {
      const harness = createTestIo();
      const exitCode = await runCli({ argv: [flag], env: {}, io: harness.io });

      expect(exitCode).toBe(0);
      expect(harness.getStderr()).toBe("");
      expect(harness.getStdout()).toBe(`${DEFAULT_VERSION}\n`);
    },
  );

  it.each([
    ["unknown flag", ["--bogus-flag"]],
    ["unknown pack name", ["--packs", "geo,not-a-pack"]],
    ["invalid port", ["--port", "99999"]],
  ])(
    "exits 1 with clear stderr message, --help hint, and zero stdout on %s",
    async (_label, argv) => {
      const harness = createTestIo();
      const exitCode = await runCli({ argv, env: {}, io: harness.io });

      expect(exitCode).toBe(1);
      expect(harness.getStdout()).toBe("");
      expect(harness.getStderr()).toContain("Error:");
      expect(harness.getStderr()).toContain("--help");
    },
  );

  it("redacts active environment secrets from ConfigValidationError messages on stderr", async () => {
    const secret = "tk-super-secret-value-42";
    const harness = createTestIo();
    const exitCode = await runCli({
      argv: ["--packs", secret],
      env: { TANKERKOENIG_API_KEY: secret },
      io: harness.io,
    });

    expect(exitCode).toBe(1);
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).not.toContain(secret);
    expect(harness.getStderr()).toContain("[REDACTED]");
    expect(harness.getStderr()).toContain("--help");
  });

  it.each([
    [
      "CLI flags (--transport http --port 0 --host 127.0.0.1)",
      ["--transport", "http", "--port", "0", "--host", "127.0.0.1"],
      {},
    ],
    [
      "env vars (DE_MCP_TRANSPORT=http, DE_MCP_PORT=0)",
      [],
      { DE_MCP_TRANSPORT: "http", DE_MCP_PORT: "0" },
    ],
  ])(
    "launches the local HTTP server via %s, serves /healthz with zero stdout, and exits 0 cleanly on SIGINT/SIGTERM",
    async (_label, argv, env) => {
      const harness = createTestIo();
      const runPromise = runCli({ argv, env, io: harness.io });

      await vi.waitFor(() => {
        expect(harness.getStderr()).toContain("/mcp");
      });

      const match = harness.getStderr().match(/http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
      expect(match).not.toBeNull();
      const baseUrl = `http://127.0.0.1:${match![1]}`;

      const healthz = await fetch(`${baseUrl}/healthz`);
      expect(healthz.status).toBe(200);
      expect(await healthz.json()).toEqual({
        status: "ok",
        version: DEFAULT_VERSION,
        tools: 16,
      });

      harness.signalTarget.emit("SIGINT");
      harness.signalTarget.emit("SIGTERM");

      expect(await runPromise).toBe(0);
      expect(harness.getStdout()).toBe("");
      expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
      expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
    },
  );

  it("redacts active secrets on HTTP startup failure and cleans up signal listeners", async () => {
    const secret = "tk-http-startup-secret-404";
    const harness = createTestIo();

    const exitCode = await runCli({
      argv: ["--transport", "http", "--port", "0"],
      env: { TANKERKOENIG_API_KEY: secret },
      io: harness.io,
      startHttp: async () => {
        throw new Error(`Bind failed with ${secret}`);
      },
    });

    expect(exitCode).toBe(1);
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toContain("Error:");
    expect(harness.getStderr()).toContain("[REDACTED]");
    expect(harness.getStderr()).not.toContain(secret);
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
  });

  it("shuts down HTTP server cleanly once startup resolves if a signal fires during bind", async () => {
    const harness = createTestIo();
    const closeSpy = vi.fn(async () => {});
    let resolveBind!: () => void;
    const bindPending = new Promise<void>((resolve) => {
      resolveBind = resolve;
    });
    let bindStarted = false;

    const runPromise = runCli({
      argv: ["--transport", "http", "--port", "0"],
      env: {},
      io: harness.io,
      startHttp: async () => {
        bindStarted = true;
        await bindPending;
        return {
          url: "http://127.0.0.1:43210",
          close: closeSpy,
        };
      },
    });

    await vi.waitFor(() => {
      expect(bindStarted).toBe(true);
    });

    harness.signalTarget.emit("SIGTERM");
    expect(closeSpy).not.toHaveBeenCalled();

    resolveBind();

    expect(await runPromise).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(harness.getStdout()).toBe("");
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
  });

  it("connects McpServer over StdioServerTransport, responds to MCP initialize on stdout, and exits 0 on stdin EOF", async () => {
    const harness = createTestIo();
    const runPromise = runCli({ argv: [], env: {}, io: harness.io });

    const responseLinePromise = new Promise<string>((resolve) => {
      let buffer = "";
      const onData = (chunk: string) => {
        buffer += chunk;
        const nlIdx = buffer.indexOf("\n");
        if (nlIdx !== -1) {
          harness.stdout.off("data", onData);
          resolve(buffer.slice(0, nlIdx));
        }
      };
      harness.stdout.on("data", onData);
    });

    harness.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "cli-unit-test", version: "0.1.0" },
        },
      })}\n`,
    );

    const response = JSON.parse(await responseLinePromise) as {
      jsonrpc: string;
      id: number;
      result?: { serverInfo?: { name: string; version: string } };
    };
    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe(1);
    expect(response.result?.serverInfo).toEqual({
      name: "german-open-data-mcp",
      version: DEFAULT_VERSION,
    });

    harness.stdin.end();
    const exitCode = await runPromise;

    expect(exitCode).toBe(0);
    expect(harness.getStderr()).toBe("");
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "triggers idempotent graceful shutdown on %s, removes listeners, and closes the server once",
    async (signal) => {
      const harness = createTestIo();
      const closeSpy = vi.fn(async () => {});
      const connectSpy = vi.fn(async () => {});

      const runPromise = runCli({
        argv: [],
        env: {},
        io: harness.io,
        createServer: () => ({ connect: connectSpy, close: closeSpy }),
      });

      await vi.waitFor(() => {
        expect(connectSpy).toHaveBeenCalledTimes(1);
      });

      harness.signalTarget.emit(signal);
      harness.signalTarget.emit("SIGINT");
      harness.signalTarget.emit("SIGTERM");
      harness.stdin.end();

      expect(await runPromise).toBe(0);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(harness.getStdout()).toBe("");
      expect(harness.getStderr()).toBe("");
      expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
      expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
    },
  );

  it("redacts active secrets on runtime startup failure, writes strictly to stderr, and cleans up listeners", async () => {
    const secret = "dip-startup-secret-777";
    const harness = createTestIo();
    const closeSpy = vi.fn(async () => {});

    const exitCode = await runCli({
      argv: [],
      env: { BUNDESTAG_DIP_API_KEY: secret },
      io: harness.io,
      createServer: () => ({
        connect: vi.fn(async () => {
          throw new Error(`Startup failed with ${secret}`);
        }),
        close: closeSpy,
      }),
    });

    expect(exitCode).toBe(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toContain("Error:");
    expect(harness.getStderr()).toContain("[REDACTED]");
    expect(harness.getStderr()).not.toContain(secret);
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
    expect(harness.stdin.listenerCount("end")).toBe(0);
    expect(harness.stdin.listenerCount("close")).toBe(0);
  });

  it("cleans up listeners and skips close when server.connect throws synchronously", async () => {
    const secret = "tk-sync-throw-secret-321";
    const harness = createTestIo();
    const closeSpy = vi.fn(async () => {});

    const exitCode = await runCli({
      argv: [],
      env: { TANKERKOENIG_API_KEY: secret },
      io: harness.io,
      createServer: () => ({
        connect: () => {
          throw new Error(`Sync failure with ${secret}`);
        },
        close: closeSpy,
      }),
    });

    expect(exitCode).toBe(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toContain("Error:");
    expect(harness.getStderr()).toContain("[REDACTED]");
    expect(harness.getStderr()).not.toContain(secret);
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
    expect(harness.stdin.listenerCount("end")).toBe(0);
    expect(harness.stdin.listenerCount("close")).toBe(0);
  });

  it("exits cleanly without hanging when transport closes itself while stdin remains open", async () => {
    const harness = createTestIo();
    const closeSpy = vi.fn(async () => {});
    let capturedTransport: StdioServerTransport | undefined;

    const runPromise = runCli({
      argv: [],
      env: {},
      io: harness.io,
      createServer: () => ({
        connect: async (transport) => {
          capturedTransport = transport;
          await transport.start();
        },
        close: closeSpy,
      }),
    });

    await vi.waitFor(() => {
      expect(capturedTransport).toBeDefined();
    });

    await capturedTransport?.close();

    expect(await runPromise).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toBe("");
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
    expect(harness.stdin.listenerCount("end")).toBe(0);
    expect(harness.stdin.listenerCount("close")).toBe(0);
  });

  it("writes redacted transport errors to stderr when transport.onerror fires", async () => {
    const secret = "lobby-transport-secret-555";
    const harness = createTestIo();
    let capturedTransport: StdioServerTransport | undefined;

    const runPromise = runCli({
      argv: [],
      env: { LOBBYREGISTER_API_KEY: secret },
      io: harness.io,
      createServer: () => ({
        connect: async (transport) => {
          capturedTransport = transport;
          await transport.start();
        },
        close: async () => {
          await capturedTransport?.close();
        },
      }),
    });

    await vi.waitFor(() => {
      expect(capturedTransport).toBeDefined();
    });

    capturedTransport?.onerror?.(new Error(`Malformed frame containing ${secret}`));
    harness.stdin.end();

    expect(await runPromise).toBe(0);
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toContain("Transport error:");
    expect(harness.getStderr()).toContain("[REDACTED]");
    expect(harness.getStderr()).not.toContain(secret);
  });

  it("shuts down cleanly once connect resolves if a signal fires while connect is pending", async () => {
    const harness = createTestIo();
    const closeSpy = vi.fn(async () => {});
    let resolveConnect!: () => void;
    const connectStarted = new Promise<void>((resolve) => {
      resolveConnect = resolve;
    });
    let connectInvoked = false;

    const runPromise = runCli({
      argv: [],
      env: {},
      io: harness.io,
      createServer: () => ({
        connect: async () => {
          connectInvoked = true;
          await connectStarted;
        },
        close: closeSpy,
      }),
    });

    await vi.waitFor(() => {
      expect(connectInvoked).toBe(true);
    });

    harness.signalTarget.emit("SIGINT");
    expect(closeSpy).not.toHaveBeenCalled();

    resolveConnect();

    expect(await runPromise).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toBe("");
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
  });

  it("redacts active secrets on stderr if server.close rejects during shutdown", async () => {
    const secret = "dip-shutdown-secret-888";
    const harness = createTestIo();
    const connectSpy = vi.fn(async () => {});

    const runPromise = runCli({
      argv: [],
      env: { BUNDESTAG_DIP_API_KEY: secret },
      io: harness.io,
      createServer: () => ({
        connect: connectSpy,
        close: async () => {
          throw new Error(`Close failed with ${secret}`);
        },
      }),
    });

    await vi.waitFor(() => {
      expect(connectSpy).toHaveBeenCalledTimes(1);
    });

    harness.signalTarget.emit("SIGTERM");

    expect(await runPromise).toBe(0);
    expect(harness.getStdout()).toBe("");
    expect(harness.getStderr()).toContain("Error during shutdown:");
    expect(harness.getStderr()).toContain("[REDACTED]");
    expect(harness.getStderr()).not.toContain(secret);
    expect(harness.signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(harness.signalTarget.listenerCount("SIGTERM")).toBe(0);
  });
});
