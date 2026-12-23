import { describe, expect, it, vi } from "vitest";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "../../src/core/http.js";
import { SERVER_NAME } from "../../src/server.js";
import defaultWorker, { createWorkerHandler } from "../../src/worker.js";
import { IpRateLimiter } from "../../src/worker-hardening.js";
import { expectCorsHeaders } from "../helpers/web-test-helpers.js";
import {
  WORKER_MCP_URL,
  WORKER_ORIGIN,
  makeToolsListPost,
} from "../helpers/worker-test-harness.js";

const WORKER_ROOT_URL = `${WORKER_ORIGIN}/`;
const MOCK_ASTRO_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>opende-mcp</title></head><body><main id="main-content">Astro landing page</main></body></html>';

function createMockAssetsEnv(
  html = MOCK_ASTRO_HTML,
  extraHeaders?: Readonly<Record<string, string>>,
): {
  env: Env;
  fetchSpy: ReturnType<typeof vi.fn>;
} {
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const method = input instanceof Request ? input.method : "GET";
    return new Response(method === "HEAD" ? null : html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...extraHeaders,
      },
    });
  });

  return {
    env: {
      ASSETS: {
        fetch: fetchSpy,
      } as unknown as Fetcher,
    },
    fetchSpy,
  };
}

async function expectDiscoveryJsonResponse(
  response: Response,
  expected: { version?: string; docsUrl?: string } = {},
): Promise<void> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("vary")).toBe("Accept, User-Agent");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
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

    it("supports HEAD / for JSON discovery with empty body and matching headers", async () => {
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { method: "HEAD", headers: { Accept: "application/json" } }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("vary")).toBe("Accept, User-Agent");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expectCorsHeaders(response.headers);
      expect(await response.text()).toBe("");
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

    it("falls back to PROJECT_REPO_URL consistently when docsUrl is unsafe or blank", async () => {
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
      "returns 405 Method Not Allowed with Allow: GET, HEAD, OPTIONS and CORS headers for %s /",
      async (method) => {
        const response = await createWorkerHandler().fetch(
          new Request(WORKER_ROOT_URL, { method }),
        );

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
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
      const { env } = createMockAssetsEnv();
      const clientHeaders = { "CF-Connecting-IP": "198.51.100.77" };

      expect(
        (await worker.fetch(makeToolsListPost(WORKER_MCP_URL, clientHeaders, 1), env)).status,
      ).toBe(200);
      expect(
        (await worker.fetch(makeToolsListPost(WORKER_MCP_URL, clientHeaders, 2), env)).status,
      ).toBe(429);

      const jsonRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { ...clientHeaders, Accept: "application/json" } }),
        env,
      );
      await expectDiscoveryJsonResponse(jsonRes);

      const htmlRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { headers: { ...clientHeaders, Accept: "text/html" } }),
        env,
      );
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(htmlRes.headers.get("vary")).toBe("Accept, User-Agent");
      expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
      expectCorsHeaders(htmlRes.headers);

      const optionsRes = await worker.fetch(
        new Request(WORKER_ROOT_URL, { method: "OPTIONS", headers: clientHeaders }),
        env,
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

  describe("Accept header content negotiation, quality weights, and static assets delegation", () => {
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
    ])("delegates HTML to env.ASSETS with Vary: Accept and CORS for %s", async (_label, accept) => {
      const { env, fetchSpy } = createMockAssetsEnv();
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: accept } }),
        env,
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("vary")).toBe("Accept, User-Agent");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expectCorsHeaders(response.headers);
      expect(await response.text()).toBe(MOCK_ASTRO_HTML);
    });

    it("preserves upstream Vary tokens from env.ASSETS without duplicating Accept or User-Agent", async () => {
      const { env } = createMockAssetsEnv(MOCK_ASTRO_HTML, {
        Vary: "Accept-Encoding, accept",
      });
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }),
        env,
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("vary")).toBe("Accept-Encoding, accept, User-Agent");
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
    ])("serves JSON discovery without invoking ASSETS for %s", async (_label, accept) => {
      const { env, fetchSpy } = createMockAssetsEnv();
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: accept } }),
        env,
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      await expectDiscoveryJsonResponse(response);
    });
  });

  describe("link-unfurler and search-crawler HTML routing on /", () => {
    it.each([
      [
        "Slackbot with wildcard Accept",
        "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
        "*/*",
      ],
      ["Twitterbot with wildcard Accept", "Twitterbot/1.0", "*/*"],
      [
        "Discordbot without Accept",
        "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
        null,
      ],
      ["WhatsApp preview fetcher", "WhatsApp/2.23.20.0 A", "*/*"],
      [
        "Facebook external hit",
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        "*/*",
      ],
      ["LinkedInBot", "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient)", "*/*"],
      ["TelegramBot", "TelegramBot (like TwitterBot)", null],
      [
        "Googlebot",
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "*/*",
      ],
      [
        "Serverdex backlink checker with wildcard Accept",
        "Serverdex/1.0 (+https://serverdex.io)",
        "*/*",
      ],
      ["ServerdexBot without Accept", "ServerdexBot/1.0 (+https://serverdex.io)", null],
    ])(
      "serves HTML from ASSETS for %s so link unfurling and SEO work reliably",
      async (_label, userAgent, accept) => {
        const { env, fetchSpy } = createMockAssetsEnv();
        const headers = new Headers({ "User-Agent": userAgent });
        if (accept !== null) {
          headers.set("Accept", accept);
        }

        const response = await createWorkerHandler().fetch(
          new Request(WORKER_ROOT_URL, { headers }),
          env,
        );

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("vary")).toBe("Accept, User-Agent");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expectCorsHeaders(response.headers);
        expect(await response.text()).toBe(MOCK_ASTRO_HTML);
      },
    );

    it("honors explicit non-HTML or q=0 Accept headers even for crawler user-agents", async () => {
      const { env, fetchSpy } = createMockAssetsEnv();

      for (const accept of [
        "application/json",
        "text/html;q=0, */*;q=0.8",
        "text/plain",
        "application/xml",
        "text/*;q=0",
        "*/*;q=0",
      ]) {
        const res = await createWorkerHandler().fetch(
          new Request(WORKER_ROOT_URL, {
            headers: { "User-Agent": "Twitterbot/1.0", Accept: accept },
          }),
          env,
        );
        await expectDiscoveryJsonResponse(res);
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("serves HTML from ASSETS for crawlers sending positive text/* wildcard", async () => {
      const { env, fetchSpy } = createMockAssetsEnv();
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, {
          headers: { "User-Agent": "Twitterbot/1.0", Accept: "text/*" },
        }),
        env,
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("vary")).toBe("Accept, User-Agent");
    });

    it("supports HEAD / for HTML browsers and link unfurlers via ASSETS", async () => {
      const { env, fetchSpy } = createMockAssetsEnv();
      const response = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, {
          method: "HEAD",
          headers: { "User-Agent": "Twitterbot/1.0", Accept: "*/*" },
        }),
        env,
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("vary")).toBe("Accept, User-Agent");
      expectCorsHeaders(response.headers);
      expect(await response.text()).toBe("");
    });

    it("returns a safe minimal HTML fallback when env.ASSETS is omitted or throws", async () => {
      const missingRes = await createWorkerHandler().fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }),
      );

      expect(missingRes.status).toBe(200);
      expect(missingRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(missingRes.headers.get("vary")).toBe("Accept, User-Agent");
      expect(missingRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(missingRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expectCorsHeaders(missingRes.headers);
      const html = await missingRes.text();
      expect(html).toContain("<!doctype html>");
      expect(html).toContain(SERVER_NAME);
      expect(html).toContain("/mcp");

      const failingAssetsEnv: Env = {
        ASSETS: {
          fetch: vi.fn().mockRejectedValueOnce(new Error("assets binding unavailable")),
        } as unknown as Fetcher,
      };
      const errorSpy = vi.fn();
      const fallbackRes = await createWorkerHandler({
        logger: { error: errorSpy, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      }).fetch(
        new Request(WORKER_ROOT_URL, { headers: { Accept: "text/html" } }),
        failingAssetsEnv,
      );

      expect(fallbackRes.status).toBe(200);
      expect(fallbackRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(fallbackRes.headers.get("vary")).toBe("Accept, User-Agent");
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to fetch landing asset from env.ASSETS",
        expect.objectContaining({ error: expect.stringContaining("assets binding unavailable") }),
      );
    });
  });
});
