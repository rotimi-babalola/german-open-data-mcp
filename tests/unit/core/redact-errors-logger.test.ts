import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  RateLimitError,
  UpstreamHttpError,
  collectErrorMessages,
  getTimeoutErrorName,
  isTimeoutError,
} from "../../../src/core/errors.js";
import { createRedactingLogger, createStderrLogger } from "../../../src/core/logger.js";
import {
  isSensitiveHeader,
  redactHeaders,
  redactRecord,
  redactSecrets,
  scrubZodError,
  serializeRedactedJson,
} from "../../../src/core/redact.js";

describe("redactSecrets", () => {
  it("redacts apikey, api_key, and key query parameters case-insensitively and when URL-encoded", () => {
    const raw =
      "GET https://creativecommons.tankerkoenig.de/json/list.php?lat=52.5&apikey=tk-123&API_KEY=secret2&Key=secret3&rad=5 " +
      "encoded=https%3A%2F%2Fapi.test%2Flist%3Fapikey%3Denc-secret-1%26api%5Fkey%3Denc-secret-2%26key%3Denc-secret-3%26ok%3D1";
    const cleaned = redactSecrets(raw);

    for (const secret of [
      "tk-123",
      "secret2",
      "secret3",
      "enc-secret-1",
      "enc-secret-2",
      "enc-secret-3",
    ]) {
      expect(cleaned).not.toContain(secret);
    }
    expect(cleaned).toContain("lat=52.5");
    expect(cleaned).toContain("rad=5");
    expect(cleaned).toContain("apikey=[REDACTED]");
    expect(cleaned).toContain("API_KEY=[REDACTED]");
    expect(cleaned).toContain("Key=[REDACTED]");
  });

  it("redacts Authorization (including multi-clause values), X-*-Api-Key headers, escaped JSON header quotes, and raw/URL-encoded extraSecrets", () => {
    const jsonWithEscapedQuotes = JSON.stringify({
      Authorization: 'Digest realm="api", response="digest-json-secret-999"',
      ok: true,
    });
    const base64Key = "abc+def/123=";
    const raw = [
      "Authorization: ApiKey dip-super-secret",
      "authorization: Bearer bearer-tok-999",
      'Authorization: Digest realm="api", response="digest-secret-888"',
      "X-Tankerkoenig-Api-Key: tk-header-secret",
      "x-bundestag-dip-api-key: dip-header-secret",
      "X-Lobbyregister-Api-Key: lobby-header-secret",
      jsonWithEscapedQuotes,
      `Echo raw=${base64Key} encoded=${encodeURIComponent(base64Key)}`,
    ].join("\n");

    const cleaned = redactSecrets(raw, [base64Key]);

    for (const secret of [
      "dip-super-secret",
      "bearer-tok-999",
      "digest-secret-888",
      "digest-json-secret-999",
      "tk-header-secret",
      "dip-header-secret",
      "lobby-header-secret",
      base64Key,
      encodeURIComponent(base64Key),
    ]) {
      expect(cleaned).not.toContain(secret);
    }

    const parsedJsonLine = JSON.parse(redactSecrets(jsonWithEscapedQuotes)) as {
      Authorization: string;
      ok: boolean;
    };
    expect(parsedJsonLine).toEqual({ Authorization: "[REDACTED]", ok: true });
  });

  it("scrubs x-api-key case-insensitively in error strings, header maps, JSON serialization, and Zod error scrubbing", () => {
    expect(isSensitiveHeader("x-api-key")).toBe(true);
    expect(isSensitiveHeader("X-API-KEY")).toBe(true);
    expect(isSensitiveHeader("X-Api-Key")).toBe(true);

    const errorText = [
      "x-api-key: generic-lower-secret",
      "X-API-KEY: generic-upper-secret",
      "X-Api-Key=generic-eq-secret",
      JSON.stringify({ "X-Api-Key": "generic-json-secret", ok: true }),
    ].join("\n");
    const cleanedErrorText = redactSecrets(errorText);
    for (const secret of [
      "generic-lower-secret",
      "generic-upper-secret",
      "generic-eq-secret",
      "generic-json-secret",
    ]) {
      expect(cleanedErrorText).not.toContain(secret);
    }

    expect(
      redactHeaders({
        "x-api-key": "hdr-lower-secret",
        "X-API-KEY": "hdr-upper-secret",
        "X-Api-Key": "hdr-mixed-secret",
        Accept: "application/json",
      }),
    ).toEqual({
      "x-api-key": "[REDACTED]",
      "X-API-KEY": "[REDACTED]",
      "X-Api-Key": "[REDACTED]",
      Accept: "application/json",
    });

    const serialized = serializeRedactedJson({
      headers: { "X-Api-Key": "json-hdr-secret", "x-api-key": "json-lower-secret" },
      detail: "Rejected X-API-KEY: inline-json-secret",
    });
    for (const secret of ["json-hdr-secret", "json-lower-secret", "inline-json-secret"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(JSON.parse(serialized)).toEqual({
      headers: { "X-Api-Key": "[REDACTED]", "x-api-key": "[REDACTED]" },
      detail: "Rejected X-API-KEY: [REDACTED]",
    });

    const zodSchema = z.string().refine((value) => value === "ok", {
      message: "Rejected X-Api-Key: zod-msg-secret",
    });
    const parsed = zodSchema.safeParse("bad");
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const errorWithHeaderIssue = new z.ZodError([
        ...parsed.error.issues,
        {
          code: z.ZodIssueCode.custom,
          path: ["headers"],
          message: "Unexpected header",
          params: { "X-API-KEY": "zod-param-secret" },
        },
      ]);
      const scrubbed = scrubZodError(errorWithHeaderIssue);
      const serializedIssues = JSON.stringify(scrubbed.issues);
      expect(serializedIssues).not.toContain("zod-msg-secret");
      expect(serializedIssues).not.toContain("zod-param-secret");
      expect(serializedIssues).toContain("[REDACTED]");
    }
  });
});

describe("redactHeaders and serializeRedactedJson", () => {
  it("redacts sensitive headers and preserves non-sensitive header values", () => {
    expect(
      redactHeaders({
        Authorization: "Bearer abc",
        "X-Lobbyregister-Api-Key": "lobby-999",
        "User-Agent": "german-open-data-mcp/0.1.0",
        "X-Debug-Url": "https://api.test/?apikey=url-secret",
      }),
    ).toEqual({
      Authorization: "[REDACTED]",
      "X-Lobbyregister-Api-Key": "[REDACTED]",
      "User-Agent": "german-open-data-mcp/0.1.0",
      "X-Debug-Url": "https://api.test/?apikey=[REDACTED]",
    });
  });

  it("serializes metadata as valid JSON without dropping sibling keys when values contain header text", () => {
    const serialized = serializeRedactedJson(
      {
        error: "Denied for X-Tankerkoenig-Api-Key: tk-secret-123",
        headers: {
          Authorization: 'Digest realm="api", response="secret-888"',
        },
        tool: "de_fuel_prices",
        status: 401,
      },
      ["tk-secret-123"],
    );

    expect(serialized).not.toContain("tk-secret-123");
    expect(serialized).not.toContain("secret-888");
    const parsed = JSON.parse(serialized) as {
      error: string;
      headers: { Authorization: string };
      tool: string;
      status: number;
    };
    expect(parsed).toEqual({
      error: "Denied for X-Tankerkoenig-Api-Key: [REDACTED]",
      headers: { Authorization: "[REDACTED]" },
      tool: "de_fuel_prices",
      status: 401,
    });
  });

  it("falls back safely when serializing circular objects while preserving sibling keys", () => {
    const circular: Record<string, unknown> = { note: "circular", secret: "apikey=circ-123" };
    circular["self"] = circular;
    const serialized = serializeRedactedJson(circular);
    expect(serialized).not.toContain("circ-123");
    expect(JSON.parse(serialized)).toEqual({
      note: "circular",
      secret: "apikey=[REDACTED]",
      self: "[Circular]",
    });
  });

  it("redacts object keys, Errors, URLs, BigInt, sensitive headers, and circular references in redactRecord and serializeRedactedJson", () => {
    const secret = "Key-ObjectSecret-42";
    const shared = { ok: true };
    const errWithCause = Object.assign(
      new Error(`Boom with ${secret}`, { cause: new Error("https://api.test/?apikey=cause-99") }),
      { [secret]: "prop-val", "X-Tankerkoenig-Api-Key": "hdr-leak" },
    );
    const createdAt = new Date("2026-03-15T10:00:00.000Z");
    const input: Record<string, unknown> = {
      [secret]: `value-${secret}`,
      Authorization: "Bearer auth-secret",
      nested: { [secret]: "nested-val" },
      error: errWithCause,
      endpoint: new URL("https://api.test/v1?apikey=url-secret-1&ok=1"),
      count: 42n,
      createdAt,
      first: shared,
      second: shared,
    };
    input["self"] = input;

    const redacted = redactRecord(input, [secret]);
    expect(redacted["[REDACTED]"]).toBe("value-[REDACTED]");
    expect(redacted[secret]).toBeUndefined();
    expect(redacted["Authorization"]).toBe("[REDACTED]");
    expect(redacted["nested"]).toEqual({ "[REDACTED]": "nested-val" });
    expect(redacted["error"]).toEqual({
      name: "Error",
      message: "Boom with [REDACTED]",
      cause: {
        name: "Error",
        message: "https://api.test/?apikey=[REDACTED]",
      },
      "[REDACTED]": "prop-val",
      "X-Tankerkoenig-Api-Key": "[REDACTED]",
    });
    expect(redacted["endpoint"]).toBe("https://api.test/v1?apikey=[REDACTED]&ok=1");
    expect(redacted["count"]).toBe(42n);
    expect(redacted["createdAt"]).toBe(createdAt);
    expect(redacted["first"]).toEqual({ ok: true });
    expect(redacted["second"]).toEqual({ ok: true });
    expect(redacted["self"]).toBe("[Circular]");

    const serialized = serializeRedactedJson(input, [secret]);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("auth-secret");
    expect(serialized).not.toContain("cause-99");
    expect(serialized).not.toContain("hdr-leak");
    expect(serialized).not.toContain("url-secret-1");
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    expect(parsed["count"]).toBe("42");
    expect(parsed["[REDACTED]"]).toBe("value-[REDACTED]");
    expect(parsed["self"]).toBe("[Circular]");
  });
});

describe("errors", () => {
  it("normalizes non-finite and non-positive retryAfterSeconds in RateLimitError and UpstreamHttpError", () => {
    expect(new RateLimitError("api.test", Number.NaN).retryAfterSeconds).toBe(1);
    expect(new RateLimitError("api.test", Number.POSITIVE_INFINITY).retryAfterSeconds).toBe(1);
    expect(new RateLimitError("api.test", 0).retryAfterSeconds).toBe(1);
    expect(new RateLimitError("api.test", 2.2).retryAfterSeconds).toBe(3);

    const httpErr = new UpstreamHttpError(429, "Too Many Requests", {
      url: "https://api.test/v1?apikey=url-leak",
      retryAfterSeconds: Number.NaN,
    });
    expect(httpErr.url).toBe("https://api.test/v1?apikey=[REDACTED]");
    expect(httpErr.retryAfterSeconds).toBeUndefined();
  });

  it("collects nested error causes without leading whitespace on empty outer messages and guards circular causes", () => {
    const emptyOuter = new Error("", { cause: new Error("ECONNREFUSED") });
    expect(collectErrorMessages(emptyOuter)).toBe("ECONNREFUSED");

    const circular = new Error("Loop");
    (circular as { cause?: unknown }).cause = circular;
    expect(collectErrorMessages(circular)).toContain("Loop");

    expect(collectErrorMessages({ message: "plain object error" })).toBe("plain object error");
  });

  it("classifies TimeoutError and AbortError canonically via getTimeoutErrorName and isTimeoutError", () => {
    const timeoutErr = new DOMException("Timed out", "TimeoutError");
    const abortErr = new DOMException("Aborted", "AbortError");
    const genericErr = new Error("Other");

    expect(getTimeoutErrorName(timeoutErr)).toBe("TimeoutError");
    expect(getTimeoutErrorName(abortErr)).toBe("AbortError");
    expect(getTimeoutErrorName(genericErr)).toBeUndefined();
    expect(getTimeoutErrorName(null)).toBeUndefined();

    expect(isTimeoutError(timeoutErr)).toBe(true);
    expect(isTimeoutError(abortErr)).toBe(true);
    expect(isTimeoutError(genericErr)).toBe(false);
  });

  it("scrubZodError redacts secrets from message, path, received, and nested unionErrors", () => {
    const secret = "zod-deep-secret-999";
    const schema = z.record(
      z.union([
        z.literal("expected"),
        z.string().refine((v) => v === "ok", { message: `Denied for apikey=${secret}` }),
      ]),
    );

    const parsed = schema.safeParse({ [secret]: secret });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const scrubbed = scrubZodError(parsed.error, [secret]);
      expect(JSON.stringify(scrubbed.issues)).not.toContain(secret);
      expect(JSON.stringify(scrubbed.issues)).toContain("[REDACTED]");
    }
  });
});

describe("createStderrLogger", () => {
  it("writes exclusively to stderr via console.error, keeps meta valid JSON, redacts secrets, and never writes to stdout", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      const logger = createStderrLogger({ secrets: ["raw-secret-token"] });
      logger.info("Fetching https://example.test/?apikey=query-secret-1", {
        headers: { Authorization: 'Digest realm="api", response="hdr-secret-2"' },
        error: "Denied for X-Tankerkoenig-Api-Key: inline-hdr-secret",
        note: "Contains raw-secret-token",
        tool: "de_fuel_prices",
      });
      logger.warn("Warn with X-Bundestag-Dip-Api-Key: dip-secret-3");
      logger.error("Error with api_key=err-secret-4");
      logger.debug("Debug trace");

      expect(errorSpy).toHaveBeenCalledTimes(4);
      expect(logSpy).not.toHaveBeenCalled();
      expect(stdoutSpy).not.toHaveBeenCalled();

      const firstLine = String(errorSpy.mock.calls[0]?.[0] ?? "");
      const metaStart = firstLine.indexOf("{");
      expect(metaStart).toBeGreaterThan(-1);
      const parsedMeta = JSON.parse(firstLine.slice(metaStart)) as {
        headers: { Authorization: string };
        error: string;
        note: string;
        tool: string;
      };
      expect(parsedMeta.tool).toBe("de_fuel_prices");
      expect(parsedMeta.headers.Authorization).toBe("[REDACTED]");
      expect(parsedMeta.error).toBe("Denied for X-Tankerkoenig-Api-Key: [REDACTED]");

      const logged = errorSpy.mock.calls.map((args) => args.join(" ")).join("\n");
      for (const secret of [
        "query-secret-1",
        "hdr-secret-2",
        "inline-hdr-secret",
        "raw-secret-token",
        "dip-secret-3",
        "err-secret-4",
      ]) {
        expect(logged).not.toContain(secret);
      }
      expect(logged).toContain("[REDACTED]");
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });
});

describe("createRedactingLogger", () => {
  it("always redacts sensitive patterns on custom loggers even when secrets is empty or omitted", () => {
    const base = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const wrapped = createRedactingLogger(base, []);

    wrapped.info("GET https://api.test/v1?apikey=pattern-query-1", {
      Authorization: "Bearer pattern-bearer-2",
      detail: "X-Tankerkoenig-Api-Key: pattern-header-3",
      count: 7n,
    });
    wrapped.warn("No meta warning with api_key=pattern-warn-4");

    expect(base.info).toHaveBeenCalledWith("GET https://api.test/v1?apikey=[REDACTED]", {
      Authorization: "[REDACTED]",
      detail: "X-Tankerkoenig-Api-Key: [REDACTED]",
      count: 7n,
    });
    expect(base.warn).toHaveBeenCalledWith("No meta warning with api_key=[REDACTED]");
  });

  it("redacts explicit secrets from messages, object keys, Errors, and circular meta across all log levels", () => {
    const secret = "CustomLoggerSecret-99";
    const base = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const wrapped = createRedactingLogger(base, [secret]);
    const circular: Record<string, unknown> = {
      [secret]: `hit-${secret}`,
      err: new Error(`Failed for ${secret}`),
    };
    circular["self"] = circular;

    wrapped.debug(`debug ${secret}`);
    wrapped.error(`error ${secret}`, circular);

    expect(base.debug).toHaveBeenCalledWith("debug [REDACTED]");
    expect(base.error).toHaveBeenCalledWith("error [REDACTED]", {
      "[REDACTED]": "hit-[REDACTED]",
      err: {
        name: "Error",
        message: "Failed for [REDACTED]",
      },
      self: "[Circular]",
    });
  });
});
