import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY_HEADERS } from "../../src/core/config.js";
import { createWorkerHandler, type WorkerHandler } from "../../src/worker.js";
import { IpRateLimiter } from "../../src/worker-hardening.js";
import { createSpyLogger, expectCorsHeaders } from "../helpers/web-test-helpers.js";
import {
  WORKER_HEALTHZ_URL,
  WORKER_MCP_URL,
  makeToolsListPost,
} from "../helpers/worker-test-harness.js";

const BODY_CAP_BYTES = 65_536;
const textEncoder = new TextEncoder();

interface DuplexRequestInit extends RequestInit {
  duplex?: "half";
}

function makeJsonPost(body: string | Uint8Array, extraHeaders?: Record<string, string>): Request {
  return new Request(WORKER_MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body,
  });
}

function makeStreamingPost(
  stream: ReadableStream<Uint8Array>,
  extraHeaders?: Record<string, string>,
): Request {
  const init: DuplexRequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: stream,
    duplex: "half",
  };
  return new Request(WORKER_MCP_URL, init);
}

function buildSizedToolsListJson(targetBytes: number, padChar: string = "a"): Uint8Array {
  const prefix = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"pad":"';
  const suffix = '"}}}';
  const padUnitBytes = textEncoder.encode(padChar).byteLength;
  const overhead = textEncoder.encode(prefix).byteLength + textEncoder.encode(suffix).byteLength;
  const remaining = targetBytes - overhead;
  const repeatCount = Math.floor(remaining / padUnitBytes);
  const trailingSpaces = remaining - repeatCount * padUnitBytes;
  const encoded = textEncoder.encode(
    `${prefix}${padChar.repeat(repeatCount)}${" ".repeat(trailingSpaces)}${suffix}`,
  );
  expect(encoded.byteLength).toBe(targetBytes);
  return encoded;
}

function postToolsList(
  worker: WorkerHandler,
  headers?: Record<string, string>,
  id: number = 1,
): Promise<Response> {
  return worker.fetch(makeToolsListPost(WORKER_MCP_URL, headers, id));
}

async function expectTooLarge413(response: Response, maxBytes = BODY_CAP_BYTES): Promise<void> {
  expect(response.status).toBe(413);
  expect(response.headers.get("content-type")).toContain("application/json");
  expectCorsHeaders(response.headers);
  expect(await response.json()).toEqual({
    jsonrpc: "2.0",
    error: { code: -32000, message: `Payload Too Large: request body exceeds ${maxBytes} bytes.` },
    id: null,
  });
}

describe("Cloudflare Worker /mcp edge hardening", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("streaming 64 KB body cap and JSON parse errors", () => {
    it("fast-rejects declared Content-Length > 65,536 bytes as 413 with CORS without reading body", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const pullSpy = vi.fn();
      const cancelSpy = vi.fn();
      const stream = new ReadableStream<Uint8Array>({ pull: pullSpy, cancel: cancelSpy });

      const response = await worker.fetch(
        makeStreamingPost(stream, { "Content-Length": String(BODY_CAP_BYTES + 1) }),
      );

      expect(pullSpy).not.toHaveBeenCalled();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      await expectTooLarge413(response);
    });

    it("accepts valid UTF-8 JSON payloads up to and including exactly 65,536 bytes", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const response = await worker.fetch(
        makeJsonPost(buildSizedToolsListJson(BODY_CAP_BYTES, "ä")),
      );

      expect(response.status).toBe(200);
      expectCorsHeaders(response.headers);
      const body = (await response.json()) as { id: number; result?: { tools: unknown[] } };
      expect(body.id).toBe(1);
      expect(body.result?.tools).toHaveLength(16);
    });

    it("rejects a 65,537-byte malformed UTF-8 JSON payload as 413 (not 400 -32700) before JSON parsing", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      // 1 ASCII byte + 32,768 two-byte UTF-8 chars = 65,537 bytes (32,769 chars < 65,536) and invalid JSON.
      const malformedOversizedUtf8 = textEncoder.encode(`{${"ä".repeat(32_768)}`);
      expect(malformedOversizedUtf8.byteLength).toBe(BODY_CAP_BYTES + 1);

      const response = await worker.fetch(makeJsonPost(malformedOversizedUtf8));

      await expectTooLarge413(response);
    });

    it("stream-cancels chunked bodies > 65,536 bytes without Content-Length and stops pulling", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const chunks = [
        new Uint8Array(32_768).fill(0x7b),
        new Uint8Array(32_769).fill(0x7b),
        new Uint8Array(1_024).fill(0x7b),
      ];
      let pulled = 0;
      let cancelled = false;

      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = chunks[pulled];
          if (next === undefined) {
            controller.close();
            return;
          }
          pulled += 1;
          controller.enqueue(next);
        },
        cancel() {
          cancelled = true;
        },
      });

      const response = await worker.fetch(makeStreamingPost(stream));

      expect(cancelled).toBe(true);
      expect(pulled).toBe(2);
      await expectTooLarge413(response);
    });

    it("rejects streaming bodies > 65,536 bytes even when Content-Length is spoofed smaller", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      let pulled = 0;
      let cancelled = false;

      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          if (pulled === 1) controller.enqueue(new Uint8Array(40_000).fill(0x7b));
          else if (pulled === 2) controller.enqueue(new Uint8Array(25_537).fill(0x7b));
          else controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });

      const response = await worker.fetch(makeStreamingPost(stream, { "Content-Length": "100" }));

      expect(cancelled).toBe(true);
      expect(pulled).toBe(2);
      await expectTooLarge413(response);
    });

    it.each([
      ["non-numeric", "abc"],
      ["negative", "-1"],
      ["duplicate values", "10, 999999"],
    ])(
      "falls back to streaming enforcement when Content-Length is malformed (%s)",
      async (_label, contentLength) => {
        const worker = createWorkerHandler({ edgeCache: null });
        let pulled = 0;
        let cancelled = false;

        const oversizedStream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            if (pulled === 1) controller.enqueue(new Uint8Array(40_000).fill(0x7b));
            else if (pulled === 2) controller.enqueue(new Uint8Array(25_537).fill(0x7b));
            else controller.close();
          },
          cancel() {
            cancelled = true;
          },
        });

        const rejected = await worker.fetch(
          makeStreamingPost(oversizedStream, { "Content-Length": contentLength }),
        );
        expect(cancelled).toBe(true);
        expect(pulled).toBe(2);
        await expectTooLarge413(rejected);

        const validBytes = buildSizedToolsListJson(128);
        const validStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(validBytes);
            controller.close();
          },
        });
        const accepted = await worker.fetch(
          makeStreamingPost(validStream, { "Content-Length": contentLength }),
        );
        expect(accepted.status).toBe(200);
        expectCorsHeaders(accepted.headers);
      },
    );

    it("honors custom maxBodyBytes and falls back to 65,536 bytes on invalid maxBodyBytes", async () => {
      const customWorker = createWorkerHandler({ edgeCache: null, maxBodyBytes: 128 });
      expect((await customWorker.fetch(makeJsonPost(buildSizedToolsListJson(128)))).status).toBe(
        200,
      );
      await expectTooLarge413(
        await customWorker.fetch(makeJsonPost(buildSizedToolsListJson(129))),
        128,
      );

      const fallbackWorker = createWorkerHandler({ edgeCache: null, maxBodyBytes: 0 });
      expect(
        (await fallbackWorker.fetch(makeJsonPost(buildSizedToolsListJson(BODY_CAP_BYTES)))).status,
      ).toBe(200);
      await expectTooLarge413(
        await fallbackWorker.fetch(makeJsonPost(buildSizedToolsListJson(BODY_CAP_BYTES + 1))),
      );
    });

    it("decodes multi-byte UTF-8 characters split across streaming chunks within the cap", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const encoded = textEncoder.encode(
        '{"jsonrpc":"2.0","id":7,"method":"tools/list","params":{"_meta":{"city":"München"}}}',
      );
      const splitIndex = encoded.indexOf(0xc3) + 1;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoded.subarray(0, splitIndex));
          controller.enqueue(encoded.subarray(splitIndex));
          controller.close();
        },
      });

      const response = await worker.fetch(makeStreamingPost(stream));

      expect(response.status).toBe(200);
      expectCorsHeaders(response.headers);
      expect((await response.json()) as { id: number }).toMatchObject({ id: 7 });
    });

    it.each([
      ["truncated JSON", '{"jsonrpc":"2.0","id":1'],
      ["plain text", "not-json"],
      ["empty string", ""],
      ["invalid UTF-8 bytes", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])],
    ])("returns 400 JSON-RPC -32700 parse error with CORS headers for %s", async (_label, body) => {
      const response = await createWorkerHandler({ edgeCache: null }).fetch(makeJsonPost(body));

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toContain("application/json");
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32700, message: "Parse error: Invalid JSON" },
        id: null,
      });
    });

    it("returns 400 JSON-RPC -32700 parse error with CORS headers when POST /mcp has null body", async () => {
      const response = await createWorkerHandler({ edgeCache: null }).fetch(
        new Request(WORKER_MCP_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
        }),
      );

      expect(response.status).toBe(400);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32700, message: "Parse error: Invalid JSON" },
        id: null,
      });
    });

    it("returns 500 JSON-RPC error with CORS and redacted logs on unexpected body stream failure", async () => {
      const logger = createSpyLogger();
      const worker = createWorkerHandler({ edgeCache: null, logger });
      const secret = "tk-stream-error-secret-999";
      const brokenStream = new ReadableStream<Uint8Array>({
        pull() {
          throw new Error(`Stream exploded carrying ${secret}`);
        },
      });

      const response = await worker.fetch(
        makeStreamingPost(brokenStream, { [KEY_HEADERS.tankerkoenig]: secret }),
      );

      expect(response.status).toBe(500);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
      const logged = JSON.stringify(vi.mocked(logger.error).mock.calls);
      expect(logged).toContain("[REDACTED]");
      expect(logged).not.toContain(secret);
    });
  });

  describe("bounded per-IP token-bucket rate limiting (CF-Connecting-IP)", () => {
    it("enforces default 60 req / 60,000 ms per CF-Connecting-IP with 429, Retry-After, CORS, and exact refill window", async () => {
      let currentNow = Date.parse("2026-12-20T12:00:00.000Z");
      const worker = createWorkerHandler({ edgeCache: null, now: () => currentNow });
      const ip = { "CF-Connecting-IP": "198.51.100.10" };

      for (let i = 1; i <= 60; i += 1) {
        expect((await postToolsList(worker, ip, i)).status).toBe(200);
      }

      const throttled = await postToolsList(worker, ip, 61);
      expect(throttled.status).toBe(429);
      expect(throttled.headers.get("content-type")).toContain("application/json");
      expectCorsHeaders(throttled.headers);
      expect(throttled.headers.get("retry-after")).toBe("1");
      expect(await throttled.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Too Many Requests: rate limit exceeded. Retry after 1s." },
        id: null,
      });

      // 60 req / 60,000 ms = 1 token per 1,000 ms: 999 ms is still short, +1 ms refills exactly 1 token.
      currentNow += 999;
      const stillThrottled = await postToolsList(worker, ip, 62);
      expect(stillThrottled.status).toBe(429);
      expect(stillThrottled.headers.get("retry-after")).toBe("1");

      currentNow += 1;
      const recovered = await postToolsList(worker, ip, 63);
      expect(recovered.status).toBe(200);
      expectCorsHeaders(recovered.headers);

      expect((await postToolsList(worker, ip, 64)).status).toBe(429);
    });

    it("computes Retry-After integer seconds and recovers cleanly once a token refills", async () => {
      let currentNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 2,
        windowMs: 60_000,
        now: () => currentNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => currentNow });
      const ip = { "CF-Connecting-IP": "198.51.100.20" };

      expect((await postToolsList(worker, ip, 1)).status).toBe(200);
      expect((await postToolsList(worker, ip, 2)).status).toBe(200);

      const first429 = await postToolsList(worker, ip, 3);
      expect(first429.status).toBe(429);
      expect(first429.headers.get("retry-after")).toBe("30");

      currentNow += 15_000;
      const halfRefill429 = await postToolsList(worker, ip, 4);
      expect(halfRefill429.status).toBe(429);
      expect(halfRefill429.headers.get("retry-after")).toBe("15");

      currentNow += 15_000;
      const recovered = await postToolsList(worker, ip, 5);
      expect(recovered.status).toBe(200);
      expectCorsHeaders(recovered.headers);
    });

    it("isolates distinct CF-Connecting-IP addresses and normalizes IPv6 case", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 2,
        windowMs: 60_000,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });

      expect((await postToolsList(worker, { "CF-Connecting-IP": "2001:DB8::1" }, 1)).status).toBe(
        200,
      );
      expect((await postToolsList(worker, { "CF-Connecting-IP": " 2001:db8::1 " }, 2)).status).toBe(
        200,
      );
      expect((await postToolsList(worker, { "CF-Connecting-IP": "2001:db8::1" }, 3)).status).toBe(
        429,
      );

      expect((await postToolsList(worker, { "CF-Connecting-IP": "203.0.113.42" }, 4)).status).toBe(
        200,
      );
    });

    it("groups missing/blank CF-Connecting-IP under a fixed anonymous bucket ignoring X-Forwarded-For", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 2,
        windowMs: 60_000,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });

      expect((await postToolsList(worker, { "X-Forwarded-For": "10.0.0.1" }, 1)).status).toBe(200);
      expect(
        (await postToolsList(worker, { "CF-Connecting-IP": "   ", "X-Forwarded-For": "10.0.0.2" }))
          .status,
      ).toBe(200);
      expect((await postToolsList(worker, { "X-Forwarded-For": "10.0.0.3" }, 3)).status).toBe(429);
    });

    it("does not allow spoofed X-Forwarded-For headers to bypass a CF-Connecting-IP bucket", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });

      expect(
        (
          await postToolsList(worker, {
            "CF-Connecting-IP": "198.51.100.77",
            "X-Forwarded-For": "1.1.1.1",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postToolsList(worker, {
            "CF-Connecting-IP": "198.51.100.77",
            "X-Forwarded-For": "2.2.2.2",
          })
        ).status,
      ).toBe(429);
    });

    it("leaves GET /healthz and OPTIONS /mcp unthrottled even when the caller IP is rate-limited", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });
      const ip = { "CF-Connecting-IP": "198.51.100.99" };

      expect((await postToolsList(worker, ip, 1)).status).toBe(200);
      expect((await postToolsList(worker, ip, 2)).status).toBe(429);

      const healthz = await worker.fetch(new Request(WORKER_HEALTHZ_URL, { headers: ip }));
      expect(healthz.status).toBe(200);
      expectCorsHeaders(healthz.headers);

      const preflight = await worker.fetch(
        new Request(WORKER_MCP_URL, { method: "OPTIONS", headers: ip }),
      );
      expect(preflight.status).toBe(204);
      expectCorsHeaders(preflight.headers);
    });

    it("rejects rate-limited POST /mcp before reading or parsing the request body", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });
      const ip = { "CF-Connecting-IP": "198.51.100.55" };

      expect((await postToolsList(worker, ip, 1)).status).toBe(200);

      const pullSpy = vi.fn();
      const cancelSpy = vi.fn();
      const stream = new ReadableStream<Uint8Array>({ pull: pullSpy, cancel: cancelSpy });

      const throttled = await worker.fetch(makeStreamingPost(stream, ip));
      expect(throttled.status).toBe(429);
      expectCorsHeaders(throttled.headers);
      expect(pullSpy).not.toHaveBeenCalled();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it("returns 500 JSON-RPC error with CORS and redacted logs when rate limiter throws unexpectedly", async () => {
      const logger = createSpyLogger();
      const secret = "tk-rate-limiter-secret-777";
      const worker = createWorkerHandler({
        edgeCache: null,
        logger,
        now: () => {
          throw new Error(`Clock failure leaking ${secret}`);
        },
      });

      const response = await postToolsList(worker, {
        "CF-Connecting-IP": "198.51.100.88",
        [KEY_HEADERS.tankerkoenig]: secret,
      });

      expect(response.status).toBe(500);
      expectCorsHeaders(response.headers);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
      const logged = JSON.stringify(vi.mocked(logger.error).mock.calls);
      expect(logged).toContain("[REDACTED]");
      expect(logged).not.toContain(secret);
    });

    it("refreshes LRU recency so an older active/hammering IP survives eviction ahead of an idle IP", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        maxBuckets: 2,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });
      const hammeringIp = { "CF-Connecting-IP": "192.0.2.100" };
      const idleIp = { "CF-Connecting-IP": "192.0.2.101" };
      const newcomerIp = { "CF-Connecting-IP": "192.0.2.102" };

      expect((await postToolsList(worker, hammeringIp, 1)).status).toBe(200);
      expect((await postToolsList(worker, idleIp, 2)).status).toBe(200);

      // Hammering IP hits again -> denied, and its bucket moves to most-recently-used.
      expect((await postToolsList(worker, hammeringIp, 3)).status).toBe(429);

      // Newcomer forces eviction under maxBuckets = 2 -> idleIp is evicted, hammeringIp stays tracked.
      expect((await postToolsList(worker, newcomerIp, 4)).status).toBe(200);
      expect(ipRateLimiter.size).toBe(2);

      expect((await postToolsList(worker, hammeringIp, 5)).status).toBe(429);
      expect((await postToolsList(worker, idleIp, 6)).status).toBe(200);
    });

    it("falls back to safe defaults when IpRateLimiter receives non-positive limits", () => {
      let currentNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: -1,
        windowMs: 0,
        maxBuckets: 0,
        now: () => currentNow,
      });

      for (let i = 0; i < 60; i += 1) {
        expect(ipRateLimiter.consume("192.0.2.200")).toEqual({ allowed: true });
      }
      expect(ipRateLimiter.consume("192.0.2.200")).toEqual({
        allowed: false,
        retryAfterSeconds: 1,
      });

      currentNow += 1_000;
      expect(ipRateLimiter.consume("192.0.2.200")).toEqual({ allowed: true });
    });

    it("prunes refilled stale buckets before evicting active buckets", async () => {
      let currentNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        maxBuckets: 3,
        now: () => currentNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => currentNow });

      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.1" })).status).toBe(200);
      currentNow += 60_000; // 192.0.2.1 is now fully refilled (stale)

      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.2" })).status).toBe(200);
      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.3" })).status).toBe(200);
      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.4" })).status).toBe(200);

      expect(ipRateLimiter.size).toBe(3);
      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.2" })).status).toBe(429);
    });

    it("evicts oldest active buckets to keep storage strictly bounded under high IP cardinality", async () => {
      const fixedNow = Date.parse("2026-12-20T12:00:00.000Z");
      const ipRateLimiter = new IpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        maxBuckets: 3,
        now: () => fixedNow,
      });
      const worker = createWorkerHandler({ edgeCache: null, ipRateLimiter, now: () => fixedNow });

      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.10" })).status).toBe(200);
      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.10" })).status).toBe(429);

      for (let i = 11; i < 60; i += 1) {
        expect(
          (await postToolsList(worker, { "CF-Connecting-IP": `198.51.100.${i}` })).status,
        ).toBe(200);
        expect(ipRateLimiter.size).toBeLessThanOrEqual(3);
      }

      // Oldest IP was evicted under capacity pressure and starts with a fresh bucket
      expect((await postToolsList(worker, { "CF-Connecting-IP": "192.0.2.10" })).status).toBe(200);
      expect(ipRateLimiter.size).toBe(3);
    });
  });
});
