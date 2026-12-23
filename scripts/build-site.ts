import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "..");
const astroMarker = resolve(repoRoot, "site/node_modules/astro/package.json");
const siteLockfile = resolve(repoRoot, "site/package-lock.json");
const installedLockfile = resolve(repoRoot, "site/node_modules/.package-lock.json");
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

type SiteScriptAction = "build" | "check";

function parseAction(rawAction: string | undefined): SiteScriptAction {
  if (rawAction === undefined || rawAction === "build") {
    return "build";
  }
  if (rawAction === "check") {
    return "check";
  }
  console.error(`Unsupported site action "${rawAction}". Expected "build" or "check".`);
  process.exit(1);
}

function needsSiteInstall(): boolean {
  if (!existsSync(astroMarker) || !existsSync(installedLockfile)) {
    return true;
  }
  if (!existsSync(siteLockfile)) {
    return false;
  }
  return statSync(siteLockfile).mtimeMs > statSync(installedLockfile).mtimeMs;
}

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

const action = parseAction(process.argv[2]);

if (needsSiteInstall()) {
  runNpm(["--prefix", "site", "ci", "--no-audit", "--no-fund"]);
}

runNpm(["--prefix", "site", "run", action]);
