import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { KEY_HEADERS, PACKS_HEADER } from "../../src/core/config.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "../../src/core/http.js";
import { SERVER_NAME } from "../../src/server.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SITE_DIR = resolve(REPO_ROOT, "site");
const SITE_DIST_DIR = resolve(SITE_DIR, "dist");
const SITE_ORIGIN = "https://opende.dev";
const EXPECTED_MCP_URL = `${SITE_ORIGIN}/mcp`;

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

function ensureFreshSiteBuild(): void {
  const indexHtmlPath = resolve(SITE_DIST_DIR, "index.html");
  const builtMtime = existsSync(indexHtmlPath) ? statSync(indexHtmlPath).mtimeMs : 0;
  const sourceInputs = [
    resolve(SITE_DIR, "src"),
    resolve(SITE_DIR, "public"),
    resolve(SITE_DIR, "astro.config.mjs"),
    resolve(SITE_DIR, "site.config.json"),
    resolve(REPO_ROOT, "src/core/config.ts"),
    resolve(REPO_ROOT, "src/core/http.ts"),
    resolve(REPO_ROOT, "src/server.ts"),
  ];
  const latestSourceMtime = Math.max(...sourceInputs.map(latestMtimeMs));
  if (builtMtime >= latestSourceMtime && builtMtime > 0) {
    return;
  }

  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmBin, ["run", "site:build"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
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
    throw new Error(
      `Failed to build Astro site before contract tests (exit ${String(result.status)}):\n${result.stdout}\n${result.stderr}`,
    );
  }
}

function readDistText(relativePath: string): string {
  const fullPath = resolve(SITE_DIST_DIR, relativePath);
  expect(existsSync(fullPath), `Expected built Astro file ${relativePath} to exist`).toBe(true);
  return readFileSync(fullPath, "utf8");
}

function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#38;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractParsedJsonCodeBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  const pattern = /<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi;
  for (const match of html.matchAll(pattern)) {
    const decoded = decodeHtmlEntities(match[1] ?? "").trim();
    if (decoded.startsWith("{")) {
      blocks.push(JSON.parse(decoded) as unknown);
    }
  }
  return blocks;
}

function extractJsonLd(html: string): Record<string, unknown> {
  const match = html.match(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  expect(match?.[1], "Expected inline JSON-LD structured data script").toBeTruthy();
  return JSON.parse(match![1]!) as Record<string, unknown>;
}

function readPngDimensions(relativePath: string): { width: number; height: number } {
  const fullPath = resolve(SITE_DIST_DIR, relativePath);
  expect(existsSync(fullPath), `Expected PNG asset ${relativePath} to exist`).toBe(true);
  const buffer = readFileSync(fullPath);
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buffer.subarray(0, 8).equals(pngSignature)).toBe(true);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

describe("Astro static site build contract (EN + DE, unfurling, SEO, Cohere design)", () => {
  beforeAll(() => {
    ensureFreshSiteBuild();
  }, 60_000);

  describe("English (/) and German (/de/) locale pages", () => {
    it("renders English home page at /index.html with lang='en', switcher, and English copy", () => {
      const html = readDistText("index.html");

      expect(html).toMatch(/^<!doctype html>/i);
      expect(html).toContain('<html lang="en">');
      expect(html).toContain("Open German data for MCP clients.");
      expect(html).toContain("Connect your MCP client");
      expect(html).toContain("Optional keyed tools");
      expect(html).toContain("Sample prompts");
      expect(html).toContain('href="/" hreflang="en" lang="en" aria-current="page"');
      expect(html).toContain('href="/de/" hreflang="de" lang="de"');
      expect(html).toContain("header (<code>?packs=</code> takes precedence)");
      expect(html).toContain('aria-label="Copy CLI command: OpenCode CLI"');
      expect(html).not.toContain('aria-label="Copy JSON configuration snippet: OpenCode CLI"');
      expect(html).not.toContain("})();\n})();");
      expect(html).toContain(SERVER_NAME);
      expect(html).toContain(`v${DEFAULT_VERSION}`);
    });

    it("renders German home page at /de/index.html with lang='de', switcher, and localized copy", () => {
      const html = readDistText("de/index.html");

      expect(html).toMatch(/^<!doctype html>/i);
      expect(html).toContain('<html lang="de">');
      expect(html).toContain("Offene deutsche Daten für MCP-Clients.");
      expect(html).toContain("MCP-Client verbinden");
      expect(html).toContain("Tool-Pakete filtern");
      expect(html).toContain("Optionale Keyed-Tools");
      expect(html).toContain("Beispiel-Prompts");
      expect(html).toContain("München");
      expect(html).toContain('href="/de/" hreflang="de" lang="de" aria-current="page"');
      expect(html).toContain('href="/" hreflang="en" lang="en"');
      expect(html).toContain("auswählst (<code>?packs=</code> hat Vorrang)");
      expect(html).toContain('aria-label="CLI-Befehl kopieren: OpenCode CLI"');
      expect(html).toContain(SERVER_NAME);
      expect(html).toContain(`v${DEFAULT_VERSION}`);
    });
  });

  describe("Open Graph & Twitter Card link unfurling assets and tags", () => {
    it("emits complete Open Graph and Twitter summary_large_image tags on English /", () => {
      const html = readDistText("index.html");

      expect(html).toContain('<meta property="og:type" content="website">');
      expect(html).toContain(`<meta property="og:site_name" content="${SERVER_NAME}">`);
      expect(html).toContain(`<meta property="og:url" content="${SITE_ORIGIN}/">`);
      expect(html).toContain('<meta property="og:locale" content="en_US">');
      expect(html).toContain('<meta property="og:locale:alternate" content="de_DE">');
      expect(html).toContain(`<meta property="og:image" content="${SITE_ORIGIN}/og-en.png">`);
      expect(html).toContain('<meta property="og:image:type" content="image/png">');
      expect(html).toContain('<meta property="og:image:width" content="1200">');
      expect(html).toContain('<meta property="og:image:height" content="630">');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
      expect(html).toContain(`<meta name="twitter:image" content="${SITE_ORIGIN}/og-en.png">`);
    });

    it("emits localized Open Graph and Twitter summary_large_image tags on German /de/", () => {
      const html = readDistText("de/index.html");

      expect(html).toContain(`<meta property="og:url" content="${SITE_ORIGIN}/de/">`);
      expect(html).toContain('<meta property="og:locale" content="de_DE">');
      expect(html).toContain('<meta property="og:locale:alternate" content="en_US">');
      expect(html).toContain(`<meta property="og:image" content="${SITE_ORIGIN}/og-de.png">`);
      expect(html).toContain('<meta property="og:image:width" content="1200">');
      expect(html).toContain('<meta property="og:image:height" content="630">');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
      expect(html).toContain(`<meta name="twitter:image" content="${SITE_ORIGIN}/og-de.png">`);
    });

    it("ships real 1200x630 PNG OG images for EN and DE plus favicons and touch icon", () => {
      expect(readPngDimensions("og-en.png")).toEqual({ width: 1200, height: 630 });
      expect(readPngDimensions("og-de.png")).toEqual({ width: 1200, height: 630 });
      expect(readPngDimensions("apple-touch-icon.png")).toEqual({ width: 180, height: 180 });
      expect(existsSync(resolve(SITE_DIST_DIR, "favicon.svg"))).toBe(true);
      expect(existsSync(resolve(SITE_DIST_DIR, "favicon.ico"))).toBe(true);
    });
  });

  describe("SEO metadata, JSON-LD structured data, robots.txt, and bilingual sitemap", () => {
    it.each([
      { file: "index.html", canonical: `${SITE_ORIGIN}/`, lang: "en" },
      { file: "de/index.html", canonical: `${SITE_ORIGIN}/de/`, lang: "de" },
    ])(
      "emits canonical, hreflang alternates, and valid JSON-LD on $file",
      ({ file, canonical, lang }) => {
        const html = readDistText(file);

        expect(html).toContain(`<link rel="canonical" href="${canonical}">`);
        expect(html).toContain(`<link rel="alternate" hreflang="en" href="${SITE_ORIGIN}/">`);
        expect(html).toContain(`<link rel="alternate" hreflang="de" href="${SITE_ORIGIN}/de/">`);
        expect(html).toContain(
          `<link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}/">`,
        );
        expect(html).toContain(
          '<meta name="robots" content="index, follow, max-image-preview:large">',
        );

        const jsonLd = extractJsonLd(html);
        expect(jsonLd["@context"]).toBe("https://schema.org");
        const graph = jsonLd["@graph"] as Array<Record<string, unknown>>;
        expect(Array.isArray(graph)).toBe(true);

        const webSite = graph.find((node) => node["@type"] === "WebSite");
        const software = graph.find((node) => node["@type"] === "SoftwareApplication");
        expect(webSite).toMatchObject({
          name: SERVER_NAME,
          url: canonical,
          inLanguage: lang,
        });
        expect(software).toMatchObject({
          name: SERVER_NAME,
          softwareVersion: DEFAULT_VERSION,
          codeRepository: PROJECT_REPO_URL,
          isAccessibleForFree: true,
          url: canonical,
        });
      },
    );

    it("publishes robots.txt pointing crawlers to sitemap-index.xml and disallowing /mcp", () => {
      const robots = readDistText("robots.txt");

      expect(robots).toContain("User-agent: *");
      expect(robots).toContain("Allow: /");
      expect(robots).toContain("Disallow: /mcp");
      expect(robots).toContain(`Sitemap: ${SITE_ORIGIN}/sitemap-index.xml`);
    });

    it("generates sitemap-index.xml and sitemap-0.xml with EN and DE hreflang entries", () => {
      const sitemapIndex = readDistText("sitemap-index.xml");
      const sitemapUrls = readDistText("sitemap-0.xml");

      expect(sitemapIndex).toContain(`${SITE_ORIGIN}/sitemap-0.xml`);
      expect(sitemapUrls).toContain(`<loc>${SITE_ORIGIN}/</loc>`);
      expect(sitemapUrls).toContain(`<loc>${SITE_ORIGIN}/de/</loc>`);
      expect(sitemapUrls).toContain(`hreflang="en" href="${SITE_ORIGIN}/"`);
      expect(sitemapUrls).toContain(`hreflang="de" href="${SITE_ORIGIN}/de/"`);
    });
  });

  describe("MCP client setup snippets, copy UX, and Cohere design tokens", () => {
    it.each(["index.html", "de/index.html"])(
      "embeds valid JSON client setup, pack filter, and keyed header snippets on %s",
      (file) => {
        const html = readDistText(file);
        const snippets = extractParsedJsonCodeBlocks(html);

        expect(snippets).toContainEqual({
          mcpServers: { opende: { serverUrl: EXPECTED_MCP_URL } },
        });
        expect(snippets).toContainEqual({
          mcpServers: {
            opende: { command: "npx", args: ["-y", "mcp-remote", EXPECTED_MCP_URL] },
          },
        });
        expect(snippets).toContainEqual({
          mcpServers: { opende: { url: EXPECTED_MCP_URL } },
        });
        expect(snippets).toContainEqual({
          servers: { opende: { type: "http", url: EXPECTED_MCP_URL } },
        });
        expect(snippets).toContainEqual({
          $schema: "https://opencode.ai/config.json",
          mcp: {
            servers: {
              opende: {
                type: "remote",
                url: EXPECTED_MCP_URL,
              },
            },
          },
        });
        expect(html).toContain(`opencode mcp add opende --url ${EXPECTED_MCP_URL}`);
        expect(snippets.some((snippet) => JSON.stringify(snippet).includes(PACKS_HEADER))).toBe(
          true,
        );
        expect(
          snippets.some((snippet) => {
            const serialized = JSON.stringify(snippet);
            return (
              serialized.includes(KEY_HEADERS.tankerkoenig) &&
              serialized.includes(KEY_HEADERS.bundestagDip) &&
              serialized.includes(KEY_HEADERS.lobbyregister)
            );
          }),
        ).toBe(true);
        expect(html).toContain(`data-copy-text="${EXPECTED_MCP_URL}"`);
        expect(html).toContain('href="/healthz"');
        expect(html).toContain('href="/mcp"');
        expect(html).toContain(`href="${PROJECT_REPO_URL}"`);
      },
    );

    it("preserves semantic landmarks, skip link, and Cohere design tokens in built CSS", () => {
      for (const file of ["index.html", "de/index.html"]) {
        const html = readDistText(file);
        expect(html).toContain('class="skip-link" href="#main-content"');
        expect(html).toContain("<header");
        expect(html).toContain('<main id="main-content">');
        expect(html).toContain("<footer");
      }

      const astroAssetsDir = resolve(SITE_DIST_DIR, "_astro");
      const cssFiles = readdirSync(astroAssetsDir).filter((file) => file.endsWith(".css"));
      expect(cssFiles.length).toBeGreaterThan(0);

      const css = readDistText(`_astro/${cssFiles[0]}`);
      expect(css).toMatch(/--color-forest:\s*#003c33/i);
      expect(css).toMatch(/--color-mineral:\s*#f0eee9/i);
      expect(css).toMatch(/--color-coral:\s*#ff7759/i);
      expect(css).toMatch(/--color-ink:\s*#17171c/i);
      expect(css).toContain(":focus-visible");
      expect(css).toMatch(/prefers-reduced-motion:\s*reduce/i);
      expect(css).toMatch(/overflow-x:\s*clip/i);
    });
  });
});
