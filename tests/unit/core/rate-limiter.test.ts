import { afterEach, describe, expect, it, vi } from "vitest";
import { RateLimitError } from "../../../src/core/errors.js";
import { HostRateLimiter } from "../../../src/core/rate-limiter.js";

describe("HostRateLimiter (per-host fair-use token buckets)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("isolates buckets per hostname, matches hostnames case-insensitively, and refills tokens over time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const limiter = new HostRateLimiter();

    // Exhaust www.abgeordnetenwatch.de (25 req / 1 min) using mixed casing
    for (let i = 0; i < 25; i += 1) {
      limiter.consume(i % 2 === 0 ? "www.abgeordnetenwatch.de" : "WWW.ABGEORDNETENWATCH.DE");
    }

    expect(() => limiter.consume("www.abgeordnetenwatch.de")).toThrow(RateLimitError);
    try {
      limiter.consume("WWW.ABGEORDNETENWATCH.DE");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(RateLimitError);
      const rl = error as RateLimitError;
      expect(rl.host).toBe("www.abgeordnetenwatch.de");
      expect(rl.retryAfterSeconds).toBe(3);
    }

    // Independent host must be completely unaffected
    expect(() => limiter.consume("api.brightsky.dev")).not.toThrow();

    // Advance 3 seconds -> 1 token refills for Abgeordnetenwatch
    vi.advanceTimersByTime(3_000);
    expect(() => limiter.consume("www.abgeordnetenwatch.de")).not.toThrow();
    expect(() => limiter.consume("www.abgeordnetenwatch.de")).toThrow(RateLimitError);
  });

  it("enforces Tagesschau 50/60m ceiling and recovers after refill", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const limiter = new HostRateLimiter();
    for (let i = 0; i < 50; i += 1) {
      limiter.consume("www.tagesschau.de");
    }

    try {
      limiter.consume("www.tagesschau.de");
      expect.unreachable("Expected RateLimitError");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(RateLimitError);
      const rl = error as RateLimitError;
      expect(rl.host).toBe("www.tagesschau.de");
      expect(rl.retryAfterSeconds).toBe(72);
    }

    vi.advanceTimersByTime(72_000);
    expect(() => limiter.consume("www.tagesschau.de")).not.toThrow();
  });

  it("supports custom hostLimits overrides", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const limiter = new HostRateLimiter({
      hostLimits: { "API.Example.DE": { maxRequests: 2, windowMs: 10_000 } },
    });

    limiter.consume("api.example.de");
    limiter.consume("api.example.de");
    expect(() => limiter.consume("api.example.de")).toThrow(RateLimitError);

    vi.advanceTimersByTime(5_000);
    expect(() => limiter.consume("api.example.de")).not.toThrow();
  });
});
