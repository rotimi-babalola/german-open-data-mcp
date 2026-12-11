import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const distCliPath = resolve(repoRoot, "dist/cli.js");
const distCliExtensionlessPath = resolve(repoRoot, "dist/cli");
const distDtsPath = resolve(repoRoot, "dist/cli.d.ts");

describe("built CLI & package script boundary", () => {
  it("emits dist/cli.js with a single Node shebang and TypeScript declarations", () => {
    expect(existsSync(distCliPath)).toBe(true);
    expect(existsSync(distDtsPath)).toBe(true);

    const content = readFileSync(distCliPath, "utf8");
    const [firstLine] = content.split(/\r?\n/);

    expect(firstLine).toBe("#!/usr/bin/env node");
    expect(content.match(/^#!.*$/gm)).toEqual(["#!/usr/bin/env node"]);
  });

  it.each([
    ["explicit .js path", distCliPath],
    ["extensionless path", distCliExtensionlessPath],
  ])(
    "executes cleanly via %s under Node 20+ with zero stdout or stderr pollution",
    (_label, targetPath) => {
      const runResult = spawnSync(process.execPath, [targetPath], {
        cwd: repoRoot,
        encoding: "utf8",
      });

      expect(runResult.error).toBeUndefined();
      expect(runResult.status).toBe(0);
      expect(runResult.stdout).toBe("");
      expect(runResult.stderr).toBe("");
    },
  );
});
