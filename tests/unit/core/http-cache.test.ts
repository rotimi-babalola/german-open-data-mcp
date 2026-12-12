import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { TtlLruCache, type CachedJsonEnvelope } from "../../../src/core/cache.js";
import { UpstreamHttpError } from "../../../src/core/errors.js";
import { createHttpClient } from "../../../src/core/http.js";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("createHttpClient (in-memory LRU+TTL caching)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("caches GET responses for 300s by default, expires after TTL, honors ttlSeconds: 0, and shares cache stats", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ temp: 4.5 }))
      .mockResolvedValueOnce(jsonResponse({ temp: 5.1 }))
      .mockResolvedValueOnce(jsonResponse({ temp: 6.0 }));
    vi.stubGlobal("fetch", fetchMock);

    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();
    const clientA = createHttpClient({ cache: sharedCache });
    const clientB = createHttpClient({ cache: sharedCache });
    const schema = z.object({ temp: z.number() });
    const url = "https://api.brightsky.dev/current_weather?lat=52.52&lon=13.40";

    const first = await clientA.fetchJson(url, { schema });
    expect(first).toEqual({
      data: { temp: 4.5 },
      cached: false,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });

    vi.advanceTimersByTime(120_000);
    const second = await clientB.fetchJson(url, { schema });
    expect(second).toEqual({
      data: { temp: 4.5 },
      cached: true,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const bypassed = await clientA.fetchJson(url, { schema, ttlSeconds: 0 });
    expect(bypassed).toEqual({
      data: { temp: 5.1 },
      cached: false,
      retrievedAt: "2026-12-12T12:02:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(180_000);
    const refreshed = await clientB.fetchJson(url, { schema });
    expect(refreshed).toEqual({
      data: { temp: 6.0 },
      cached: false,
      retrievedAt: "2026-12-12T12:05:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    expect(clientA.getCacheStats()).toEqual({
      size: 1,
      maxEntries: 500,
      hits: 1,
      misses: 2,
    });
  });

  it("keeps POST requests uncached by default, supports opt-in caching via cacheKey or ttlSeconds, and never caches HTTP errors", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ valid: true }))
      .mockResolvedValueOnce(jsonResponse({ valid: true }))
      .mockResolvedValueOnce(jsonResponse({ valid: true, check: 1 }))
      .mockResolvedValueOnce(jsonResponse({ valid: true, check: 2 }))
      .mockResolvedValueOnce(jsonResponse({ valid: false, check: 3 }))
      .mockResolvedValueOnce(new Response("Server error", { status: 500 }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const client = createHttpClient();
    const url = "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number";
    const schema = z.object({ valid: z.boolean(), check: z.number().optional() });

    const p1 = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "111" },
      schema,
    });
    const p2 = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "111" },
      schema,
    });
    expect(p1.cached).toBe(false);
    expect(p2.cached).toBe(false);

    const opt1 = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "222" },
      cacheKey: "vies:DE222",
      schema,
    });
    const opt2 = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "222" },
      cacheKey: "vies:DE222",
      schema,
    });
    expect(opt1.cached).toBe(false);
    expect(opt2.cached).toBe(true);
    expect(opt2.data).toEqual({ valid: true, check: 1 });

    const ttl1 = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "333" },
      ttlSeconds: 60,
      schema,
    });
    const ttl2 = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "333" },
      ttlSeconds: 60,
      schema,
    });
    const ttlOther = await client.fetchJson(url, {
      method: "POST",
      body: { countryCode: "AT", vatNumber: "999" },
      ttlSeconds: 60,
      schema,
    });
    expect(ttl1.cached).toBe(false);
    expect(ttl2.cached).toBe(true);
    expect(ttl2.data).toEqual({ valid: true, check: 2 });
    expect(ttlOther.cached).toBe(false);
    expect(ttlOther.data).toEqual({ valid: false, check: 3 });

    await expect(
      client.fetchJson("https://example.org/flaky", { schema: z.object({ ok: z.boolean() }) }),
    ).rejects.toBeInstanceOf(UpstreamHttpError);
    const recovered = await client.fetchJson("https://example.org/flaky", {
      schema: z.object({ ok: z.boolean() }),
    });
    expect(recovered.cached).toBe(false);
    expect(recovered.data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("supports Zod .transform() and distinct schemas on the same cached URL without double-transforming", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ count: "42", tenthsC: 215, city: "Berlin" }));
    vi.stubGlobal("fetch", fetchMock);

    const transformSchema = z.object({
      count: z.string().transform((v) => Number(v)),
      tenthsC: z.number().transform((v) => v / 10),
    });
    const projectionSchema = z.object({ city: z.string() });
    const url = "https://example.org/transformed";

    const client = createHttpClient();
    const live = await client.fetchJson(url, { schema: transformSchema, ttlSeconds: 120 });
    expect(live.data).toEqual({ count: 42, tenthsC: 21.5 });
    expect(live.cached).toBe(false);

    const cachedTransform = await client.fetchJson(url, {
      schema: transformSchema,
      ttlSeconds: 120,
    });
    expect(cachedTransform.data).toEqual({ count: 42, tenthsC: 21.5 });
    expect(cachedTransform.cached).toBe(true);

    const projected = await client.fetchJson(url, { schema: projectionSchema, ttlSeconds: 120 });
    expect(projected.data).toEqual({ city: "Berlin" });
    expect(projected.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
