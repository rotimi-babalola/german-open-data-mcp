import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "..");
const siteDir = resolve(repoRoot, "site");
const siteDistIndex = resolve(siteDir, "dist/index.html");
const astroMarker = resolve(siteDir, "node_modules/astro/package.json");
const siteLockfile = resolve(siteDir, "package-lock.json");
const installedLockfile = resolve(siteDir, "node_modules/.package-lock.json");
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

type SiteScriptAction = "build" | "check";

function parseArgs(argv: readonly string[]): { action: SiteScriptAction; ifStale: boolean } {
  let action: SiteScriptAction = "build";
  let ifStale = false;

  for (const arg of argv) {
    if (arg === "build" || arg === "check") {
      action = arg;
    } else if (arg === "--if-stale") {
      ifStale = true;
    } else {
      console.error(
        `Unsupported site script argument "${arg}". Expected build, check, or --if-stale.`,
      );
      process.exit(1);
    }
  }

  return { action, ifStale };
}

function latestMtimeMs(targetPath: string): number {
  if (!existsSync(targetPath)) {
    return 0;
  }
  const stat = statSync(targetPath);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  let latest = stat.mtimeMs;
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    const childLatest = latestMtimeMs(resolve(targetPath, entry.name));
    if (childLatest > latest) {
      latest = childLatest;
    }
  }
  return latest;
}

function isSiteDistFresh(): boolean {
  if (!existsSync(siteDistIndex)) {
    return false;
  }
  const builtMtime = statSync(siteDistIndex).mtimeMs;
  const sourceInputs = [
    resolve(siteDir, "src"),
    resolve(siteDir, "public"),
    resolve(siteDir, "astro.config.mjs"),
    resolve(siteDir, "site.config.json"),
    siteLockfile,
    resolve(repoRoot, "src/core/config.ts"),
    resolve(repoRoot, "src/core/http.ts"),
    resolve(repoRoot, "src/server.ts"),
  ];
  return builtMtime >= Math.max(...sourceInputs.map(latestMtimeMs));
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

const { action, ifStale } = parseArgs(process.argv.slice(2));

if (action === "build" && ifStale && isSiteDistFresh()) {
  process.exit(0);
}

if (needsSiteInstall()) {
  runNpm(["--prefix", "site", "ci", "--no-audit", "--no-fund"]);
}

runNpm(["--prefix", "site", "run", action]);
