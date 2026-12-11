import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const tsupCliPath = resolve(repoRoot, "node_modules/tsup/dist/cli-default.js");

export default function setup(): void {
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
}
