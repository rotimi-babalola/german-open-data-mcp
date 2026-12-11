import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const distCliPath = resolve(repoRoot, "dist/cli.js");
const distDtsPath = resolve(repoRoot, "dist/cli.d.ts");

describe("built CLI & package script boundary", () => {
  beforeAll(() => {
    const buildResult = spawnSync("npm", ["run", "build"], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    if (buildResult.status !== 0) {
      throw new Error(
        `npm run build failed (exit ${String(buildResult.status)}):\n${buildResult.stdout}\n${buildResult.stderr}`,
      );
    }
  }, 30_000);

  it("emits dist/cli.js with a single Node shebang and TypeScript declarations", () => {
    expect(existsSync(distCliPath)).toBe(true);
    expect(existsSync(distDtsPath)).toBe(true);

    const content = readFileSync(distCliPath, "utf8");
    const [firstLine] = content.split(/\r?\n/);

    expect(firstLine).toBe("#!/usr/bin/env node");
    expect(content.match(/^#!.*$/gm)).toEqual(["#!/usr/bin/env node"]);
  });

  it("executes cleanly under Node 20+ with zero stdout or stderr pollution", () => {
    const runResult = spawnSync(process.execPath, [distCliPath], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(runResult.error).toBeUndefined();
    expect(runResult.status).toBe(0);
    expect(runResult.stdout).toBe("");
    expect(runResult.stderr).toBe("");
  });
});
