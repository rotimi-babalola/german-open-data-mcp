import { describe, expect, it } from "vitest";
import {
  ALL_PACK_NAMES,
  ConfigValidationError,
  collectHeaderSecrets,
  parseCliConfig,
  parsePacksList,
  resolveRequestConfig,
} from "../../../src/core/config.js";

describe("resolveRequestConfig", () => {
  it("returns default HTTP ServerConfig with all six packs enabled and no keys", () => {
    const config = resolveRequestConfig();

    expect(config.transport).toBe("http");
    expect(config.port).toBe(3333);
    expect(config.host).toBe("127.0.0.1");
    expect(config.requestTimeoutMs).toBe(8000);
    expect(config.maxResponseChars).toBe(16000);
    expect([...config.enabledPacks]).toEqual([...ALL_PACK_NAMES]);
    expect(config.keys).toEqual({});
  });

  it("extracts case-insensitive X-*-Api-Key headers, trims values, and ignores blanks", () => {
    const headers = new Headers({
      "x-tankerkoenig-api-key": "  tk-secret-123  ",
      "X-BUNDESTAG-DIP-API-KEY": "dip-secret-456",
      "X-Lobbyregister-Api-Key": "   ",
    });

    const config = resolveRequestConfig({
      baseEnv: {
        TANKERKOENIG_API_KEY: "env-tk-fallback",
        LOBBYREGISTER_API_KEY: "env-lobby-key",
      },
      headers,
    });

    expect(config.keys).toEqual({
      tankerkoenig: "tk-secret-123",
      bundestagDip: "dip-secret-456",
      lobbyregister: "env-lobby-key",
    });
  });

  it("resolves enabledPacks with precedence: ?packs= > X-Mcp-Packs > DE_MCP_PACKS > all", () => {
    const fromQuery = resolveRequestConfig({
      baseEnv: { DE_MCP_PACKS: "civic" },
      headers: { "X-Mcp-Packs": "mobility,business" },
      url: "https://example.workers.dev/mcp?packs=geo,weather",
    });
    expect([...fromQuery.enabledPacks]).toEqual(["geo", "weather"]);

    const fromHeader = resolveRequestConfig({
      baseEnv: { DE_MCP_PACKS: "civic" },
      headers: { "x-mcp-packs": "mobility, business, mobility" },
      url: new URL("https://example.workers.dev/mcp"),
    });
    expect([...fromHeader.enabledPacks]).toEqual(["mobility", "business"]);

    const fromEnv = resolveRequestConfig({
      baseEnv: { DE_MCP_PACKS: "civic,keyed" },
    });
    expect([...fromEnv.enabledPacks]).toEqual(["civic", "keyed"]);

    const fromAllKeyword = resolveRequestConfig({
      url: "https://example.workers.dev/mcp?packs=ALL",
    });
    expect([...fromAllKeyword.enabledPacks]).toEqual([...ALL_PACK_NAMES]);
  });

  it("throws ConfigValidationError on unknown or empty pack names", () => {
    expect(() =>
      resolveRequestConfig({ url: "https://example.workers.dev/mcp?packs=geo,unknown" }),
    ).toThrow(ConfigValidationError);

    expect(() => resolveRequestConfig({ url: "https://example.workers.dev/mcp?packs=" })).toThrow(
      ConfigValidationError,
    );

    expect(() => resolveRequestConfig({ headers: { "X-Mcp-Packs": "   ,  " } })).toThrow(
      ConfigValidationError,
    );

    expect(() => resolveRequestConfig({ headers: { "X-Mcp-Packs": "" } })).toThrow(
      ConfigValidationError,
    );

    expect(() => resolveRequestConfig({ headers: new Headers({ "X-Mcp-Packs": "   " }) })).toThrow(
      ConfigValidationError,
    );

    expect(() => resolveRequestConfig({ url: "http://[invalid" })).toThrow(ConfigValidationError);
  });

  it("preserves original casing of unknown pack names in ConfigValidationError while matching valid packs case-insensitively", () => {
    expect([...parsePacksList("GEO, Mobility")]).toEqual(["geo", "mobility"]);
    expect(() => parsePacksList("geo, MixedCaseUnknown")).toThrow(
      'Unknown pack "MixedCaseUnknown".',
    );
  });

  it("collects raw and trimmed API key header values from Headers and plain records while ignoring blanks", () => {
    expect(collectHeaderSecrets(undefined)).toEqual([]);

    const webHeaders = new Headers({
      "x-tankerkoenig-api-key": "  tk-web-secret  ",
      "X-BUNDESTAG-DIP-API-KEY": "dip-web-secret",
      "X-Lobbyregister-Api-Key": "   ",
      "X-Unrelated-Header": "not-a-secret",
    });
    expect(collectHeaderSecrets(webHeaders)).toEqual(
      expect.arrayContaining(["tk-web-secret", "dip-web-secret"]),
    );
    expect(collectHeaderSecrets(webHeaders)).not.toContain("not-a-secret");

    const recordSecrets = collectHeaderSecrets({
      "x-tankerkoenig-api-key": "  tk-rec-1  ",
      "X-Bundestag-Dip-Api-Key": ["dip-arr-1", "  dip-arr-2  "],
      "X-Lobbyregister-Api-Key": "   ",
      "X-Other": "ignored",
    });
    expect(recordSecrets).toEqual(
      expect.arrayContaining([
        "  tk-rec-1  ",
        "tk-rec-1",
        "dip-arr-1",
        "  dip-arr-2  ",
        "dip-arr-2",
        "dip-arr-1,  dip-arr-2  ",
      ]),
    );
    expect(recordSecrets).not.toContain("ignored");
  });

  it("supports repeated ?packs= query params, relative URLs, string[] headers, baseConfig inheritance, and DE_MCP_PORT", () => {
    const repeatedQuery = resolveRequestConfig({
      url: "/mcp?packs=geo&packs=weather",
    });
    expect([...repeatedQuery.enabledPacks]).toEqual(["geo", "weather"]);

    const arrayHeader = resolveRequestConfig({
      headers: { "X-Mcp-Packs": ["mobility", "business"] },
      baseEnv: { DE_MCP_PORT: "4100" },
    });
    expect([...arrayHeader.enabledPacks]).toEqual(["mobility", "business"]);
    expect(arrayHeader.port).toBe(4100);

    const basePacks = new Set(["geo", "civic"] as const);
    const inherited = resolveRequestConfig({
      baseConfig: {
        port: 4500,
        host: "0.0.0.0",
        enabledPacks: new Set(basePacks),
        requestTimeoutMs: 5000,
        maxResponseChars: 8000,
        keys: { tankerkoenig: "base-tk-key" },
      },
      headers: { "X-Bundestag-Dip-Api-Key": "header-dip-key" },
    });

    expect(inherited.port).toBe(4500);
    expect(inherited.host).toBe("0.0.0.0");
    expect(inherited.requestTimeoutMs).toBe(5000);
    expect(inherited.maxResponseChars).toBe(8000);
    expect([...inherited.enabledPacks]).toEqual(["geo", "civic"]);
    expect(inherited.keys).toEqual({
      tankerkoenig: "base-tk-key",
      bundestagDip: "header-dip-key",
    });

    // Mutating returned enabledPacks must not mutate caller's baseConfig set
    inherited.enabledPacks.add("weather");
    expect([...basePacks]).toEqual(["geo", "civic"]);
  });
});

describe("parseCliConfig", () => {
  it("returns default stdio ServerConfig when called with empty argv and env", () => {
    const result = parseCliConfig([], {});

    expect(result.action).toBe("run");
    if (result.action !== "run") {
      throw new Error("Expected run action");
    }

    expect(result.config.transport).toBe("stdio");
    expect(result.config.port).toBe(3333);
    expect(result.config.host).toBe("127.0.0.1");
    expect(result.config.requestTimeoutMs).toBe(8000);
    expect(result.config.maxResponseChars).toBe(16000);
    expect([...result.config.enabledPacks]).toEqual([...ALL_PACK_NAMES]);
    expect(result.config.keys).toEqual({});
  });

  it("parses space-separated and equals-style CLI flags and gives CLI flags precedence over env vars", () => {
    const result = parseCliConfig(
      ["--packs", "geo,weather", "--transport=http", "--port", "4000", "--host=0.0.0.0"],
      {
        DE_MCP_PACKS: "civic",
        DE_MCP_TRANSPORT: "stdio",
        DE_MCP_PORT: "9999",
        TANKERKOENIG_API_KEY: "  tk-env-key  ",
        BUNDESTAG_DIP_API_KEY: "",
        LOBBYREGISTER_API_KEY: "lobby-env-key",
      },
    );

    expect(result.action).toBe("run");
    if (result.action !== "run") {
      throw new Error("Expected run action");
    }

    expect(result.config.transport).toBe("http");
    expect(result.config.port).toBe(4000);
    expect(result.config.host).toBe("0.0.0.0");
    expect([...result.config.enabledPacks]).toEqual(["geo", "weather"]);
    expect(result.config.keys).toEqual({
      tankerkoenig: "tk-env-key",
      lobbyregister: "lobby-env-key",
    });
  });

  it("uses DE_MCP_* env fallbacks when CLI flags are omitted and allows ephemeral port 0", () => {
    const result = parseCliConfig([], {
      DE_MCP_PACKS: "mobility,business",
      DE_MCP_TRANSPORT: "http",
      DE_MCP_PORT: "0",
    });

    expect(result.action).toBe("run");
    if (result.action !== "run") {
      throw new Error("Expected run action");
    }

    expect(result.config.transport).toBe("http");
    expect(result.config.port).toBe(0);
    expect([...result.config.enabledPacks]).toEqual(["mobility", "business"]);
  });

  it("signals help and version actions cleanly without throwing", () => {
    expect(parseCliConfig(["--help"], {})).toEqual({ action: "help" });
    expect(parseCliConfig(["-h"], {})).toEqual({ action: "help" });
    expect(parseCliConfig(["--version"], {})).toEqual({ action: "version" });
    expect(parseCliConfig(["-v"], {})).toEqual({ action: "version" });
  });

  it("throws ConfigValidationError on unknown flags, missing values, positionals, invalid packs, ports, hosts, or transports", () => {
    expect(() => parseCliConfig(["--unknown"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--packs"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--port"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["extra-arg"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--packs", "bogus"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--transport", "ws"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--port", "abc"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--port", "-1"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--port", "65536"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--port", "3333.5"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--host", "   "], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--host", "--help"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig(["--port", "--version"], {})).toThrow(ConfigValidationError);
    expect(() => parseCliConfig([], { DE_MCP_TRANSPORT: "grpc" })).toThrow(ConfigValidationError);
    expect(() => parseCliConfig([], { DE_MCP_PORT: "not-a-port" })).toThrow(ConfigValidationError);
  });
});
