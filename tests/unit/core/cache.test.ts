import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CACHE_MAX_ENTRIES,
  TtlLruCache,
  fingerprintApiKey,
} from "../../../src/core/cache.js";

describe("TtlLruCache (bounded 500-entry LRU + TTL cache)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults to 500 max entries, promotes recently read entries, and evicts the least recently used entry on the 501st insert", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const cache = new TtlLruCache<number>();
    expect(cache.getStats()).toEqual({
      size: 0,
      maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
      hits: 0,
      misses: 0,
    });
    expect(DEFAULT_CACHE_MAX_ENTRIES).toBe(500);

    for (let i = 1; i <= 500; i += 1) {
      cache.set(`key-${i}`, i, 300);
    }
    expect(cache.getStats().size).toBe(500);

    // Promote key-1 to most-recently-used so key-2 becomes the oldest
    expect(cache.get("key-1")).toBe(1);

    // 501st insert must evict key-2, keeping key-1 and key-501
    cache.set("key-501", 501, 300);
    expect(cache.getStats().size).toBe(500);
    expect(cache.get("key-2")).toBeUndefined();
    expect(cache.get("key-1")).toBe(1);
    expect(cache.get("key-501")).toBe(501);
  });

  it("expires entries after TTL, excludes expired entries from size, ignores non-positive TTLs, and tracks accurate stats", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const cache = new TtlLruCache<string>({ maxEntries: 10 });

    cache.set("ignored-zero", "nope", 0);
    cache.set("ignored-neg", "nope", -5);
    expect(cache.get("ignored-zero")).toBeUndefined();
    expect(cache.get("ignored-neg")).toBeUndefined();

    cache.set("short", "val-short", 10);
    cache.set("long", "val-long", 60);
    expect(cache.get("short")).toBe("val-short");

    vi.advanceTimersByTime(10_000);
    // Pruned in getStats() even before calling get("short")
    expect(cache.getStats()).toEqual({
      size: 1,
      maxEntries: 10,
      hits: 1,
      misses: 2,
    });

    expect(cache.get("short")).toBeUndefined();
    expect(cache.get("long")).toBe("val-long");
    expect(cache.getStats()).toEqual({
      size: 1,
      maxEntries: 10,
      hits: 2,
      misses: 3,
    });

    cache.clear();
    expect(cache.getStats().size).toBe(0);
    expect(cache.get("long")).toBeUndefined();
  });

  it("evicts expired entries ahead of live LRU entries when inserting at capacity", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const cache = new TtlLruCache<string>({ maxEntries: 2 });
    cache.set("live-oldest", "keep-me", 60);
    cache.set("expiring-soon", "drop-me", 5);

    vi.advanceTimersByTime(5_000);
    cache.set("fresh", "new-val", 60);

    expect(cache.get("live-oldest")).toBe("keep-me");
    expect(cache.get("fresh")).toBe("new-val");
    expect(cache.get("expiring-soon")).toBeUndefined();
    expect(cache.getStats().size).toBe(2);
  });

  it("fingerprints API keys deterministically with Web Crypto SHA-256 without exposing raw key text", async () => {
    const secretA = "tk-super-secret-alpha-123";
    const secretB = "tk-super-secret-beta-456";

    const hashA1 = await fingerprintApiKey(secretA);
    const hashA2 = await fingerprintApiKey(secretA);
    const hashB = await fingerprintApiKey(secretB);

    expect(hashA1).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA1).toBe(hashA2);
    expect(hashA1).not.toBe(hashB);
    expect(hashA1).not.toContain(secretA);
    expect(hashB).not.toContain(secretB);
  });
});
