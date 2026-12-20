import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formatHelpText } from "../../src/cli.js";
import {
  ALL_PACK_NAMES,
  KEY_ENV_VARS,
  KEY_HEADERS,
  PACKS_HEADER,
  parsePacksList,
  resolveRequestConfig,
} from "../../src/core/config.js";
import { PROJECT_REPO_URL } from "../../src/core/http.js";
import { DEFAULT_HOST_RATE_LIMITS } from "../../src/core/rate-limiter.js";
import {
  BUNDESTAG_DIP_DOCS_URL,
  LOBBYREGISTER_DOCS_URL,
  TANKERKOENIG_DOCS_URL,
} from "../../src/packs/keyed-optional/index.js";
import {
  ALL_TOOL_PACKS,
  SERVER_NAME,
  STATUS_RESOURCE_URI,
  assembleMcpServer,
} from "../../src/server.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const README_PATH = resolve(REPO_ROOT, "README.md");
const PACKAGE_JSON_PATH = resolve(REPO_ROOT, "package.json");

const CANONICAL_RAW_PREFIX = `${PROJECT_REPO_URL.replace(
  "https://github.com/",
  "https://raw.githubusercontent.com/",
)}/main/`;

const MAX_DEMO_ASSET_BYTES = 50_000;
const MCP_SERVER_ENTRY_KEY = "german-open-data";

const PackageManifestSubsetSchema = z.object({
  files: z.array(z.string()),
  scripts: z.record(z.string(), z.string()),
});

const McpServerEntrySchema = z
  .object({
    url: z.string().min(1).optional(),
    serverUrl: z.string().min(1).optional(),
    type: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  })
  .refine(
    (entry) =>
      entry.url !== undefined ||
      entry.serverUrl !== undefined ||
      (entry.command !== undefined && entry.args !== undefined),
    { message: "MCP server config must specify url, serverUrl, or command + args." },
  );

const McpClientConfigSchema = z
  .object({
    mcpServers: z.record(z.string(), McpServerEntrySchema).optional(),
    servers: z.record(z.string(), McpServerEntrySchema).optional(),
  })
  .refine((doc) => doc.mcpServers !== undefined || doc.servers !== undefined, {
    message: "MCP client config must define top-level mcpServers or servers.",
  });

type McpServerEntry = z.infer<typeof McpServerEntrySchema>;

interface ParsedClientConfigEntry {
  isVsCode: boolean;
  config: McpServerEntry;
}

function extractParsedClientConfigs(markdown: string): ParsedClientConfigEntry[] {
  const regex = /```json[ \t]*\r?\n([\s\S]*?)```/g;
  const entries: ParsedClientConfigEntry[] = [];
  let match: RegExpExecArray | null;
  let blockNumber = 0;

  while ((match = regex.exec(markdown)) !== null) {
    blockNumber += 1;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(match[1] ?? "") as unknown;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Invalid JSON in README fenced json block #${String(blockNumber)}: ${detail}`,
      );
    }

    const doc = McpClientConfigSchema.parse(parsedJson);
    const isVsCode = doc.servers !== undefined;
    const container = doc.mcpServers ?? doc.servers;
    const entry = container?.[MCP_SERVER_ENTRY_KEY];

    if (entry === undefined) {
      throw new Error(
        `README fenced json block #${String(blockNumber)} is missing "${MCP_SERVER_ENTRY_KEY}" entry.`,
      );
    }

    entries.push({ isVsCode, config: entry });
  }

  return entries;
}

function extractCliFlagsFromHelp(helpText: string): string[] {
  const optionsSection = helpText.split("Options:")[1]?.split("Environment variables:")[0] ?? "";
  const matches = optionsSection.match(/(?:^|\s)(--[a-z][a-z0-9-]*|-[a-z])\b/gm) ?? [];
  return [...new Set(matches.map((token) => token.trim()))].sort();
}

function extractEnvVarsFromHelp(helpText: string): string[] {
  const envSection = helpText.split("Environment variables:")[1]?.split("Examples:")[0] ?? "";
  const matches = [...envSection.matchAll(/^\s+([A-Z][A-Z0-9_]+)\s/gm)].map(
    (match) => match[1] ?? "",
  );
  return [...new Set(matches.filter((name) => name.length > 0))].sort();
}

describe("README documentation contract", () => {
  const readme = readFileSync(README_PATH, "utf8");
  const helpText = formatHelpText();
  const packageManifest = PackageManifestSubsetSchema.parse(
    JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8")) as unknown,
  );
  const parsedConfigs = extractParsedClientConfigs(readme);

  describe("outcome-first positioning, bilingual summary, and workflow showcase", () => {
    it("removes the temporary work-in-progress banner", () => {
      expect(readme).not.toMatch(/actively being built/i);
      expect(readme).not.toMatch(/Project status & specs/i);
    });

    it("leads with outcome-first framing, attribution envelope, and all four target audiences near the top", () => {
      const topSection = readme.slice(0, 4_500);

      expect(topSection).toContain("16 zero-key");
      expect(topSection).toContain("{ source, retrievedAt, cached }");
      expect(topSection).toMatch(/Who It['’]s For/i);
      expect(topSection).toMatch(/living in or traveling through Germany/i);
      expect(topSection).toMatch(/freelancers/i);
      expect(topSection).toMatch(/journalists/i);
      expect(topSection).toMatch(/AI agent builders/i);
    });

    it("includes a concise German (DE) summary with high-signal DACH discovery keywords near the top", () => {
      const topSection = readme.slice(0, 4_500);

      expect(topSection).toMatch(/Deutsch|Kurzüberblick/i);
      for (const keyword of [
        "DWD",
        "NINA",
        "Autobahn",
        "SMARD",
        "USt-IdNr.",
        "OpenPLZ",
        "Feiertage",
        "Tagesschau",
        "Abgeordnetenwatch",
      ]) {
        expect(topSection).toContain(keyword);
      }
    });

    it("includes a 'Try asking your AI...' section near the top with all 6 multi-tool workflow prompts", () => {
      const showcaseIndex = readme.search(/##\s+Try asking your AI/i);
      const localSetupIndex = readme.search(/##\s+.*Local `npx`/i);

      expect(showcaseIndex).toBeGreaterThan(-1);
      expect(localSetupIndex).toBeGreaterThan(showcaseIndex);

      for (const workflow of [
        "Road-Trip Co-Pilot",
        "EU Invoice & VAT Check",
        "Daily City Morning Briefing",
        "Energy & Grid Analysis",
        "Civic & Policy Research Desk",
        "Pre-Trip Check",
      ]) {
        expect(readme).toContain(workflow);
      }
    });

    it("embeds a lightweight visual demo asset via canonical GitHub raw URL excluded from the npm tarball allowlist", () => {
      const imageMatches = [...readme.matchAll(/!\[[^\]]+\]\((https:\/\/[^)\s]+)\)/g)];
      const rawDemoMatch = imageMatches.find((match) =>
        (match[1] ?? "").startsWith(CANONICAL_RAW_PREFIX),
      );

      expect(rawDemoMatch).toBeDefined();
      const relativeAssetPath = (rawDemoMatch?.[1] ?? "").slice(CANONICAL_RAW_PREFIX.length);
      const assetPath = resolve(REPO_ROOT, relativeAssetPath);

      expect(relativeAssetPath.length).toBeGreaterThan(0);
      expect(existsSync(assetPath)).toBe(true);

      const topLevelAssetDir = relativeAssetPath.split("/")[0] ?? "";
      expect(packageManifest.files).not.toContain(topLevelAssetDir);
      expect(packageManifest.files).not.toContain(relativeAssetPath);

      const stats = statSync(assetPath);
      expect(stats.size).toBeGreaterThan(200);
      expect(stats.size).toBeLessThan(MAX_DEMO_ASSET_BYTES);

      if (relativeAssetPath.endsWith(".svg")) {
        const svgContent = readFileSync(assetPath, "utf8");
        expect(svgContent).toContain("<svg");
        expect(svgContent).toContain("</svg>");
      }
    });
  });

  describe("setup ordering and fenced JSON client config snippets", () => {
    it("places Zero-Install Remote Cloud setup before local npx setup", () => {
      const cloudSetupIndex = readme.search(/##\s+.*Zero-Install.*Cloud/i);
      const localSetupIndex = readme.search(/##\s+.*Local `npx`/i);

      expect(cloudSetupIndex).toBeGreaterThan(-1);
      expect(localSetupIndex).toBeGreaterThan(cloudSetupIndex);
    });

    it("parses every fenced json block cleanly with valid MCP client schema and valid pack filter syntax", () => {
      expect(parsedConfigs.length).toBeGreaterThanOrEqual(10);

      for (const { config } of parsedConfigs) {
        const remoteUrl = config.url ?? config.serverUrl;
        if (remoteUrl !== undefined) {
          expect(remoteUrl.startsWith("https://")).toBe(true);
          const parsedUrl = new URL(remoteUrl.replace("<your-subdomain>", "example"));
          expect(parsedUrl.pathname).toBe("/mcp");

          const packsParam = parsedUrl.searchParams.get("packs");
          if (packsParam !== null) {
            expect(parsePacksList(packsParam).size).toBeGreaterThan(0);
          }
        }

        const headerPacks = config.headers?.[PACKS_HEADER];
        if (headerPacks !== undefined) {
          expect(parsePacksList(headerPacks).size).toBeGreaterThan(0);
        }

        const envPacks = config.env?.["DE_MCP_PACKS"];
        if (envPacks !== undefined) {
          expect(parsePacksList(envPacks).size).toBeGreaterThan(0);
        }
      }
    });

    it("provides remote JSON snippets for Antigravity, Claude Desktop (plus native connectors note), Cursor, VS Code, and Windsurf", () => {
      const serverUrlConfigs = parsedConfigs.filter(
        ({ config }) => config.serverUrl?.includes("/mcp") === true,
      );
      expect(serverUrlConfigs.length).toBeGreaterThanOrEqual(2);
      expect(readme).toMatch(/###\s+Antigravity/i);
      expect(readme).toMatch(/Windsurf/i);

      expect(
        parsedConfigs.some(
          ({ config }) => config.command === "npx" && config.args?.includes("mcp-remote") === true,
        ),
      ).toBe(true);
      expect(readme).toMatch(/native remote MCP connectors/i);

      expect(
        parsedConfigs.some(
          ({ isVsCode, config }) => !isVsCode && config.url?.includes("/mcp") === true,
        ),
      ).toBe(true);

      expect(
        parsedConfigs.some(
          ({ isVsCode, config }) =>
            isVsCode && config.type === "http" && config.url?.includes("/mcp") === true,
        ),
      ).toBe(true);
    });

    it("includes JSON snippets for ?packs= URL filtering, X-Mcp-Packs header filtering, and all 3 X-*-Api-Key headers", () => {
      expect(parsedConfigs.some(({ config }) => config.url?.includes("?packs=") === true)).toBe(
        true,
      );
      expect(parsedConfigs.some(({ config }) => config.headers?.[PACKS_HEADER] !== undefined)).toBe(
        true,
      );

      for (const headerName of Object.values(KEY_HEADERS)) {
        expect(parsedConfigs.some(({ config }) => config.headers?.[headerName] !== undefined)).toBe(
          true,
        );
      }
    });

    it("includes local npx JSON snippets covering DE_MCP_PACKS and all 3 keyed environment variables", () => {
      expect(
        parsedConfigs.some(
          ({ config }) => config.command === "npx" && config.args?.includes(SERVER_NAME) === true,
        ),
      ).toBe(true);

      for (const envVar of ["DE_MCP_PACKS", ...Object.values(KEY_ENV_VARS)]) {
        expect(parsedConfigs.some(({ config }) => config.env?.[envVar] !== undefined)).toBe(true);
      }
    });
  });

  describe("live server, config, CLI, and documentation synchronization", () => {
    it("documents all 6 pack IDs and all 19 tool names exported by ALL_TOOL_PACKS", () => {
      const exportedPackIds = ALL_TOOL_PACKS.map((pack) => pack.id);
      expect(exportedPackIds).toEqual([...ALL_PACK_NAMES]);

      const exportedToolNames = ALL_TOOL_PACKS.flatMap((pack) =>
        pack.tools.map((tool) => tool.name),
      );
      expect(exportedToolNames).toHaveLength(19);

      for (const packId of exportedPackIds) {
        expect(readme).toContain(`\`${packId}\``);
      }
      for (const toolName of exportedToolNames) {
        expect(readme).toContain(`\`${toolName}\``);
      }
    });

    it("documents de://status, X-Mcp-Packs, and all 3 X-*-Api-Key HTTP headers", () => {
      expect(readme).toContain(`\`${STATUS_RESOURCE_URI}\``);
      expect(readme).toContain(`\`${PACKS_HEADER}\``);

      for (const headerName of Object.values(KEY_HEADERS)) {
        expect(readme).toContain(`\`${headerName}\``);
      }
    });

    it("documents every CLI flag and environment variable reported by live CLI help output", () => {
      const cliFlags = extractCliFlagsFromHelp(helpText);
      expect(cliFlags.length).toBeGreaterThanOrEqual(6);
      for (const flag of cliFlags) {
        expect(readme).toContain(flag);
      }

      const envVars = extractEnvVarsFromHelp(helpText);
      expect(envVars).toEqual(expect.arrayContaining([...Object.values(KEY_ENV_VARS)]));
      expect(envVars.length).toBeGreaterThanOrEqual(6);
      for (const envVar of envVars) {
        expect(readme).toContain(`\`${envVar}\``);
      }
    });

    it("documents the exact canonical API key registration docsUrl values reported by live server assembly without drifted URLs", () => {
      const keyedPack = ALL_TOOL_PACKS.find((pack) => pack.id === "keyed");
      expect(keyedPack?.tools.map((tool) => tool.docsUrl)).toEqual([
        TANKERKOENIG_DOCS_URL,
        BUNDESTAG_DIP_DOCS_URL,
        LOBBYREGISTER_DOCS_URL,
      ]);

      const { summary } = assembleMcpServer(resolveRequestConfig());
      expect(summary.registeredTools).toHaveLength(16);
      expect(summary.availableWithKey).toHaveLength(3);

      for (const item of summary.availableWithKey) {
        expect(readme).toContain(`\`${item.tool}\``);
        expect(readme).toContain(`\`${item.headerName}\``);
        expect(readme).toContain(`\`${item.envVar}\``);
        expect(readme).toContain(item.docsUrl);
      }

      // Guard against the previously drifted Lobbyregister documentation URL
      expect(readme).not.toContain("informationen-und-hilfe/api-dokumentation");
    });

    it("documents every package.json script and accurately describes dual Worker + Node typecheck targets", () => {
      expect(packageManifest.scripts["typecheck"]).toContain("tsconfig.worker.json");
      expect(packageManifest.scripts["typecheck"]).toContain("tsconfig.node.json");

      for (const scriptName of Object.keys(packageManifest.scripts)) {
        const expectedCommand = scriptName === "test" ? "`npm test`" : `\`npm run ${scriptName}\``;
        expect(readme).toContain(expectedCommand);
      }

      const typecheckLine = readme
        .split(/\r?\n/)
        .find((line) => line.includes("`npm run typecheck`"));
      expect(typecheckLine).toBeDefined();
      expect(typecheckLine).toContain("tsconfig.worker.json");
      expect(typecheckLine).toContain("tsconfig.node.json");
      expect(typecheckLine).not.toContain("`tsconfig.json`");
    });

    it("documents upstream fair-use rate limits, cache isolation guarantees, and HTTP endpoints", () => {
      const tagesschauLimit = DEFAULT_HOST_RATE_LIMITS["www.tagesschau.de"];
      const abgeordnetenwatchLimit = DEFAULT_HOST_RATE_LIMITS["www.abgeordnetenwatch.de"];

      expect(tagesschauLimit).toBeDefined();
      expect(abgeordnetenwatchLimit).toBeDefined();
      expect(readme).toContain(String(tagesschauLimit?.maxRequests));
      expect(readme).toContain(String(abgeordnetenwatchLimit?.maxRequests));
      expect(readme).toContain("SHA-256");
      expect(readme).toContain("caches.default");
      expect(readme).toContain("/mcp");
      expect(readme).toContain("/healthz");
    });
  });
});
