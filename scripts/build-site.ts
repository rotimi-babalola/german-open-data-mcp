import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "..");
const astroMarker = resolve(repoRoot, "site/node_modules/astro/package.json");
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

function runNpm(args: readonly string[]): void {
  const result = spawnSync(npmBin, [...args], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      ASTRO_TELEMETRY_DISABLED: "1",
    },
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (!existsSync(astroMarker)) {
  runNpm(["--prefix", "site", "ci", "--no-audit", "--no-fund"]);
}

runNpm(["--prefix", "site", "run", "build"]);
