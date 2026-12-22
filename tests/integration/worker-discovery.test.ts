import { describe, expect, it } from "vitest";
import { KEY_HEADERS, PACKS_HEADER } from "../../src/core/config.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "../../src/core/http.js";
import { SERVER_NAME } from "../../src/server.js";
import defaultWorker, { createWorkerHandler } from "../../src/worker.js";
import { renderLandingPageHtml } from "../../src/worker-discovery.js";
import { IpRateLimiter } from "../../src/worker-hardening.js";
import { expectCorsHeaders } from "../helpers/web-test-helpers.js";
import {
  WORKER_MCP_URL,
  WORKER_ORIGIN,
  makeToolsListPost,
} from "../helpers/worker-test-harness.js";

const WORKER_ROOT_URL = `${WORKER_ORIGIN}/`;

function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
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
      blocks.push(JSON.parse(decoded));
    }
  }
  return blocks;
}

async function expectDiscoveryJsonResponse(
  response: Response,
  expected: { version?: string; docsUrl?: string } = {},
): Promise<void> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("vary")).toBe("Accept");
  expectCorsHeaders(response.headers);
  expect(await response.json()).toEqual({
    name: SERVER_NAME,
    version: expected.version ?? DEFAULT_VERSION,
    mcpEndpoint: "/mcp",
    healthEndpoint: "/healthz",
    docsUrl: expected.docsUrl ?? PROJECT_REPO_URL,
  });
}

describe("Cloudflare Worker root discovery endpoint (GET /)", () => {
  describe("JSON discovery, HTTP methods, CORS, and rate-limit exemption", () => {
    it("returns the minimal JSON discovery document with Vary: Accept and CORS when Accept is omitted", async () => {
      const response = await createWorkerHandler().fetch(new Request(WORKER_ROOT_URL));
      await expectDiscoveryJsonResponse(response);
    });

    it("honors version and docsUrl overrides on createWorkerHandler in JSON discovery", async () => {
      const worker = createWorkerHandler({
        version: "2.4.0",
        docsUrl: "https://github.com/example/opende-mcp-fork",
      });

      const response = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "application/json" } }),
      );
      await expectDiscoveryJsonResponse(response, {
        version: "2.4.0",
        docsUrl: "https://github.com/example/opende-mcp-fork",
      });
    });

    it("falls back to PROJECT_REPO_URL consistently in JSON and HTML when docsUrl is unsafe or blank", async () => {
      const worker = createWorkerHandler({ docsUrl: 'javascript:alert("xss")' });

      const jsonRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "application/json" } }),
      );
      await expectDiscoveryJsonResponse(jsonRes, { docsUrl: PROJECT_REPO_URL });

      const htmlRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }),
      );
      const html = await htmlRes.text();
      expect(html).not.toContain('href="javascript:');
      expect(html).toContain(`href="${PROJECT_REPO_URL}"`);
    });

    it("handles OPTIONS / with 204 No Content and full CORS headers", async () => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { method: "OPTIONS" }),
      );

      expect(response.status).toBe(204);
      expectCorsHeaders(response.headers);
      expect(await response.text()).toBe("");
    });

    it.each(["POST", "DELETE", "PUT", "PATCH"])(
      "returns 405 Method Not Allowed with Allow: GET, OPTIONS and CORS headers for %s /",
      async (method) => {
        const response = await createWorkerHandler().fetch(
          new Request(WORKER_ROOT_URL, { method }),
        );

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, OPTIONS");
        expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expectCorsHeaders(response.headers);
        expect(await response.json()).toEqual({ error: "Method Not Allowed" });
      },
    );

    it("keeps GET / (JSON and HTML) and OPTIONS / unthrottled after /mcp IP rate limit is exhausted", async () => {
      const fixedNow = Date.parse("2026-12-20T14:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });
      const clientHeaders = { "CF-Connecting-IP": "198.51.100.77" };

      expect((await worker.fetch(makeToolsListPost(WORKER_MCP_URL, clientHeaders, 1))).status).toBe(
        200,
      );
      expect((await worker.fetch(makeToolsListPost(WORKER_MCP_URL, clientHeaders, 2))).status).toBe(
        429,
      );

      const jsonRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { ...clientHeaders, Accept: "application/json" } }),
      );
      await expectDiscoveryJsonResponse(jsonRes);

      const htmlRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { ...clientHeaders, Accept: "text/html" } }),
      );
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(htmlRes.headers.get("vary")).toBe("Accept");
      expectCorsHeaders(htmlRes.headers);

      const optionsRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { method: "OPTIONS", headers: clientHeaders }),
      );
      expect(optionsRes.status).toBe(204);
      expectCorsHeaders(optionsRes.headers);
    });

    it("serves GET / discovery through the default Worker export", async () => {
      const response = await defaultWorker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "application/json" } }),
      );
      await expectDiscoveryJsonResponse(response);
    });
  });

  describe("Accept header content negotiation and quality weights", () => {
    it.each([
      ["direct text/html", "text/html"],
      [
        "standard browser Accept",
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      ],
      [
        "equal non-zero q between text/html and application/json",
        "text/html;q=0.8, application/json;q=0.8",
      ],
      [
        "text/html strictly higher than application/json",
        "application/json;q=0.5, text/html;q=0.9",
      ],
      [
        "text/html with extra media parameters before q",
        "text/html; charset=utf-8; q=0.7, application/json; q=0.4",
      ],
      ["case-insensitive media types and Q parameter", "Text/HTML; Q=0.6, Application/JSON; Q=0.6"],
      [
        "explicit application/json;q=0 overrides wildcard",
        "text/html;q=0.5, application/json;q=0, */*;q=0.9",
      ],
      [
        "duplicate text/html takes highest valid q",
        "text/html;q=0.2, text/html;q=0.9, application/json;q=0.5",
      ],
      ["RFC 9110 trailing-dot q=1.", "text/html;q=1., application/json;q=0.9"],
    ])("serves HTML with Vary: Accept and CORS for %s", async (_label, acceptHeader) => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: acceptHeader } }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("vary")).toBe("Accept");
      expectCorsHeaders(response.headers);
      expect((await response.text()).toLowerCase()).toContain("<!doctype html>");
    });

    it.each([
      ["explicit application/json", "application/json"],
      ["wildcard */*", "*/*"],
      ["text/* wildcard without explicit text/html", "text/*"],
      ["empty Accept header", ""],
      ["explicit text/html;q=0", "text/html;q=0"],
      ["text/html;q=0.000 with wildcard", "text/html;q=0.000, */*;q=0.8"],
      ["RFC 9110 trailing-dot q=0.", "text/html;q=0."],
      [
        "application/json strictly higher than text/html",
        "text/html;q=0.5, application/json;q=0.9",
      ],
      ["implicit q=1 application/json over text/html;q=0.8", "application/json, text/html;q=0.8"],
      ["wildcard higher than explicit text/html", "text/html;q=0.5, */*;q=0.8"],
      ["application/* higher than explicit text/html", "text/html;q=0.5, application/*;q=0.8"],
      ["malformed q value on text/html", "text/html;q=invalid"],
      ["out-of-range q > 1 on text/html", "text/html;q=1.5"],
      ["negative q on text/html", "text/html;q=-0.5"],
      ["over-precision q with >3 fractional digits", "text/html;q=0.1234"],
    ])("serves JSON discovery with Vary: Accept and CORS for %s", async (_label, acceptHeader) => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: acceptHeader } }),
      );
      await expectDiscoveryJsonResponse(response);
    });
  });

  describe("self-contained HTML5 setup landing page", () => {
    it("renders a self-contained HTML5 page with inline CSS and zero external scripts or assets", async () => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }),
      );
      const html = await response.text();

      expect(html).toMatch(/^<!doctype html>/i);
      expect(html).toContain("<style>");
      expect(html).toContain("</style>");
      expect(html).not.toMatch(/<script\b/i);
      expect(html).not.toMatch(/<link\b/i);
      expect(html).not.toMatch(/<img\b/i);
      expect(html).not.toMatch(/<iframe\b/i);
      expect(html).not.toMatch(/url\(\s*['"]?https?:/i);
      expect(html).toContain(SERVER_NAME);
      expect(html).toContain(DEFAULT_VERSION);
      expect(html).toContain("16");
    });

    it("pre-populates the live deployment origin into valid JSON setup snippets for Antigravity, Claude Desktop, Cursor, and VS Code", async () => {
      const liveOrigin = "https://opende-mcp.my-fork.workers.dev";
      const expectedMcpUrl = `${liveOrigin}/mcp`;
      const response = await createWorkerHandler().fetch(
        new Request(`${liveOrigin}/`, {
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
        }),
      );
      const html = await response.text();

      expect(html).toContain("Antigravity");
      expect(html).toContain("Claude Desktop");
      expect(html).toContain("Cursor");
      expect(html).toContain("VS Code");

      const jsonSnippets = extractParsedJsonCodeBlocks(html);
      expect(jsonSnippets).toContainEqual({
        mcpServers: { opende: { serverUrl: expectedMcpUrl } },
      });
      expect(jsonSnippets).toContainEqual({
        mcpServers: {
          opende: { command: "npx", args: ["-y", "mcp-remote", expectedMcpUrl] },
        },
      });
      expect(jsonSnippets).toContainEqual({
        mcpServers: { opende: { url: expectedMcpUrl } },
      });
      expect(jsonSnippets).toContainEqual({
        servers: { opende: { type: "http", url: expectedMcpUrl } },
      });
    });

    it("preserves non-default scheme and port from request.url in live snippets", async () => {
      const localOrigin = "http://127.0.0.1:8787";
      const response = await createWorkerHandler().fetch(
        new Request(`${localOrigin}/`, { headers: { Accept: "text/html" } }),
      );
      const jsonSnippets = extractParsedJsonCodeBlocks(await response.text());

      expect(jsonSnippets).toContainEqual({
        mcpServers: { opende: { serverUrl: `${localOrigin}/mcp` } },
      });
    });

    it("documents ?packs= and X-Mcp-Packs filtering plus optional X-*-Api-Key unlock (off by default)", async () => {
      const liveOrigin = "https://mcp.example.dev";
      const response = await createWorkerHandler().fetch(
        new Request(`${liveOrigin}/`, { headers: { Accept: "text/html" } }),
      );
      const html = await response.text();

      expect(html).toContain("?packs=");
      expect(html).toContain(`${liveOrigin}/mcp?packs=`);
      expect(html).toContain(PACKS_HEADER);
      expect(html).toContain(KEY_HEADERS.tankerkoenig);
      expect(html).toContain(KEY_HEADERS.bundestagDip);
      expect(html).toContain(KEY_HEADERS.lobbyregister);
      expect(html).toContain("de_fuel_prices");
      expect(html).toContain("de_bundestag_bills");
      expect(html).toContain("de_lobbyregister");
      expect(html.toLowerCase()).toContain("off by default");

      const jsonSnippets = extractParsedJsonCodeBlocks(html);
      expect(jsonSnippets.some((snippet) => JSON.stringify(snippet).includes(PACKS_HEADER))).toBe(
        true,
      );
      expect(
        jsonSnippets.some((snippet) => {
          const serialized = JSON.stringify(snippet);
          return (
            serialized.includes(KEY_HEADERS.tankerkoenig) &&
            serialized.includes(KEY_HEADERS.bundestagDip) &&
            serialized.includes(KEY_HEADERS.lobbyregister)
          );
        }),
      ).toBe(true);
    });

    it("includes sample prompts and links to /healthz, /mcp, and GitHub documentation", async () => {
      const customDocsUrl = "https://github.com/example/custom-docs";
      const response = await createWorkerHandler({
        version: "1.2.3",
        docsUrl: customDocsUrl,
      }).fetch(new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }));
      const html = await response.text();

      expect(html).toContain("1.2.3");
      expect(html).toContain('href="/healthz"');
      expect(html).toContain('href="/mcp"');
      expect(html).toContain(`href="${customDocsUrl}"`);
      expect(html.toLowerCase()).toContain("sample prompts");
      expect(html).toContain("Autobahn");
      expect(html).toContain("NINA");
    });

    it("HTML-escapes metacharacters in version and valid https docsUrl overrides", async () => {
      const response = await createWorkerHandler({
        version: "1.0.0\"><script>alert(1)</script>&test='1'",
        docsUrl: 'https://docs.example.dev/guide?a=1&b="x"',
      }).fetch(new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }));
      const html = await response.text();

      expect(html).not.toContain("<script>");
      expect(html).toContain(
        "1.0.0&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;test=&#39;1&#39;",
      );
      expect(html).toContain('href="https://docs.example.dev/guide?a=1&amp;b=&quot;x&quot;"');
    });

    it("HTML-escapes adversarial characters in dynamic origin values", () => {
      const html = renderLandingPageHtml({
        origin: "https://evil.example/\"'<script>alert(1)</script>&x=1",
      });

      expect(html).not.toContain("<script>");
      expect(html).not.toContain("\"'<script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    });

    it("includes semantic landmarks, skip link, meta description, and Cohere design tokens with focus and reduced-motion rules", () => {
      const html = renderLandingPageHtml({ origin: WORKER_ORIGIN });

      expect(html).toContain('<meta name="description"');
      expect(html).toContain('class="skip-link" href="#main-content"');
      expect(html).toContain("<header");
      expect(html).toContain('<main id="main-content">');
      expect(html).toContain("<footer");
      expect(html).toContain("--color-forest: #003c33");
      expect(html).toContain("--color-mineral: #f0eee9");
      expect(html).toContain("--color-coral: #ff7759");
      expect(html).toContain("--color-ink: #17171c");
      expect(html).toContain(":focus-visible");
      expect(html).toContain("prefers-reduced-motion: reduce");
      expect(html).toContain("overflow-x: clip");
    });
  });
});
