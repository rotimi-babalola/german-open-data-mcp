import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError, z } from "zod";
import { UpstreamHttpError } from "../../../src/core/errors.js";
import { createHttpClient } from "../../../src/core/http.js";
import { createMockEdgeCache } from "../../helpers/mcp-tool-harness.js";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("createHttpClient (transport, timeouts, errors, and secret redaction)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches and validates GET JSON with polite User-Agent and Accept headers without mutating caller headers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ postalCode: "10115", city: "Berlin" }));
    vi.stubGlobal("fetch", fetchMock);

    const callerHeaders = { "X-Custom-Header": "demo" };
    const client = createHttpClient({ version: "0.1.0" });
    const result = await client.fetchJson("https://openplzapi.org/de/Localities?postalCode=10115", {
      schema: z.object({ postalCode: z.string(), city: z.string() }),
      headers: callerHeaders,
    });

    expect(result).toEqual({
      data: { postalCode: "10115", city: "Berlin" },
      cached: false,
      retrievedAt: "2026-12-12T12:00:00.000Z",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe("https://openplzapi.org/de/Localities?postalCode=10115");
    expect(calledInit?.method).toBe("GET");
    expect(calledInit?.signal).toBeInstanceOf(AbortSignal);

    const sentHeaders = new Headers(calledInit?.headers);
    expect(sentHeaders.get("user-agent")).toBe(
      "german-open-data-mcp/0.1.0 (+https://github.com/rotimi-babalola/german-open-data-mcp)",
    );
    expect(sentHeaders.get("accept")).toBe("application/json");
    expect(sentHeaders.get("x-custom-header")).toBe("demo");
    expect(callerHeaders).toEqual({ "X-Custom-Header": "demo" });
  });

  it("serializes JSON POST bodies with Content-Type while preserving explicit string bodies", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ valid: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createHttpClient();
    const first = await client.fetchJson(
      "https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number",
      {
        method: "POST",
        body: { countryCode: "DE", vatNumber: "123456789" },
        schema: z.object({ valid: z.boolean() }),
      },
    );
    expect(first.data).toEqual({ valid: true });

    const [, firstInit] = fetchMock.mock.calls[0]!;
    expect(firstInit?.method).toBe("POST");
    expect(firstInit?.body).toBe(JSON.stringify({ countryCode: "DE", vatNumber: "123456789" }));
    expect(new Headers(firstInit?.headers).get("content-type")).toBe("application/json");

    await client.fetchJson("https://example.org/raw", {
      method: "POST",
      body: '{"already":"serialized"}',
      headers: { "Content-Type": "application/merge-patch+json" },
      schema: z.object({ ok: z.boolean() }),
    });
    const [, secondInit] = fetchMock.mock.calls[1]!;
    expect(secondInit?.body).toBe('{"already":"serialized"}');
    expect(new Headers(secondInit?.headers).get("content-type")).toBe(
      "application/merge-patch+json",
    );
  });

  it("aborts stalled requests with AbortSignal.timeout using per-call timeoutMs override and redacts secrets", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => {
          reject(signal.reason ?? new DOMException("The operation timed out.", "TimeoutError"));
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const client = createHttpClient({ requestTimeoutMs: 50 });
    await expect(
      client.fetchJson("https://api.brightsky.dev/weather?apikey=secret-timeout-123", {
        schema: z.object({}),
        timeoutMs: 25,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError") &&
        !error.message.includes("secret-timeout-123")
      );
    });

    expect(timeoutSpy).toHaveBeenCalledWith(25);
    expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain("secret-timeout-123");
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it("preserves TimeoutError when response body reads time out and redacts secrets", async () => {
    const secret = "body-timeout-secret-777";
    const slowBodyResponse = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
      text: vi
        .fn()
        .mockRejectedValue(new DOMException(`Body timed out for ${secret}`, "TimeoutError")),
    } as unknown as Response;

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(slowBodyResponse)
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = createHttpClient({ secrets: [secret] });

    await expect(
      client.fetchJson("https://example.org/body-timeout", {
        schema: z.object({ ok: z.boolean() }),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof Error && error.name === "TimeoutError" && !error.message.includes(secret)
      );
    });

    const recovered = await client.fetchJson("https://example.org/body-timeout", {
      schema: z.object({ ok: z.boolean() }),
    });
    expect(recovered.cached).toBe(false);
    expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
  });

  it("uses 8000ms default timeout and redacts secrets from network errors", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const secret = "lobby-secret-444";
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(
      new TypeError("fetch failed", {
        cause: new Error(`ECONNRESET for key=${secret}`),
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = createHttpClient();

    await expect(
      client.fetchJson(
        `https://www.lobbyregister.bundestag.de/api/v2/register-entries?key=${secret}`,
        {
          headers: { "X-Lobbyregister-Api-Key": secret },
          schema: z.object({}),
        },
      ),
    ).rejects.toSatisfy((error: unknown) => {
      return error instanceof Error && !error.message.includes(secret);
    });

    expect(timeoutSpy).toHaveBeenCalledWith(8000);
    expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
  });

  it("cancels response.body on non-2xx responses and parses positive integer and HTTP-date Retry-After headers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const secret = "tk-secret-98765";
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const errorWithBody = {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: new Headers({ "Retry-After": "42" }),
      body: { cancel: cancelSpy },
    } as unknown as Response;

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(errorWithBody)
      .mockResolvedValueOnce(
        new Response("Service Unavailable", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Retry-After": "Sat, 12 Dec 2026 12:01:30 GMT" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const client = createHttpClient({ secrets: [secret] });

    await expect(
      client.fetchJson(`https://creativecommons.tankerkoenig.de/json/list.php?apikey=${secret}`, {
        schema: z.object({}),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof UpstreamHttpError &&
        error.status === 429 &&
        error.retryAfterSeconds === 42 &&
        !error.message.includes(secret) &&
        !(error.url ?? "").includes(secret)
      );
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    await expect(
      client.fetchJson("https://search.dip.bundestag.de/api/v1/vorgang", {
        headers: { Authorization: `ApiKey ${secret}` },
        schema: z.object({}),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof UpstreamHttpError &&
        error.status === 503 &&
        error.retryAfterSeconds === 90 &&
        !error.message.includes(secret)
      );
    });

    expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it("ignores past, zero, negative integer, and malformed Retry-After headers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));

    const invalidHeaders = ["Sat, 12 Dec 2026 11:59:00 GMT", "0", "-2030", "not-a-valid-date"];
    const fetchMock = vi.fn<typeof fetch>();
    for (const header of invalidHeaders) {
      fetchMock.mockResolvedValueOnce(
        new Response("Retry test", { status: 503, headers: { "Retry-After": header } }),
      );
    }
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const client = createHttpClient();
    for (let i = 0; i < invalidHeaders.length; i += 1) {
      await expect(
        client.fetchJson(`https://example.org/retry-invalid/${i}`, { schema: z.object({}) }),
      ).rejects.toSatisfy((error: unknown) => {
        return error instanceof UpstreamHttpError && error.retryAfterSeconds === undefined;
      });
    }
  });

  it("throws sanitized 502 UpstreamHttpError on malformed JSON and never caches it", async () => {
    const secret = "dip-key-xyz";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("<html>not json</html>", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ count: 3 }));
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = createHttpClient({ secrets: [secret] });
    const url = `https://dip.bundestag.de/api/v1/vorgang?api_key=${secret}`;
    const schema = z.object({ count: z.number() });

    await expect(client.fetchJson(url, { schema })).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof UpstreamHttpError &&
        error.status === 502 &&
        !error.message.includes(secret) &&
        !(error.url ?? "").includes(secret)
      );
    });

    const recovered = await client.fetchJson(url, { schema });
    expect(recovered.cached).toBe(false);
    expect(recovered.data).toEqual({ count: 3 });
    expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
  });

  it("recursively scrubs secrets from thrown ZodError messages, received values, paths, and unionErrors", async () => {
    const secret = "zod-echo-secret-777";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ status: secret }))
      .mockResolvedValueOnce(jsonResponse({ [secret]: "bad" }))
      .mockResolvedValueOnce(jsonResponse({ status: "good" }));
    vi.stubGlobal("fetch", fetchMock);

    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = createHttpClient({ secrets: [secret] });

    const unionSchema = z.object({
      status: z.union([
        z.literal("good"),
        z.string().refine((val) => val === "ok", {
          message: `Expected ok for key=${secret}`,
        }),
      ]),
    });

    await expect(
      client.fetchJson("https://example.org/zod-union", { schema: unionSchema }),
    ).rejects.toSatisfy((error: unknown) => {
      return error instanceof z.ZodError && !JSON.stringify(error.issues).includes(secret);
    });

    const recordSchema = z.record(z.number());
    await expect(
      client.fetchJson("https://example.org/zod-path", { schema: recordSchema }),
    ).rejects.toSatisfy((error: unknown) => {
      return error instanceof z.ZodError && !JSON.stringify(error.issues).includes(secret);
    });

    const recovered = await client.fetchJson("https://example.org/zod-union", {
      schema: unionSchema,
    });
    expect(recovered.cached).toBe(false);
    expect(recovered.data).toEqual({ status: "good" });
    expect(stderrSpy.mock.calls.flat().join(" ")).not.toContain(secret);
  });

  it("fetches and caches raw XML/text responses via fetchText with polite headers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T08:00:00.000Z"));

    const xmlPayload = '<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(xmlPayload, {
          status: 200,
          headers: { "content-type": "text/xml;charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = createHttpClient({ version: "0.1.0" });
    const url = "https://www.lebensmittelwarnung.de/feed.xml";
    const first = await client.fetchText(url, {
      ttlSeconds: 900,
      headers: { Accept: "application/rss+xml, text/xml" },
    });
    expect(first).toEqual({
      data: xmlPayload,
      cached: false,
      retrievedAt: "2026-12-20T08:00:00.000Z",
    });

    const sentHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(sentHeaders.get("accept")).toBe("application/rss+xml, text/xml");
    expect(sentHeaders.get("user-agent")).toContain("german-open-data-mcp/0.1.0");

    vi.advanceTimersByTime(60_000);
    const second = await client.fetchText(url, { ttlSeconds: 900 });
    expect(second).toEqual({
      data: xmlPayload,
      cached: true,
      retrievedAt: "2026-12-20T08:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(client.fetchText("https://www.lebensmittelwarnung.de/other.xml")).rejects.toThrow(
      UpstreamHttpError,
    );
  });

  it("validates fetchText schema before caching so invalid 200 OK payloads never poison memory or edge cache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T08:00:00.000Z"));
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const validXml = "<rss><channel><title>OK</title></channel></rss>";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("<html><body>Maintenance</body></html>", { status: 200 }))
      .mockResolvedValueOnce(new Response(validXml, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const edge = createMockEdgeCache();
    const rssTitleSchema = z.string().transform((xml, ctx) => {
      const match = /<rss>[\s\S]*?<title>([^<]+)<\/title>/.exec(xml);
      if (!match?.[1]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Expected RSS feed" });
        return z.NEVER;
      }
      return match[1];
    });

    const client = createHttpClient({ edgeCache: edge.cache });
    const url = "https://www.lebensmittelwarnung.de/validated.xml";

    await expect(
      client.fetchText(url, { schema: rssTitleSchema, ttlSeconds: 900 }),
    ).rejects.toThrow(ZodError);
    expect(edge.put).not.toHaveBeenCalled();
    expect(stderrSpy.mock.calls.flat().join(" ")).toContain("Expected RSS feed");

    const recovered = await client.fetchText(url, { schema: rssTitleSchema, ttlSeconds: 900 });
    expect(recovered).toEqual({
      data: "OK",
      cached: false,
      retrievedAt: "2026-12-20T08:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(edge.put).toHaveBeenCalledTimes(1);

    // Cold isolate hydrates transformed result from shared Edge Cache without refetching
    const coldClient = createHttpClient({ edgeCache: edge.cache });
    const fromEdge = await coldClient.fetchText(url, { schema: rssTitleSchema, ttlSeconds: 900 });
    expect(fromEdge).toEqual({
      data: "OK",
      cached: true,
      retrievedAt: "2026-12-20T08:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
