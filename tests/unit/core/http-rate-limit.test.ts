import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { TtlLruCache, type CachedJsonEnvelope } from "../../../src/core/cache.js";
import { RateLimitError } from "../../../src/core/errors.js";
import { createHttpClient } from "../../../src/core/http.js";
import { HostRateLimiter } from "../../../src/core/rate-limiter.js";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("createHttpClient (per-host fair-use rate limiting)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("enforces Tagesschau 50/60m ceiling across shared clients, skips limiter on cache hits, and isolates other hosts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();
    const sharedLimiter = new HostRateLimiter();
    const client1 = createHttpClient({ cache: sharedCache, rateLimiter: sharedLimiter });
    const client2 = createHttpClient({ cache: sharedCache, rateLimiter: sharedLimiter });
    const schema = z.object({ ok: z.boolean() });

    for (let i = 0; i < 50; i += 1) {
      const res = await (i % 2 === 0 ? client1 : client2).fetchJson(
        `https://www.tagesschau.de/api2u/news/?page=${i}`,
        { schema },
      );
      expect(res.cached).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(50);

    await expect(
      client1.fetchJson("https://www.tagesschau.de/api2u/news/?page=50", { schema }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof RateLimitError &&
        error.host === "www.tagesschau.de" &&
        error.retryAfterSeconds === 72
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(50);

    // Already-cached Tagesschau URL still succeeds while rate-limited
    const cachedHit = await client2.fetchJson("https://www.tagesschau.de/api2u/news/?page=0", {
      schema,
    });
    expect(cachedHit.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(50);

    // Default host enforces 60 req/min independently
    for (let i = 0; i < 60; i += 1) {
      await client1.fetchJson(`https://api.brightsky.dev/weather?idx=${i}`, {
        schema,
        ttlSeconds: 0,
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(110);

    await expect(
      client1.fetchJson("https://api.brightsky.dev/weather?idx=60", { schema, ttlSeconds: 0 }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(fetchMock).toHaveBeenCalledTimes(110);
    expect(stderrSpy).toHaveBeenCalled();
  });
});
