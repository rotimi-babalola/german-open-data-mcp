import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "../../src/core/http.js";
import { SERVER_NAME } from "../../src/server.js";
import { DIST_CLI_PATH, REPO_ROOT, ensureCliBuilt } from "../helpers/build-cli.js";

const PACKAGE_JSON_PATH = resolve(REPO_ROOT, "package.json");
const LICENSE_PATH = resolve(REPO_ROOT, "LICENSE");

const EXPECTED_AUTHOR = "Rotimi Babalola";
const EXPECTED_KEYWORDS = [
  "mcp",
  "model-context-protocol",
  "germany",
  "open-data",
  "bund-dev",
  "dwd",
  "vies",
  "smard",
  "autobahn",
  "cloudflare-workers",
  "eu",
  "dach",
] as const;

const EXPECTED_RUNTIME_DEPENDENCIES = ["@modelcontextprotocol/sdk", "zod"] as const;
const EXPECTED_FILES_WHITELIST = ["dist", "README.md", "LICENSE"] as const;
const ALLOWED_ROOT_PACK_ENTRIES = new Set(["package.json", "README.md", "LICENSE"]);

const FORBIDDEN_PACK_PATTERNS = [
  /^src\//,
  /^tests\//,
  /(^|\/)fixtures\//,
  /^docs\//,
  /^assets\//,
  /^\.github\//,
  /^\.wrangler\//,
  /^coverage\//,
  /^SPEC-/,
  /^AGENTS\.md$/,
  /^CAPABILITY-MAP\.md$/,
  /(^|\/)\.env(\.|$)/,
  /(^|\/)\.dev\.vars(\.|$)/,
  /\.(pem|key)$/i,
  /^wrangler\./,
  /^tsconfig.*\.json$/,
  /^(vitest|eslint|tsup)\.config\./,
] as const;

const IdentityManifestSchema = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string().min(1),
  license: z.string(),
});

const AuthorManifestSchema = z.object({
  author: z.string().min(1),
});

const LinksManifestSchema = z.object({
  homepage: z.string().url(),
  repository: z.object({
    type: z.string(),
    url: z.string(),
  }),
  bugs: z.object({
    url: z.string().url(),
  }),
});

const KeywordsManifestSchema = z.object({
  keywords: z.array(z.string().min(1)),
});

const BoundaryManifestSchema = z.object({
  type: z.string(),
  engines: z.record(z.string(), z.string()),
  bin: z.record(z.string(), z.string()),
  files: z.array(z.string()),
  dependencies: z.record(z.string(), z.string()),
});

const NpmPackEntrySchema = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  mode: z.number().int().nonnegative(),
});

const NpmPackResultSchema = z.array(
  z.object({
    name: z.string(),
    version: z.string(),
    files: z.array(NpmPackEntrySchema),
  }),
);

type NpmPackResult = z.infer<typeof NpmPackResultSchema>[number];

function readRawPackageJson(): unknown {
  return JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8")) as unknown;
}

function runNpmPackDryRun(cacheDir: string): NpmPackResult {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmBin, ["pack", "--dry-run", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      npm_config_cache: cacheDir,
      npm_config_loglevel: "error",
      npm_config_update_notifier: "false",
    },
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `npm pack --dry-run --json failed (exit ${String(result.status)}):\n${result.stdout}\n${result.stderr}`,
    );
  }

  const parsed = NpmPackResultSchema.parse(JSON.parse(result.stdout) as unknown);
  const firstResult = parsed[0];
  if (!firstResult || parsed.length !== 1) {
    throw new Error(`Expected exactly 1 npm pack result, got ${String(parsed.length)}`);
  }

  return firstResult;
}

describe("npm package discovery metadata and tarball packaging contract", () => {
  let npmCacheDir = "";
  let packResult: NpmPackResult;

  beforeAll(() => {
    ensureCliBuilt();
    npmCacheDir = mkdtempSync(join(tmpdir(), "de-mcp-npm-pack-cache-"));
    packResult = runNpmPackDryRun(npmCacheDir);
  });

  afterAll(() => {
    if (npmCacheDir) {
      rmSync(npmCacheDir, { recursive: true, force: true });
    }
  });

  describe("package.json discovery metadata and release boundary", () => {
    it("matches server identity, version, description, and MIT license", () => {
      const manifest = IdentityManifestSchema.parse(readRawPackageJson());

      expect(manifest.name).toBe(SERVER_NAME);
      expect(manifest.version).toBe(DEFAULT_VERSION);
      expect(manifest.description.trim().length).toBeGreaterThan(20);
      expect(manifest.license).toBe("MIT");
    });

    it("declares author matching the MIT LICENSE copyright holder", () => {
      const manifest = AuthorManifestSchema.parse(readRawPackageJson());
      const licenseText = readFileSync(LICENSE_PATH, "utf8");

      expect(manifest.author).toBe(EXPECTED_AUTHOR);
      expect(licenseText).toContain(`Copyright (c)`);
      expect(licenseText).toContain(manifest.author);
    });

    it("declares repository, homepage, and bugs URLs pointing to the canonical GitHub repo", () => {
      const manifest = LinksManifestSchema.parse(readRawPackageJson());

      expect(manifest.repository).toEqual({
        type: "git",
        url: `git+${PROJECT_REPO_URL}.git`,
      });
      expect(manifest.homepage).toBe(`${PROJECT_REPO_URL}#readme`);
      expect(manifest.bugs).toEqual({
        url: `${PROJECT_REPO_URL}/issues`,
      });
    });

    it("declares all required high-signal npm discovery keywords without duplicates", () => {
      const manifest = KeywordsManifestSchema.parse(readRawPackageJson());

      expect(manifest.keywords).toEqual([...EXPECTED_KEYWORDS]);
      expect(new Set(manifest.keywords).size).toBe(manifest.keywords.length);
      for (const keyword of manifest.keywords) {
        expect(keyword).toBe(keyword.trim().toLowerCase());
      }
    });

    it("preserves ESM type, Node >=20 engine, CLI bin entrypoint, files whitelist, and strict runtime dependencies", () => {
      const manifest = BoundaryManifestSchema.parse(readRawPackageJson());

      expect(manifest.type).toBe("module");
      expect(manifest.engines).toEqual({ node: ">=20.0.0" });
      expect(manifest.bin).toEqual({ [SERVER_NAME]: "dist/cli.js" });
      expect(manifest.files).toEqual([...EXPECTED_FILES_WHITELIST]);
      expect(Object.keys(manifest.dependencies).sort()).toEqual([...EXPECTED_RUNTIME_DEPENDENCIES]);
    });
  });

  describe("npm pack --dry-run --json tarball contract", () => {
    it("packs only compiled dist artifacts, README.md, LICENSE, and package.json", () => {
      expect(packResult.name).toBe(SERVER_NAME);
      expect(packResult.version).toBe(DEFAULT_VERSION);

      const packedPaths = packResult.files.map((entry) => entry.path);

      expect(packedPaths).toContain("package.json");
      expect(packedPaths).toContain("README.md");
      expect(packedPaths).toContain("LICENSE");
      expect(packedPaths).toContain("dist/cli.js");
      expect(packedPaths).toContain("dist/cli.d.ts");

      const unexpectedEntries = packedPaths.filter(
        (entryPath) => !ALLOWED_ROOT_PACK_ENTRIES.has(entryPath) && !entryPath.startsWith("dist/"),
      );
      expect(unexpectedEntries).toEqual([]);
    });

    it("excludes source code, tests, fixtures, docs/assets, config files, and secret/env files", () => {
      const packedPaths = packResult.files.map((entry) => entry.path);
      const forbiddenMatches = packedPaths.filter((entryPath) =>
        FORBIDDEN_PACK_PATTERNS.some((pattern) => pattern.test(entryPath)),
      );

      expect(forbiddenMatches).toEqual([]);
    });

    it("packs the compiled CLI binary with non-zero size and executable permissions", () => {
      const cliEntry = packResult.files.find((entry) => entry.path === "dist/cli.js");

      expect(cliEntry).toBeDefined();
      expect(cliEntry?.size).toBeGreaterThan(0);
      if (process.platform !== "win32") {
        expect((cliEntry?.mode ?? 0) & 0o111).toBeGreaterThan(0);
      }
    });
  });

  describe("compiled CLI entrypoint contract", () => {
    it("starts with a single #!/usr/bin/env node shebang and has executable permissions", () => {
      const manifest = BoundaryManifestSchema.parse(readRawPackageJson());
      const binRelativePath = manifest.bin[SERVER_NAME];
      expect(binRelativePath).toBe("dist/cli.js");

      const binPath = resolve(REPO_ROOT, binRelativePath ?? "");
      expect(existsSync(binPath)).toBe(true);

      const content = readFileSync(binPath, "utf8");
      const [firstLine] = content.split(/\r?\n/);

      expect(firstLine).toBe("#!/usr/bin/env node");
      expect(content.match(/^#!.*$/gm)).toEqual(["#!/usr/bin/env node"]);

      if (process.platform !== "win32") {
        expect(statSync(binPath).mode & 0o111).toBeGreaterThan(0);
      }
    });

    it("exits 0 on --help with usage output and zero stderr", () => {
      const result = spawnSync(process.execPath, [DIST_CLI_PATH, "--help"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(SERVER_NAME);
      expect(result.stdout).toContain("--packs");
    });

    it("exits 0 on --version with exact server version and zero stderr", () => {
      const result = spawnSync(process.execPath, [DIST_CLI_PATH, "--version"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(`${DEFAULT_VERSION}\n`);
    });
  });
});
