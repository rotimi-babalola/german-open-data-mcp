import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formatHelpText } from "../../src/cli.js";
import {
  ALL_PACK_NAMES,
  KEY_ENV_VARS,
  KEY_HEADERS,
  PACKS_HEADER,
  parseCliConfig,
  resolveRequestConfig,
} from "../../src/core/config.js";
import { PROJECT_REPO_URL } from "../../src/core/http.js";
import { DEFAULT_HOST_RATE_LIMIT, DEFAULT_HOST_RATE_LIMITS } from "../../src/core/rate-limiter.js";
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
import { readStatusResource } from "../helpers/mcp-tool-harness.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CANONICAL_RAW_PREFIX = `${PROJECT_REPO_URL.replace("https://github.com/", "https://raw.githubusercontent.com/")}/main/`;
const ENTRY_KEY = "opende";

const StrMap = z.record(z.string(), z.string());
const ManifestSchema = z.object({ files: z.array(z.string()), scripts: StrMap });
const EntrySchema = z.union([
  z
    .object({
      url: z.string().min(1),
      type: z.literal("http").optional(),
      headers: StrMap.optional(),
    })
    .strict(),
  z.object({ serverUrl: z.string().min(1), headers: StrMap.optional() }).strict(),
  z
    .object({
      command: z.string().min(1),
      args: z.array(z.string()).min(1),
      env: StrMap.optional(),
    })
    .strict(),
]);
const OpenCodeEntrySchema = z.union([
  z
    .object({
      type: z.literal("remote"),
      url: z.string().min(1),
      headers: StrMap.optional(),
      oauth: z.boolean().optional(),
      disabled: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("local"),
      command: z.array(z.string().min(1)).min(1),
      environment: StrMap.optional(),
      disabled: z.boolean().optional(),
    })
    .strict(),
]);
const ClientConfigSchema = z.union([
  z.object({ mcpServers: z.object({ [ENTRY_KEY]: EntrySchema }).strict() }).strict(),
  z.object({ servers: z.object({ [ENTRY_KEY]: EntrySchema }).strict() }).strict(),
  z
    .object({
      $schema: z.string().url().optional(),
      mcp: z.object({ servers: z.object({ [ENTRY_KEY]: OpenCodeEntrySchema }).strict() }).strict(),
    })
    .strict(),
]);

const readReadme = () => readFileSync(resolve(REPO_ROOT, "README.md"), "utf8");
const readManifest = () =>
  ManifestSchema.parse(
    JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8")) as unknown,
  );
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function sliceSection(text: string, start: string, end?: string): string {
  const i = text.indexOf(start);
  if (i === -1) throw new Error(`Missing section start: "${start}"`);
  const body = i + start.length;
  if (end === undefined) return text.slice(body);
  const j = text.indexOf(end, body);
  if (j === -1) throw new Error(`Missing section end "${end}" after "${start}"`);
  return text.slice(body, j);
}

function extractFencedJsonBlocks(md: string) {
  return [...md.matchAll(/```json[ \t]*\r?\n([\s\S]*?)```/g)].map((m, i) => ({
    index: i + 1,
    raw: m[1] ?? "",
  }));
}

function parseJsonBlock(block: { index: number; raw: string }): unknown {
  try {
    return JSON.parse(block.raw) as unknown;
  } catch (err: unknown) {
    throw new Error(
      `Invalid JSON in block #${String(block.index)}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function parseMcpUrl(rawUrl: string): URL {
  expect(rawUrl.startsWith("https://")).toBe(true);
  expect(rawUrl).not.toContain("<your-subdomain>");
  const url = new URL(rawUrl);
  expect(url.origin).toBe("https://opende.dev");
  expect(url.pathname).toBe("/mcp");
  return url;
}

function evaluateSetupSnippets(readme: string) {
  const setup = sliceSection(
    readme,
    "## Quick Start: Zero-Install Remote Cloud Setup",
    "## Tool Packs & Complete Tool Reference",
  );
  return extractFencedJsonBlocks(setup).map((block) => {
    const doc = ClientConfigSchema.parse(parseJsonBlock(block));
    const entry =
      "servers" in doc
        ? doc.servers[ENTRY_KEY]
        : "mcp" in doc
          ? doc.mcp.servers[ENTRY_KEY]
          : doc.mcpServers[ENTRY_KEY];

    if ("url" in entry || "serverUrl" in entry) {
      const url = parseMcpUrl("url" in entry ? entry.url : entry.serverUrl);
      const config = resolveRequestConfig({
        url,
        ...(entry.headers ? { headers: entry.headers } : {}),
      });
      return {
        doc,
        entry,
        mode: "remote" as const,
        url,
        headers: entry.headers,
        config,
        summary: assembleMcpServer(config).summary,
      };
    }
    const [command, args, env]: [string, string[], Record<string, string> | undefined] =
      "args" in entry
        ? [entry.command, entry.args, entry.env]
        : [entry.command[0] ?? "", entry.command.slice(1), entry.environment];

    if (args.includes("mcp-remote")) {
      const rawUrl = args.find((a) => a.startsWith("https://"));
      if (!rawUrl) throw new Error(`mcp-remote snippet #${String(block.index)} missing URL`);
      const url = parseMcpUrl(rawUrl);
      const config = resolveRequestConfig({ url });
      return {
        doc,
        entry,
        mode: "mcp-remote" as const,
        url,
        config,
        summary: assembleMcpServer(config).summary,
      };
    }
    const pkgIdx = args.indexOf(SERVER_NAME);
    if (command !== "npx" || pkgIdx === -1)
      throw new Error(`Unexpected stdio snippet #${String(block.index)}`);
    const cliArgs = args.slice(pkgIdx + 1);
    const parsed = parseCliConfig(cliArgs, env ?? {});
    if (parsed.action !== "run")
      throw new Error(`CLI snippet #${String(block.index)} did not resolve to run`);
    return {
      doc,
      entry,
      mode: "local-cli" as const,
      cliArgs,
      env,
      config: parsed.config,
      summary: assembleMcpServer(parsed.config).summary,
    };
  });
}

function extractCliFlagsFromHelp(helpText: string): string[] {
  const sec = sliceSection(helpText, "Options:", "Environment variables:");
  const flags = sec
    .split(/\r?\n/)
    .flatMap((l) => (l.trim().split(/\s{2,}/)[0] ?? "").match(/--[a-z][a-z0-9-]*|-[a-z]\b/g) ?? []);
  return [...new Set(flags)].sort();
}

function extractEnvVarsFromHelp(helpText: string): string[] {
  const sec = sliceSection(helpText, "Environment variables:", "Examples:");
  return [
    ...new Set(
      [...sec.matchAll(/^\s+([A-Z][A-Z0-9_]+)\s/gm)].map((m) => m[1] ?? "").filter(Boolean),
    ),
  ].sort();
}

describe("README documentation contract", () => {
  describe("outcome-first positioning, bilingual summary, and workflow showcase", () => {
    it("removes WIP banners and leads with outcome-first framing, attribution envelope, and all four audiences", () => {
      const readme = readReadme();
      const top = readme.slice(0, 4_500);
      expect(readme).not.toMatch(/actively being built|Project status & specs/i);
      expect(top).toContain("16 zero-key");
      expect(top).toContain("{ source, retrievedAt, cached }");
      for (const re of [
        /Who It['’]s For/i,
        /living in or traveling through Germany/i,
        /freelancers/i,
        /journalists/i,
        /AI agent builders/i,
      ]) {
        expect(top).toMatch(re);
      }
    });

    it("includes a concise German (DE) summary with high-signal DACH discovery keywords near the top", () => {
      const top = readReadme().slice(0, 4_500);
      expect(top).toMatch(/Deutsch|Kurzüberblick/i);
      for (const kw of [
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
        expect(top).toContain(kw);
      }
    });

    it("includes a 'Try asking your AI...' section near the top with all 6 multi-tool workflow prompts", () => {
      const readme = readReadme();
      const showcaseIdx = readme.search(/##\s+Try asking your AI/i);
      expect(showcaseIdx).toBeGreaterThan(-1);
      expect(readme.search(/##\s+.*Local `npx`/i)).toBeGreaterThan(showcaseIdx);
      for (const wf of [
        "Road-Trip Co-Pilot",
        "EU Invoice & VAT Check",
        "Daily City Morning Briefing",
        "Energy & Grid Analysis",
        "Civic & Policy Research Desk",
        "Pre-Trip Check",
      ]) {
        expect(readme).toContain(wf);
      }
    });

    it("embeds a lightweight visual demo asset via canonical GitHub raw URL excluded from the npm tarball allowlist", () => {
      const readme = readReadme();
      const { files } = readManifest();
      const rawMatch = [...readme.matchAll(/!\[[^\]]+\]\((https:\/\/[^)\s]+)\)/g)].find((m) =>
        (m[1] ?? "").startsWith(CANONICAL_RAW_PREFIX),
      );
      expect(rawMatch).toBeDefined();

      const relPath = (rawMatch?.[1] ?? "").slice(CANONICAL_RAW_PREFIX.length);
      const assetPath = resolve(REPO_ROOT, relPath);
      expect(relPath.length).toBeGreaterThan(0);
      expect(existsSync(assetPath)).toBe(true);
      expect(files).not.toContain(relPath.split("/")[0] ?? "");
      expect(files).not.toContain(relPath);

      const { size } = statSync(assetPath);
      expect(size).toBeGreaterThan(200);
      expect(size).toBeLessThan(50_000);
      if (relPath.endsWith(".svg")) {
        const svg = readFileSync(assetPath, "utf8");
        expect(svg).toContain("<svg");
        expect(svg).toContain("</svg>");
      }
    });

    it("includes the Serverdex listing badge near the top of README.md", () => {
      const top = readReadme().slice(0, 1_000);
      expect(top).toContain(
        "[![OpenDE MCP – listed on Serverdex](https://serverdex.io/brand/badge.svg)](https://serverdex.io/server/io-github-rotimi-babalola-opende-mcp?utm_source=badge)",
      );
    });
  });

  describe("setup ordering and fenced JSON client config snippets", () => {
    it("places Zero-Install Remote Cloud setup before local npx setup", () => {
      const readme = readReadme();
      const cloudIdx = readme.search(/##\s+.*Zero-Install.*Cloud/i);
      expect(cloudIdx).toBeGreaterThan(-1);
      expect(readme.search(/##\s+.*Local `npx`/i)).toBeGreaterThan(cloudIdx);
    });

    it("parses every fenced json block in README as valid JSON", () => {
      const blocks = extractFencedJsonBlocks(readReadme());
      expect(blocks.length).toBeGreaterThanOrEqual(13);
      for (const block of blocks) expect(() => parseJsonBlock(block)).not.toThrow();
    });

    it("validates every setup snippet with strict schemas and canonical resolveRequestConfig/parseCliConfig parsers", () => {
      const snippets = evaluateSetupSnippets(readReadme());
      expect(snippets.length).toBeGreaterThanOrEqual(13);
      for (const s of snippets) {
        expect(s.config.enabledPacks.size).toBeGreaterThan(0);
        expect(s.summary.registeredTools.length).toBeGreaterThan(0);
      }

      const byQuery = snippets.find((s) => s.mode === "remote" && s.url.searchParams.has("packs"));
      const byHeader = snippets.find(
        (s) => s.mode === "remote" && s.headers?.[PACKS_HEADER] !== undefined,
      );
      const byCli = snippets.find((s) => s.mode === "local-cli" && s.cliArgs.includes("--packs"));
      expect(byQuery?.config.enabledPacks.size).toBeLessThan(ALL_PACK_NAMES.length);
      expect(byQuery?.summary.registeredTools.length).toBeLessThan(16);
      expect(byHeader?.config.enabledPacks.size).toBeLessThan(ALL_PACK_NAMES.length);
      expect(byHeader?.summary.registeredTools.length).toBeLessThan(16);
      expect(byCli?.config.enabledPacks.has("keyed")).toBe(false);
      expect(byCli?.summary.registeredTools).toHaveLength(16);
    });

    it("covers Antigravity, Claude Desktop, Cursor, VS Code, Windsurf, OpenCode, and unlocks all 19 tools via keyed snippets", () => {
      const readme = readReadme();
      const snippets = evaluateSetupSnippets(readme);

      expect(snippets.filter((s) => "serverUrl" in s.entry).length).toBeGreaterThanOrEqual(2);
      expect(readme).toMatch(/###\s+Antigravity/i);
      expect(readme).toMatch(/Windsurf/i);
      expect(readme).toMatch(/###\s+OpenCode/i);
      expect(readme).toContain("opencode mcp add opende --url https://opende.dev/mcp");
      expect(
        snippets.find(
          (s) =>
            "mcp" in s.doc && s.mode === "remote" && "type" in s.entry && s.entry.type === "remote",
        )?.summary.registeredTools,
      ).toHaveLength(16);
      expect(
        snippets.find(
          (s) =>
            "mcp" in s.doc &&
            s.mode === "local-cli" &&
            "type" in s.entry &&
            s.entry.type === "local",
        )?.summary.registeredTools,
      ).toHaveLength(16);
      expect(snippets.find((s) => s.mode === "mcp-remote")?.summary.registeredTools).toHaveLength(
        16,
      );
      expect(readme).toMatch(/native remote MCP connectors/i);
      expect(snippets.some((s) => "mcpServers" in s.doc && "url" in s.entry)).toBe(true);
      expect(
        snippets.some((s) => "servers" in s.doc && "url" in s.entry && s.entry.type === "http"),
      ).toBe(true);
      expect(
        snippets.some((s) => s.mode === "local-cli" && s.env?.["DE_MCP_PACKS"] !== undefined),
      ).toBe(true);

      const remoteKeyed = snippets.find(
        (s) => s.mode === "remote" && Object.values(KEY_HEADERS).every((h) => s.headers?.[h]),
      );
      const localKeyed = snippets.find(
        (s) => s.mode === "local-cli" && Object.values(KEY_ENV_VARS).every((v) => s.env?.[v]),
      );
      expect(remoteKeyed?.summary.registeredTools).toHaveLength(19);
      expect(remoteKeyed?.summary.availableWithKey).toHaveLength(0);
      expect(localKeyed?.summary.registeredTools).toHaveLength(19);
      expect(localKeyed?.summary.availableWithKey).toHaveLength(0);
    });
  });

  describe("live server, config, CLI, and documentation synchronization", () => {
    it("documents all 6 pack IDs and all 19 tool names exported by ALL_TOOL_PACKS", () => {
      const readme = readReadme();
      expect(ALL_TOOL_PACKS.map((p) => p.id)).toEqual([...ALL_PACK_NAMES]);
      const tools = ALL_TOOL_PACKS.flatMap((p) => p.tools.map((t) => t.name));
      expect(tools).toHaveLength(19);
      for (const token of [...ALL_PACK_NAMES, ...tools]) expect(readme).toContain(`\`${token}\``);
    });

    it("synchronizes de://status documentation with live ServerStatusPayload, CacheStats, and availableWithKey metadata", async () => {
      const readme = readReadme();
      const statusSec = sliceSection(
        readme,
        `### \`${STATUS_RESOURCE_URI}\` Resource`,
        "### HTTP Endpoints",
      );
      expect(ALL_TOOL_PACKS.find((p) => p.id === "keyed")?.tools.map((t) => t.docsUrl)).toEqual([
        TANKERKOENIG_DOCS_URL,
        BUNDESTAG_DIP_DOCS_URL,
        LOBBYREGISTER_DOCS_URL,
      ]);

      const { server } = assembleMcpServer(resolveRequestConfig());
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "readme-contract-test", version: "1.0.0" });
      await server.connect(st);
      await client.connect(ct);
      try {
        const { payload } = await readStatusResource(client);
        expect(payload.cache).not.toBeNull();
        for (const f of [...Object.keys(payload), ...Object.keys(payload.cache ?? {})])
          expect(statusSec).toContain(`\`${f}\``);
        expect(statusSec).not.toMatch(/evictions/i);
        expect(payload.registeredTools).toHaveLength(16);
        expect(payload.availableWithKey).toHaveLength(3);
        expect(readme).toContain(`\`${PACKS_HEADER}\``);
        for (const item of payload.availableWithKey) {
          for (const k of Object.keys(item)) expect(statusSec).toContain(k);
          for (const tok of [
            `\`${item.tool}\``,
            `\`${item.headerName}\``,
            `\`${item.envVar}\``,
            item.docsUrl,
          ])
            expect(readme).toContain(tok);
        }
        expect(readme).not.toContain("informationen-und-hilfe/api-dokumentation");
      } finally {
        await client.close();
        await server.close();
      }
    });

    it("documents every CLI flag and environment variable from live CLI help inside inline code spans", () => {
      const readme = readReadme();
      const helpText = formatHelpText();
      const flagsSec = sliceSection(readme, "### CLI Flags", "### Environment Variables");
      const envSec = sliceSection(readme, "### Environment Variables", "## Architecture");

      const cliFlags = extractCliFlagsFromHelp(helpText);
      expect(cliFlags).toEqual([
        "--help",
        "--host",
        "--packs",
        "--port",
        "--transport",
        "--version",
        "-h",
        "-v",
      ]);
      for (const flag of cliFlags)
        expect(flagsSec).toMatch(new RegExp(`\`${escapeRe(flag)}(?:\\s|\`)`));

      const envVars = extractEnvVarsFromHelp(helpText);
      expect(envVars).toEqual(expect.arrayContaining([...Object.values(KEY_ENV_VARS)]));
      expect(envVars.length).toBeGreaterThanOrEqual(6);
      for (const envVar of envVars) expect(envSec).toContain(`\`${envVar}\``);
    });

    it("documents every package.json script and accurately describes dual Worker + Node typecheck targets", () => {
      const readme = readReadme();
      const { scripts } = readManifest();
      expect(scripts["typecheck"]).toContain("tsconfig.worker.json");
      expect(scripts["typecheck"]).toContain("tsconfig.node.json");
      for (const name of Object.keys(scripts))
        expect(readme).toContain(name === "test" ? "`npm test`" : `\`npm run ${name}\``);
      const line = readme.split(/\r?\n/).find((l) => l.includes("`npm run typecheck`"));
      expect(line).toContain("tsconfig.worker.json");
      expect(line).toContain("tsconfig.node.json");
      expect(line).not.toContain("`tsconfig.json`");
    });

    it("documents exact host rate limits, cache isolation guarantees, and HTTP endpoints", () => {
      const readme = readReadme();
      for (const [host, limit] of Object.entries(DEFAULT_HOST_RATE_LIMITS)) {
        const rate = `${String(limit.maxRequests)}\\s*req\\s*/\\s*${String(limit.windowMs / 60_000)}\\s*min`;
        expect(readme).toMatch(new RegExp(`\`${escapeRe(host)}\`[^\\n]*${rate}`));
        expect(readme).toMatch(new RegExp(`https://${escapeRe(host)}/[^\\n]*${rate}`));
      }
      const defRate = `${String(DEFAULT_HOST_RATE_LIMIT.maxRequests)}\\s*req\\s*/\\s*${String(DEFAULT_HOST_RATE_LIMIT.windowMs / 60_000)}\\s*min`;
      expect(readme).toMatch(new RegExp(`default\\s+${defRate}`));
      for (const token of ["SHA-256", "caches.default", "/mcp", "/healthz"])
        expect(readme).toContain(token);
    });
  });
});
