import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RateLimitError, ToolInputError, UpstreamHttpError } from "../../../src/core/errors.js";
import { classifyToolError, formatToolError, formatToolResult } from "../../../src/core/format.js";

function parseTextPayload(result: {
  content: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  const first = result.content[0];
  expect(first?.type).toBe("text");
  expect(typeof first?.text).toBe("string");
  return JSON.parse(first!.text!) as Record<string, unknown>;
}

describe("formatToolResult", () => {
  it("formats attributed CallToolResult JSON without mutating input", () => {
    const items = [{ id: 1, name: "Berlin" }];
    const result = formatToolResult({
      source: "openplzapi.org",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: true,
      data: { items },
    });

    expect(result.isError).toBeUndefined();
    const payload = parseTextPayload(result);
    expect(payload).toEqual({
      source: "openplzapi.org",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: true,
      data: { items: [{ id: 1, name: "Berlin" }] },
    });
    expect(payload["truncated"]).toBeUndefined();
  });

  it("truncates large array payloads cleanly within maxResponseChars while preserving valid JSON and Date fields", () => {
    const originalItems = Array.from({ length: 200 }, (_, idx) => ({
      id: idx + 1,
      title: `Roadwork segment ${idx + 1} along Autobahn A3`,
      description: "Lane closure and speed reduction between junctions.",
    }));
    const updatedAt = new Date("2026-12-12T09:30:00.000Z");
    const originalData = { roadId: "A3", updatedAt, roadworks: originalItems };

    const maxChars = 1500;
    const result = formatToolResult({
      source: "verkehr.autobahn.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: false,
      data: originalData,
      maxResponseChars: maxChars,
    });

    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(maxChars);

    const payload = JSON.parse(text) as {
      source: string;
      retrievedAt: string;
      cached: boolean;
      truncated: boolean;
      hint: string;
      data: { roadId: string; updatedAt: string; roadworks: unknown[] };
    };
    expect(payload.source).toBe("verkehr.autobahn.de");
    expect(payload.truncated).toBe(true);
    expect(typeof payload.hint).toBe("string");
    expect(payload.hint.length).toBeGreaterThan(0);
    expect(payload.data.roadId).toBe("A3");
    expect(payload.data.updatedAt).toBe("2026-12-12T09:30:00.000Z");
    expect(payload.data.roadworks.length).toBeGreaterThan(0);
    expect(payload.data.roadworks.length).toBeLessThan(originalItems.length);
    expect(originalData.roadworks.length).toBe(200);
  });

  it("synchronizes sibling count when trimming the sole array on a container, without touching unrelated counts", () => {
    const stations = Array.from({ length: 80 }, (_, idx) => ({
      id: idx + 1,
      name: `Station ${idx + 1} along federal waterway`,
    }));
    const singleResult = formatToolResult({
      source: "pegelonline.wsv.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: { count: stations.length, totalMatched: 150, stations },
      maxResponseChars: 1200,
    });
    const singlePayload = parseTextPayload(singleResult) as {
      truncated: boolean;
      data: { count: number; totalMatched: number; stations: unknown[] };
    };
    expect(singlePayload.truncated).toBe(true);
    expect(singlePayload.data.stations.length).toBeLessThan(stations.length);
    expect(singlePayload.data.count).toBe(singlePayload.data.stations.length);
    expect(singlePayload.data.totalMatched).toBe(150);

    const multiResult = formatToolResult({
      source: "verkehr.autobahn.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: {
        count: 40,
        closures: Array.from({ length: 40 }, (_, i) => ({ id: i, text: "Closure segment" })),
        warnings: Array.from({ length: 40 }, (_, i) => ({ id: i, text: "Warning segment" })),
      },
      maxResponseChars: 1200,
    });
    const multiPayload = parseTextPayload(multiResult) as {
      truncated: boolean;
      data: { count: number };
    };
    expect(multiPayload.truncated).toBe(true);
    expect(multiPayload.data.count).toBe(40);
  });

  it("truncates large 2D time-series arrays (SMARD-style) cleanly while keeping intact [timestamp, value] tuples", () => {
    const series = Array.from({ length: 2000 }, (_, i) => [1700000000000 + i * 900000, 42.5 + i]);
    const maxChars = 1200;
    const result = formatToolResult({
      source: "smard.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: { region: "DE", series },
      maxResponseChars: maxChars,
    });

    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(maxChars);
    const payload = JSON.parse(text) as {
      truncated: boolean;
      data: { region: string; series: Array<[number, number]> };
    };
    expect(payload.truncated).toBe(true);
    expect(payload.data.region).toBe("DE");
    expect(payload.data.series.length).toBeGreaterThan(0);
    expect(payload.data.series.length).toBeLessThan(series.length);
    for (const tuple of payload.data.series) {
      expect(tuple).toHaveLength(2);
    }
  });

  it("descends into single-element arrays to trim nested arrays without discarding the parent record", () => {
    const maxChars = 900;
    const result = formatToolResult({
      source: "warnung.bund.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: {
        warnings: [
          {
            id: "nina-1",
            headline: "Storm warning",
            areas: Array.from({ length: 200 }, (_, i) => `District ${i + 1}`),
          },
        ],
      },
      maxResponseChars: maxChars,
    });

    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(maxChars);
    const payload = JSON.parse(text) as {
      truncated: boolean;
      data: { warnings: Array<{ id: string; headline: string; areas: string[] }> };
    };
    expect(payload.truncated).toBe(true);
    expect(payload.data.warnings).toHaveLength(1);
    expect(payload.data.warnings[0]?.id).toBe("nina-1");
    expect(payload.data.warnings[0]?.areas.length).toBeGreaterThan(0);
    expect(payload.data.warnings[0]?.areas.length).toBeLessThan(200);
  });

  it("handles sibling arrays and preserves data via compact JSON before falling back to null data", () => {
    const siblingResult = formatToolResult({
      source: "verkehr.autobahn.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: {
        closures: Array.from({ length: 40 }, (_, i) => ({ id: i, text: "Closure segment" })),
        warnings: Array.from({ length: 40 }, (_, i) => ({ id: i, text: "Warning segment" })),
      },
      maxResponseChars: 1200,
    });
    const siblingText =
      siblingResult.content[0]?.type === "text" ? siblingResult.content[0].text : "";
    expect(siblingText.length).toBeLessThanOrEqual(1200);
    expect((JSON.parse(siblingText) as { truncated: boolean }).truncated).toBe(true);

    const smallMap: Record<string, number> = {};
    for (let i = 0; i < 40; i += 1) {
      smallMap[`metric_${i}`] = i * 10;
    }
    const initialPrettySize = JSON.stringify(
      {
        source: "smard.de",
        retrievedAt: "2026-12-12T10:00:00.000Z",
        cached: false,
        data: smallMap,
      },
      null,
      2,
    ).length;
    const compactTruncatedSize = JSON.stringify({
      source: "smard.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      cached: false,
      truncated: true,
      hint: "Response truncated to fit maxResponseChars. Narrow your query filters or pass a smaller limit.",
      data: smallMap,
    }).length;
    expect(compactTruncatedSize).toBeLessThan(initialPrettySize);
    const budgetBetweenCompactAndPretty = Math.floor(
      (compactTruncatedSize + initialPrettySize) / 2,
    );

    const compactResult = formatToolResult({
      source: "smard.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      data: smallMap,
      maxResponseChars: budgetBetweenCompactAndPretty,
    });

    const compactText =
      compactResult.content[0]?.type === "text" ? compactResult.content[0].text : "";
    expect(compactText.length).toBeLessThanOrEqual(budgetBetweenCompactAndPretty);
    const compactPayload = JSON.parse(compactText) as {
      truncated: boolean;
      data: Record<string, number>;
    };
    expect(compactPayload.truncated).toBe(true);
    expect(compactPayload.data).toEqual(smallMap);
  });

  it("handles oversized non-array strings and ultra-tight budgets while keeping valid JSON", () => {
    for (const maxChars of [350, 220, 120, 60, 25]) {
      const result = formatToolResult({
        source: "auswaertiges-amt.de",
        retrievedAt: "2026-12-12T10:00:00.000Z",
        data: {
          country: "DE",
          advisoryText: "A".repeat(5000),
        },
        maxResponseChars: maxChars,
      });

      const text = result.content[0]?.type === "text" ? result.content[0].text : "";
      expect(text.length).toBeLessThanOrEqual(maxChars);
      const payload = JSON.parse(text) as Record<string, unknown>;
      expect(payload["truncated"]).toBe(true);
    }
  });

  it("syncs returnedCount and invokes onTruncate when trimming the primary array alongside sibling arrays", () => {
    const result = formatToolResult({
      source: "verkehr.autobahn.de",
      retrievedAt: "2026-12-12T10:00:00.000Z",
      maxResponseChars: 1100,
      onTruncate(data) {
        const record = data as { items: unknown[]; reconciled?: number };
        record.reconciled = record.items.length;
      },
      data: {
        services: ["closure", "warning"],
        returnedCount: 40,
        reconciled: 40,
        items: Array.from({ length: 40 }, (_, i) => ({
          id: `item-${i + 1}`,
          title: `Motorway disruption message ${i + 1}`,
        })),
      },
    });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(1100);
    const payload = JSON.parse(text) as {
      truncated: boolean;
      data: { returnedCount: number; reconciled: number; items: unknown[] };
    };
    expect(payload.truncated).toBe(true);
    expect(payload.data.returnedCount).toBe(payload.data.items.length);
    expect(payload.data.reconciled).toBe(payload.data.items.length);
    expect(payload.data.items.length).toBeGreaterThan(0);
    expect(payload.data.items.length).toBeLessThan(40);
  });
});

describe("formatToolError", () => {
  it("formats timeouts, AbortError, HTTP 4xx/5xx, RateLimitError, and ZodError as isError: true with hints and secret redaction", () => {
    const timeoutErr = new DOMException(
      "Request timed out for ?apikey=leak-timeout",
      "TimeoutError",
    );
    const timeoutResult = formatToolError(timeoutErr, {
      source: "brightsky.dev",
      secrets: ["leak-timeout"],
    });
    expect(timeoutResult.isError).toBe(true);
    const timeoutPayload = parseTextPayload(timeoutResult) as {
      error: { code: string; message: string; hint: string };
    };
    expect(timeoutPayload.error.code).toBe("UPSTREAM_TIMEOUT");
    expect(timeoutPayload.error.message).not.toContain("leak-timeout");

    const abortResult = formatToolError(new DOMException("Aborted", "AbortError"));
    expect((parseTextPayload(abortResult) as { error: { code: string } }).error.code).toBe(
      "UPSTREAM_TIMEOUT",
    );

    const authResult = formatToolError(
      new UpstreamHttpError(
        401,
        "Unauthorized calling https://search.dip.bundestag.de/api/v1/vorgang with Authorization: ApiKey super-secret-dip",
      ),
      { source: "dip.bundestag.de" },
    );
    expect(authResult.isError).toBe(true);
    const authPayload = parseTextPayload(authResult) as {
      error: { code: string; status: number; message: string; hint: string };
    };
    expect(authPayload.error.code).toBe("UPSTREAM_AUTH_ERROR");
    expect(authPayload.error.status).toBe(401);
    expect(authPayload.error.message).not.toContain("super-secret-dip");

    const serverResult = formatToolError(new UpstreamHttpError(503, "Service Unavailable"), {
      source: "smard.de",
    });
    expect(serverResult.isError).toBe(true);
    expect((parseTextPayload(serverResult) as { error: { code: string } }).error.code).toBe(
      "UPSTREAM_SERVER_ERROR",
    );

    const rateLimitResult = formatToolError(
      new RateLimitError("www.tagesschau.de?apikey=host-secret", 42),
      { source: "tagesschau.de", secrets: ["host-secret"] },
    );
    expect(rateLimitResult.isError).toBe(true);
    const rlPayload = parseTextPayload(rateLimitResult) as {
      error: { code: string; retryAfterSeconds: number; host: string; hint: string };
    };
    expect(rlPayload.error.code).toBe("RATE_LIMITED");
    expect(rlPayload.error.retryAfterSeconds).toBe(42);
    expect(rlPayload.error.host).not.toContain("host-secret");
    expect(rlPayload.error.hint).not.toContain("host-secret");
    expect(rlPayload.error.hint).toContain("42");

    const parsed = z
      .object({ postalCode: z.string().regex(/^\d{5}$/) })
      .safeParse({ postalCode: "abc" });
    expect(parsed.success).toBe(false);
    if (parsed.success) {
      throw new Error("Expected Zod failure");
    }
    const zodResult = formatToolError(parsed.error, {
      source: "openplzapi.org",
      context: "upstream",
    });
    expect(zodResult.isError).toBe(true);
    const zodPayload = parseTextPayload(zodResult) as {
      error: { code: string; issues: Array<{ path: string; message: string }> };
    };
    expect(zodPayload.error.code).toBe("UPSTREAM_SCHEMA_ERROR");
    expect(zodPayload.error.issues[0]?.path).toBe("postalCode");
  });

  it("handles HTTP 404/429, input ZodError, nested Error.cause secret redaction, non-Error throws, and maxResponseChars bounding", () => {
    const notFound = formatToolError(new UpstreamHttpError(404, "Not found"));
    expect((parseTextPayload(notFound) as { error: { code: string } }).error.code).toBe(
      "UPSTREAM_CLIENT_ERROR",
    );

    const throttled = formatToolError(
      new UpstreamHttpError(429, "Too Many Requests", { retryAfterSeconds: 30 }),
    );
    const throttledPayload = parseTextPayload(throttled) as {
      error: { code: string; retryAfterSeconds: number; hint: string };
    };
    expect(throttledPayload.error.code).toBe("UPSTREAM_RATE_LIMITED");
    expect(throttledPayload.error.retryAfterSeconds).toBe(30);
    expect(throttledPayload.error.hint).toContain("30");

    const nested = new Error("Outer fetch failure", {
      cause: new Error("Failed GET https://api.test/v1?api_key=nested-secret-777"),
    });
    const nestedResult = formatToolError(nested);
    const nestedText = nestedResult.content[0]?.type === "text" ? nestedResult.content[0].text : "";
    expect(nestedText).not.toContain("nested-secret-777");
    expect(nestedText).toContain("[REDACTED]");

    const inputParsed = z.object({ limit: z.number().min(1) }).safeParse({ limit: 0 });
    expect(inputParsed.success).toBe(false);
    if (!inputParsed.success) {
      const inputErr = formatToolError(inputParsed.error, { context: "input" });
      expect((parseTextPayload(inputErr) as { error: { code: string } }).error.code).toBe(
        "INVALID_INPUT",
      );
    }

    const helperInputErr = formatToolError(
      new ToolInputError("city must be at least 2 characters (leak=city-secret)", [
        { path: "city", message: "city must be at least 2 characters" },
      ]),
      { secrets: ["city-secret"] },
    );
    expect(helperInputErr.isError).toBe(true);
    const helperInputPayload = parseTextPayload(helperInputErr) as {
      error: { code: string; message: string; issues: Array<{ path: string; message: string }> };
    };
    expect(helperInputPayload.error.code).toBe("INVALID_INPUT");
    expect(helperInputPayload.error.message).not.toContain("city-secret");
    expect(helperInputPayload.error.issues).toEqual([
      { path: "city", message: "city must be at least 2 characters" },
    ]);

    const stringErr = formatToolError("raw throw with key=raw-throw-secret");
    const stringText = stringErr.content[0]?.type === "text" ? stringErr.content[0].text : "";
    expect(stringText).not.toContain("raw-throw-secret");
    expect(JSON.parse(stringText).error.code).toBe("TOOL_EXECUTION_ERROR");

    const hugeErr = formatToolError(
      new UpstreamHttpError(502, `<html>${"X".repeat(50_000)}</html>`),
      { source: "smard.de", maxResponseChars: 450 },
    );
    const hugeText = hugeErr.content[0]?.type === "text" ? hugeErr.content[0].text : "";
    expect(hugeText.length).toBeLessThanOrEqual(450);
    const hugePayload = JSON.parse(hugeText) as { error: { code: string; message: string } };
    expect(hugePayload.error.code).toBe("UPSTREAM_SERVER_ERROR");
  });

  it("exposes classifyToolError directly with secret redaction for structured partial-failure reporting", () => {
    const classified = classifyToolError(
      new UpstreamHttpError(503, "Downstream error for ?apikey=direct-secret"),
      { secrets: ["direct-secret"] },
    );
    expect(classified.code).toBe("UPSTREAM_SERVER_ERROR");
    expect(classified.status).toBe(503);
    expect(classified.message).not.toContain("direct-secret");
    expect(classified.message).toContain("[REDACTED]");
  });

  it("supports custom hint overrides with secret redaction and maxResponseChars clamping", () => {
    const result = formatToolError(new UpstreamHttpError(404, "Not Found"), {
      source: "verkehr.autobahn.de",
      secrets: ["hint-secret-value"],
      hint: "Unknown roadId; omit roadId to list valid IDs (hint-secret-value).",
      maxResponseChars: 400,
    });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(400);
    expect(text).not.toContain("hint-secret-value");
    const payload = JSON.parse(text) as { error: { code: string; hint: string } };
    expect(payload.error.code).toBe("UPSTREAM_CLIENT_ERROR");
    expect(payload.error.hint).toContain("omit roadId");
    expect(payload.error.hint).toContain("[REDACTED]");
  });
});
