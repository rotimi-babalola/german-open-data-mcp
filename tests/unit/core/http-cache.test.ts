import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { TtlLruCache, type CachedJsonEnvelope, type EdgeCache } from "../../../src/core/cache.js";
import { UpstreamHttpError } from "../../../src/core/errors.js";
import { createHttpClient } from "../../../src/core/http.js";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function createInMemoryEdgeCache() {
  const store = new Map<string, Response>();
  const match = vi.fn<EdgeCache["match"]>(async (request: Request) => {
    const stored = store.get(request.url);
    return stored ? stored.clone() : undefined;
  });
  const put = vi.fn<EdgeCache["put"]>(async (request: Request, response: Response) => {
    store.set(request.url, response.clone());
  });
  return { store, cache: { match, put } satisfies EdgeCache, match, put };
}

describe("createHttpClient (in-memory LRU+TTL, keyed SHA-256 isolation, and Cloudflare edge cache)", () => {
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

  it("isolates keyed requests by SHA-256 fingerprint across query params, headers, and apiKey without touching caches.default", async () => {
    const sharedCache = new TtlLruCache<CachedJsonEnvelope>();
    const edge = createInMemoryEdgeCache();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ owner: "user-A-query" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "user-B-query" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "anon-query" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "user-A-header" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "user-B-header" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "user-A-explicit" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "user-B-explicit" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "api_key-A" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "api_key-B" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "key-A" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "key-B" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "x-hdr-A" }))
      .mockResolvedValueOnce(jsonResponse({ owner: "x-hdr-B" }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createHttpClient({ cache: sharedCache, edgeCache: edge.cache });
    const schema = z.object({ owner: z.string() });

    const qA1 = await client.fetchJson(
      "https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5&apikey=tk-user-A",
      { schema },
    );
    const qA2 = await client.fetchJson(
      "https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5&apikey=tk-user-A",
      { schema },
    );
    const qB = await client.fetchJson(
      "https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5&apikey=tk-user-B",
      { schema },
    );
    const qAnon = await client.fetchJson(
      "https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5",
      { schema },
    );

    expect(qA1).toMatchObject({ data: { owner: "user-A-query" }, cached: false });
    expect(qA2).toMatchObject({ data: { owner: "user-A-query" }, cached: true });
    expect(qB).toMatchObject({ data: { owner: "user-B-query" }, cached: false });
    expect(qAnon).toMatchObject({ data: { owner: "anon-query" }, cached: false });
    expect(
      sharedCache.get(
        "GET:https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5&apikey=tk-user-A",
      ),
    ).toBeUndefined();

    const dipUrl = "https://search.dip.bundestag.de/api/v1/vorgang?q=klima";
    expect(
      await client.fetchJson(dipUrl, { headers: { Authorization: "ApiKey dip-A" }, schema }),
    ).toMatchObject({ data: { owner: "user-A-header" }, cached: false });
    expect(
      await client.fetchJson(dipUrl, { headers: { Authorization: "ApiKey dip-A" }, schema }),
    ).toMatchObject({ data: { owner: "user-A-header" }, cached: true });
    expect(
      await client.fetchJson(dipUrl, { headers: { Authorization: "ApiKey dip-B" }, schema }),
    ).toMatchObject({ data: { owner: "user-B-header" }, cached: false });

    const lobbyUrl = "https://www.lobbyregister.bundestag.de/api/v2/register-entries?q=bahn";
    expect(await client.fetchJson(lobbyUrl, { apiKey: "lobby-A", schema })).toMatchObject({
      data: { owner: "user-A-explicit" },
      cached: false,
    });
    expect(await client.fetchJson(lobbyUrl, { apiKey: "lobby-A", schema })).toMatchObject({
      data: { owner: "user-A-explicit" },
      cached: true,
    });
    expect(await client.fetchJson(lobbyUrl, { apiKey: "lobby-B", schema })).toMatchObject({
      data: { owner: "user-B-explicit" },
      cached: false,
    });

    expect(
      (await client.fetchJson("https://example.org/a?api_key=ak-1", { schema })).data.owner,
    ).toBe("api_key-A");
    expect(
      (await client.fetchJson("https://example.org/a?api_key=ak-2", { schema })).data.owner,
    ).toBe("api_key-B");
    expect((await client.fetchJson("https://example.org/b?key=k-1", { schema })).data.owner).toBe(
      "key-A",
    );
    expect((await client.fetchJson("https://example.org/b?key=k-2", { schema })).data.owner).toBe(
      "key-B",
    );
    expect(
      (
        await client.fetchJson("https://example.org/c", {
          headers: { "X-Tankerkoenig-Api-Key": "xtk-1" },
          schema,
        })
      ).data.owner,
    ).toBe("x-hdr-A");
    expect(
      (
        await client.fetchJson("https://example.org/c", {
          headers: { "X-Tankerkoenig-Api-Key": "xtk-2" },
          schema,
        })
      ).data.owner,
    ).toBe("x-hdr-B");

    // Only qAnon (the single zero-key GET) may touch caches.default
    expect(edge.match).toHaveBeenCalledTimes(1);
    expect(edge.put).toHaveBeenCalledTimes(1);
  });

  it("fails closed without caching when keyed: true or whitespace-only apiKey is passed", async () => {
    const edge = createInMemoryEdgeCache();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ n: 1 }))
      .mockResolvedValueOnce(jsonResponse({ n: 2 }))
      .mockResolvedValueOnce(jsonResponse({ n: 3 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createHttpClient({ edgeCache: edge.cache });
    const schema = z.object({ n: z.number() });

    const r1 = await client.fetchJson("https://example.org/ws", { apiKey: "   ", schema });
    const r2 = await client.fetchJson("https://example.org/ws", { apiKey: "   ", schema });
    const r3 = await client.fetchJson("https://example.org/keyed-only", { keyed: true, schema });

    expect(r1).toMatchObject({ data: { n: 1 }, cached: false });
    expect(r2).toMatchObject({ data: { n: 2 }, cached: false });
    expect(r3).toMatchObject({ data: { n: 3 }, cached: false });
    expect(edge.match).not.toHaveBeenCalled();
    expect(edge.put).not.toHaveBeenCalled();
  });

  it("hydrates cold isolates from caches.default, skips POST and edgeCache: null, and fails open on edge errors", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const edge = createInMemoryEdgeCache();
    vi.stubGlobal("caches", { default: edge.cache });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ rate: 1.08 }))
      .mockResolvedValueOnce(jsonResponse({ valid: true }))
      .mockResolvedValueOnce(jsonResponse({ v: "no-edge" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const url = "https://api.frankfurter.dev/v1/latest?from=EUR&to=USD";
    const schema = z.object({ rate: z.number() });

    const isolate1 = createHttpClient();
    const first = await isolate1.fetchJson(url, { schema, ttlSeconds: 600 });
    expect(first).toEqual({
      data: { rate: 1.08 },
      cached: false,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });
    const stored = edge.store.get(url);
    expect(stored?.headers.get("cache-control")).toBe("public, max-age=600");
    expect(stored?.headers.get("content-type")).toBe("application/json");

    const isolate2 = createHttpClient();
    const fromEdge = await isolate2.fetchJson(url, { schema, ttlSeconds: 600 });
    expect(fromEdge).toEqual({
      data: { rate: 1.08 },
      cached: true,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });
    expect(isolate2.getCacheStats().size).toBe(1);

    const postUrl = "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number";
    await isolate1.fetchJson(postUrl, {
      method: "POST",
      body: { countryCode: "DE", vatNumber: "123" },
      ttlSeconds: 900,
      schema: z.object({ valid: z.boolean() }),
    });
    expect(edge.store.has(postUrl)).toBe(false);

    const noEdgeClient = createHttpClient({ edgeCache: null });
    await noEdgeClient.fetchJson("https://example.org/no-edge", {
      schema: z.object({ v: z.string() }),
    });
    expect(edge.store.has("https://example.org/no-edge")).toBe(false);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenEdge: EdgeCache = {
      match: vi.fn().mockRejectedValue(new Error("Edge cache unavailable")),
      put: vi.fn().mockRejectedValue(new Error("Edge write failed")),
    };
    const resilient = createHttpClient({ edgeCache: brokenEdge });
    const res = await resilient.fetchJson("https://example.org/resilient", {
      schema: z.object({ ok: z.boolean() }),
    });
    expect(res).toMatchObject({ data: { ok: true }, cached: false });
    expect(stderrSpy).toHaveBeenCalled();
  });

  it("preserves Zod .transform() schemas across L1 and L2 edge cache without double-transforming or cache-busting, and isolates distinct schemas on the same URL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const edge = createInMemoryEdgeCache();
    vi.stubGlobal("caches", { default: edge.cache });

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

    // Isolate 1 populates L1 + L2
    const iso1 = createHttpClient();
    const live = await iso1.fetchJson(url, { schema: transformSchema, ttlSeconds: 120 });
    expect(live.data).toEqual({ count: 42, tenthsC: 21.5 });
    expect(live.cached).toBe(false);

    // Same isolate with a second schema reads raw JSON from L1 cleanly without casting mismatch
    const projected = await iso1.fetchJson(url, { schema: projectionSchema, ttlSeconds: 120 });
    expect(projected.data).toEqual({ city: "Berlin" });
    expect(projected.cached).toBe(true);

    // Cold-start isolate 2 hydrates from L2 without failing string->number or dividing tenthsC twice
    const iso2 = createHttpClient();
    const hydrated = await iso2.fetchJson(url, { schema: transformSchema, ttlSeconds: 120 });
    expect(hydrated).toEqual({
      data: { count: 42, tenthsC: 21.5 },
      cached: true,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("preserves remaining TTL on edge hydration, clamps clock skew, rejects corrupt retrievedAt, and skips edge for sub-second TTLs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const edge = createInMemoryEdgeCache();
    vi.stubGlobal("caches", { default: edge.cache });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ v: "fresh-edge" }))
      .mockResolvedValueOnce(jsonResponse({ v: "refreshed-after-ttl" }))
      .mockResolvedValueOnce(jsonResponse({ v: "after-corrupt" }))
      .mockResolvedValueOnce(jsonResponse({ v: "after-skew-ttl" }))
      .mockResolvedValueOnce(jsonResponse({ v: "sub-second" }));
    vi.stubGlobal("fetch", fetchMock);

    const schema = z.object({ v: z.string() });
    const edgeUrl = "https://example.org/ttl-preserve";

    const iso1 = createHttpClient();
    await iso1.fetchJson(edgeUrl, { schema, ttlSeconds: 60 });

    vi.advanceTimersByTime(40_000);
    const iso2 = createHttpClient();
    const hydrated = await iso2.fetchJson(edgeUrl, { schema, ttlSeconds: 60 });
    expect(hydrated).toEqual({
      data: { v: "fresh-edge" },
      cached: true,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });

    vi.advanceTimersByTime(20_000);
    const expired = await iso2.fetchJson(edgeUrl, { schema, ttlSeconds: 60 });
    expect(expired).toEqual({
      data: { v: "refreshed-after-ttl" },
      cached: false,
      retrievedAt: "2026-12-12T12:01:00.000Z",
    });

    // Corrupt retrievedAt in edge store is rejected as a cache miss
    const corruptUrl = "https://example.org/corrupt-edge";
    edge.store.set(
      corruptUrl,
      jsonResponse({ raw: { v: "stale" }, retrievedAt: "not-a-timestamp" }),
    );
    const afterCorrupt = await iso2.fetchJson(corruptUrl, { schema, ttlSeconds: 60 });
    expect(afterCorrupt).toMatchObject({ data: { v: "after-corrupt" }, cached: false });

    // Future-skewed retrievedAt is clamped to ttlSeconds (never extended beyond 30s)
    const skewUrl = "https://example.org/skew-edge";
    edge.store.set(
      skewUrl,
      jsonResponse({ raw: { v: "skewed" }, retrievedAt: "2026-12-12T12:05:00.000Z" }),
    );
    const iso3 = createHttpClient();
    const fromSkew = await iso3.fetchJson(skewUrl, { schema, ttlSeconds: 30 });
    expect(fromSkew).toMatchObject({ data: { v: "skewed" }, cached: true });
    vi.advanceTimersByTime(30_000);
    // Remove edge entry to verify L1 expired at exactly 30s, not 270s
    edge.store.delete(skewUrl);
    const afterSkew = await iso3.fetchJson(skewUrl, { schema, ttlSeconds: 30 });
    expect(afterSkew).toMatchObject({ data: { v: "after-skew-ttl" }, cached: false });

    // Sub-second TTLs do not write Cache-Control: max-age=0 into edge cache
    const subSecUrl = "https://example.org/sub-second";
    await iso3.fetchJson(subSecUrl, { schema, ttlSeconds: 0.5 });
    expect(edge.store.has(subSecUrl)).toBe(false);
  });
});
