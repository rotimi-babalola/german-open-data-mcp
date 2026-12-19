import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { TtlLruCache, type CachedJsonEnvelope } from "../../../src/core/cache.js";
import { PACKS_HEADER, type ApiKeySlot } from "../../../src/core/config.js";
import { formatToolResult } from "../../../src/core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type KeyedToolAvailability,
  type ToolPack,
} from "../../../src/core/registry.js";
import * as keyedPackModule from "../../../src/packs/keyed-optional/index.js";
import {
  bundestagBillsTool,
  fuelPricesTool,
  keyedOptionalPack,
  lobbyregisterTool,
  type BundestagBillsResponseData,
  type DipEntity,
  type FuelType,
  type LobbyistIdentityType,
  type LobbyregisterResponseData,
  type NormalizedAllFuelStation,
  type NormalizedDipItem,
  type NormalizedDrucksacheItem,
  type NormalizedEmployeeCountRange,
  type NormalizedFinancialExpenditureRange,
  type NormalizedFuelPricesMap,
  type NormalizedFuelStation,
  type NormalizedLobbyistEntry,
  type NormalizedRelatedProceeding,
  type NormalizedSingleFuelStation,
  type NormalizedVorgangItem,
} from "../../../src/packs/keyed-optional/index.js";
import {
  createMockEdgeCache,
  createToolTestHarness,
  getToolText,
  jsonResponse,
  loadJsonFixture,
  parseToolPayload,
  type CreateToolHarnessOptions,
} from "../../helpers/mcp-tool-harness.js";

interface KeyedToolSpec {
  readonly slot: ApiKeySlot;
  readonly tool: string;
  readonly envVar: string;
  readonly headerName: string;
  readonly docsUrl: string;
  readonly sampleArgs: Record<string, unknown>;
  readonly fixture: unknown;
  readonly specialCharKey: string;
  readonly extractKey: (rawUrl: unknown, init?: RequestInit) => string;
  readonly tagFixture: (tenantTag: string) => unknown;
  readonly malformedPayload: () => unknown;
}

const readAuthApiKey = (_rawUrl: unknown, init?: RequestInit): string => {
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  return auth.startsWith("ApiKey ") ? auth.slice("ApiKey ".length) : auth;
};

const FUEL_FIXTURE = loadJsonFixture("keyed-optional/tankerkoenig-list-e10.json");
const DIP_FIXTURE = loadJsonFixture("keyed-optional/dip-vorgang.json");
const LOBBY_FIXTURE = loadJsonFixture("keyed-optional/lobbyregister-search.json");

const KEYED_TOOL_SPECS: readonly KeyedToolSpec[] = [
  {
    slot: "tankerkoenig",
    tool: "de_fuel_prices",
    envVar: "TANKERKOENIG_API_KEY",
    headerName: "X-Tankerkoenig-Api-Key",
    docsUrl: "https://creativecommons.tankerkoenig.de/",
    sampleArgs: { lat: 52.52, lon: 13.4 },
    fixture: FUEL_FIXTURE,
    specialCharKey: "tk+secret/key=42",
    extractKey: (rawUrl) => new URL(String(rawUrl)).searchParams.get("apikey") ?? "",
    tagFixture: (tag) => {
      const copy = structuredClone(FUEL_FIXTURE) as { stations: Array<{ name: string }> };
      copy.stations[0]!.name = `${copy.stations[0]!.name} [${tag}]`;
      return copy;
    },
    malformedPayload: () => ({
      ok: true,
      stations: [
        {
          id: "s1",
          lat: 52.52,
          lng: 13.4,
          dist: 1,
          isOpen: true,
          price: `tk+secret/key=42:${encodeURIComponent("tk+secret/key=42")}`,
        },
      ],
    }),
  },
  {
    slot: "bundestagDip",
    tool: "de_bundestag_bills",
    envVar: "BUNDESTAG_DIP_API_KEY",
    headerName: "X-Bundestag-Dip-Api-Key",
    docsUrl: "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api",
    sampleArgs: { query: "Energie" },
    fixture: DIP_FIXTURE,
    specialCharKey: "dip+secret/key=84",
    extractKey: readAuthApiKey,
    tagFixture: (tag) => {
      const copy = structuredClone(DIP_FIXTURE) as { documents: Array<{ titel: string }> };
      copy.documents[0]!.titel = `${copy.documents[0]!.titel} [${tag}]`;
      return copy;
    },
    malformedPayload: () => ({
      numFound: "bad",
      documents: `dip+secret/key=84:${encodeURIComponent("dip+secret/key=84")}`,
    }),
  },
  {
    slot: "lobbyregister",
    tool: "de_lobbyregister",
    envVar: "LOBBYREGISTER_API_KEY",
    headerName: "X-Lobbyregister-Api-Key",
    docsUrl: "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/open-data-1049716",
    sampleArgs: { query: "Energie" },
    fixture: LOBBY_FIXTURE,
    specialCharKey: "lobby+secret/key=99",
    extractKey: readAuthApiKey,
    tagFixture: (tag) => {
      const copy = structuredClone(LOBBY_FIXTURE) as {
        results: Array<{ lobbyistIdentity: { name: string } }>;
      };
      copy.results[0]!.lobbyistIdentity.name = `${copy.results[0]!.lobbyistIdentity.name} [${tag}]`;
      return copy;
    },
    malformedPayload: () => ({
      totalResultCount: 1,
      results: [
        {
          registerNumber: "R000001",
          lobbyistIdentity: {
            identity: `INVALID:lobby+secret/key=99:${encodeURIComponent("lobby+secret/key=99")}:Authorization: ApiKey lobby+secret/key=99`,
          },
        },
      ],
    }),
  },
];

const EXPECTED_AVAILABLE_WITH_KEY: readonly KeyedToolAvailability[] = KEYED_TOOL_SPECS.map(
  ({ tool, envVar, headerName, docsUrl }) => ({ tool, envVar, headerName, docsUrl }),
);

const GEO_STUB_PACK: ToolPack = {
  id: "geo",
  description: "Stub geo pack for keyed pack-gating tests",
  tools: [
    defineTool({
      name: "de_stub_geo",
      pack: "geo",
      title: "Stub Geo",
      description: "Stub zero-key tool used to exercise tools/list alongside keyedOptionalPack.",
      inputSchema: {},
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      async execute() {
        return formatToolResult({ source: "stub", data: { ok: true } });
      },
    }),
  ],
};

type KeyedPackHarnessOptions = Omit<CreateToolHarnessOptions, "packId" | "tools" | "packs"> & {
  extraPacks?: readonly ToolPack[];
};

function createKeyedPackHarness(options: KeyedPackHarnessOptions = {}) {
  const { extraPacks = [], ...rest } = options;
  return createToolTestHarness({
    packs: [keyedOptionalPack, ...extraPacks],
    serverName: "test-keyed-optional-pack",
    ...rest,
  });
}

function httpLeakResponse(
  status: number,
  label: string,
  spec: KeyedToolSpec,
  extraHeaders: Record<string, string> = {},
): Response {
  const secret = spec.specialCharKey;
  const encoded = encodeURIComponent(secret);
  const leak = `${label} ${secret} ${encoded} Authorization: ApiKey ${secret} ${spec.headerName}: ${secret}`;
  return new Response(JSON.stringify({ error: leak }), {
    status,
    statusText: leak,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

function assertNoSecretLeak(text: string, spec: KeyedToolSpec): void {
  const secret = spec.specialCharKey;
  expect(text).not.toContain(secret);
  expect(text).not.toContain(encodeURIComponent(secret));
  expect(text).not.toContain(`ApiKey ${secret}`);
  expect(text).not.toContain(`${spec.headerName}: ${secret}`);
}

async function withCapturedStdio(fn: (getStderr: () => string) => Promise<void>): Promise<void> {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    await fn(() => stderr.mock.calls.map((args) => args.join(" ")).join("\n"));
    expect(consoleLog).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
  } finally {
    stdout.mockRestore();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("keyedOptionalPack assembly & public exports", () => {
  it("exports frozen keyedOptionalPack, frozen tools tuple, read-only annotations, public constants, and normalized types", () => {
    expect(Object.isFrozen(keyedOptionalPack)).toBe(true);
    expect(Object.isFrozen(keyedOptionalPack.tools)).toBe(true);
    expect(keyedOptionalPack.id).toBe("keyed");
    expect(keyedOptionalPack.description.trim().length).toBeGreaterThan(0);
    expect(keyedOptionalPack.tools).toEqual([
      fuelPricesTool,
      bundestagBillsTool,
      lobbyregisterTool,
    ]);

    for (const tool of keyedOptionalPack.tools) {
      expect(tool.pack).toBe("keyed");
      expect(tool.requiredKey).toBeDefined();
      expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
    }

    expect({
      tk: [
        keyedPackModule.TANKERKOENIG_SOURCE,
        keyedPackModule.TANKERKOENIG_LIST_URL,
        keyedPackModule.TANKERKOENIG_DOCS_URL,
        keyedPackModule.TANKERKOENIG_TTL_SECONDS,
        [...keyedPackModule.FUEL_TYPES],
      ],
      dip: [
        keyedPackModule.BUNDESTAG_DIP_SOURCE,
        keyedPackModule.BUNDESTAG_DIP_API_BASE_URL,
        keyedPackModule.BUNDESTAG_DIP_WEB_BASE_URL,
        keyedPackModule.BUNDESTAG_DIP_DOCS_URL,
        keyedPackModule.BUNDESTAG_DIP_TTL_SECONDS,
        [...keyedPackModule.DIP_ENTITIES],
        keyedPackModule.DEFAULT_DIP_LIMIT,
        keyedPackModule.MAX_DIP_LIMIT,
        keyedPackModule.MAX_DIP_QUERY_LENGTH,
        keyedPackModule.MIN_WAHLPERIODE,
        keyedPackModule.MAX_WAHLPERIODE,
        keyedPackModule.MAX_DIP_ABSTRACT_CHARS,
        keyedPackModule.MAX_DIP_AUTHORS,
        keyedPackModule.MAX_DIP_INITIATORS,
        keyedPackModule.MAX_DIP_RELATED_PROCEEDINGS,
      ],
      lobby: [
        keyedPackModule.LOBBYREGISTER_SOURCE,
        keyedPackModule.LOBBYREGISTER_API_URL,
        keyedPackModule.LOBBYREGISTER_PROFILE_BASE_URL,
        keyedPackModule.LOBBYREGISTER_DOCS_URL,
        keyedPackModule.LOBBYREGISTER_TTL_SECONDS,
        [...keyedPackModule.LOBBYIST_IDENTITY_TYPES],
        keyedPackModule.DEFAULT_LOBBYREGISTER_LIMIT,
        keyedPackModule.MAX_LOBBYREGISTER_LIMIT,
        keyedPackModule.MAX_LOBBYREGISTER_QUERY_LENGTH,
        keyedPackModule.MAX_LOBBYREGISTER_FIELDS_OF_INTEREST,
        keyedPackModule.MAX_LOBBYREGISTER_FIELD_LABEL_CHARS,
      ],
    }).toEqual({
      tk: [
        "tankerkoenig.de",
        "https://creativecommons.tankerkoenig.de/json/list.php",
        "https://creativecommons.tankerkoenig.de/",
        300,
        ["e10", "e5", "diesel", "all"],
      ],
      dip: [
        "dip.bundestag.de",
        "https://search.dip.bundestag.de/api/v1",
        "https://dip.bundestag.de",
        "https://dip.bundestag.de/%C3%BCber-dip/hilfe/api",
        1800,
        ["vorgang", "drucksache"],
        10,
        25,
        200,
        1,
        30,
        600,
        10,
        10,
        5,
      ],
      lobby: [
        "lobbyregister.bundestag.de",
        "https://api.lobbyregister.bundestag.de/rest/v2/registerentries",
        "https://www.lobbyregister.bundestag.de/suche",
        "https://www.lobbyregister.bundestag.de/informationen-und-hilfe/open-data-1049716",
        3600,
        ["ORGANIZATION", "NATURAL"],
        10,
        25,
        200,
        10,
        120,
      ],
    });

    expectTypeOf<
      | FuelType
      | NormalizedFuelPricesMap
      | NormalizedSingleFuelStation
      | NormalizedAllFuelStation
      | NormalizedFuelStation
      | DipEntity
      | NormalizedRelatedProceeding
      | NormalizedVorgangItem
      | NormalizedDrucksacheItem
      | NormalizedDipItem
      | BundestagBillsResponseData
      | LobbyistIdentityType
      | NormalizedEmployeeCountRange
      | NormalizedFinancialExpenditureRange
      | NormalizedLobbyistEntry
      | LobbyregisterResponseData
    >().not.toBeAny();
  });
});

describe("keyedOptionalPack conditional auto-registration & discoverability", () => {
  it("marks keyed skipped and lists all 3 tools in availableWithKey when registered standalone with zero keys", async () => {
    const harness = await createKeyedPackHarness();
    try {
      expect(harness.summary).toEqual({
        activePacks: [],
        skippedPacks: ["keyed"],
        registeredTools: [],
        availableWithKey: EXPECTED_AVAILABLE_WITH_KEY,
      });
    } finally {
      await harness.close();
    }
  });

  it("exposes 0 keyed tools in tools/list with zero keys alongside a zero-key pack", async () => {
    const harness = await createKeyedPackHarness({ extraPacks: [GEO_STUB_PACK] });
    try {
      expect(harness.summary).toEqual({
        activePacks: ["geo"],
        skippedPacks: ["keyed"],
        registeredTools: ["de_stub_geo"],
        availableWithKey: EXPECTED_AVAILABLE_WITH_KEY,
      });
      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
    } finally {
      await harness.close();
    }
  });

  it.each(
    KEYED_TOOL_SPECS.flatMap((spec) => [
      { mode: "env var" as const, spec },
      { mode: "HTTP header" as const, spec },
    ]),
  )(
    "unlocks strictly $spec.tool via $mode while keeping the other 2 hidden in availableWithKey",
    async ({ mode, spec }) => {
      const secretKey = `secret-${spec.slot}-${mode === "env var" ? "env" : "hdr"}-key`;
      const harness = await createKeyedPackHarness(
        mode === "env var"
          ? { baseEnv: { [spec.envVar]: secretKey } }
          : { headers: { [spec.headerName]: secretKey } },
      );
      try {
        expect(harness.summary).toEqual({
          activePacks: ["keyed"],
          skippedPacks: [],
          registeredTools: [spec.tool],
          availableWithKey: EXPECTED_AVAILABLE_WITH_KEY.filter((entry) => entry.tool !== spec.tool),
        });
        expect(JSON.stringify(harness.summary)).not.toContain(secretKey);

        const { tools } = await harness.client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual([spec.tool]);
        expect(tools[0]?.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      } finally {
        await harness.close();
      }
    },
  );

  it("registers all 3 keyed tools with READ_ONLY_TOOL_ANNOTATIONS when all 3 keys are set", async () => {
    const harness = await createKeyedPackHarness({
      headers: {
        "X-Tankerkoenig-Api-Key": "tk-all-key",
        "X-Bundestag-Dip-Api-Key": "dip-all-key",
        "X-Lobbyregister-Api-Key": "lobby-all-key",
      },
    });
    try {
      expect(harness.summary).toEqual({
        activePacks: ["keyed"],
        skippedPacks: [],
        registeredTools: ["de_fuel_prices", "de_bundestag_bills", "de_lobbyregister"],
        availableWithKey: [],
      });

      const { tools } = await harness.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "de_fuel_prices",
        "de_bundestag_bills",
        "de_lobbyregister",
      ]);
      for (const tool of tools) {
        expect(tool.annotations).toEqual(READ_ONLY_TOOL_ANNOTATIONS);
      }
    } finally {
      await harness.close();
    }
  });

  it.each(KEYED_TOOL_SPECS)(
    "gives HTTP header precedence over env var on outbound calls for $tool",
    async (spec) => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(spec.fixture));
      vi.stubGlobal("fetch", fetchMock);

      const harness = await createKeyedPackHarness({
        baseEnv: { [spec.envVar]: `env-${spec.slot}-fallback` },
        headers: { [spec.headerName]: `hdr-${spec.slot}-winner` },
      });
      try {
        const result = await harness.client.callTool({
          name: spec.tool,
          arguments: spec.sampleArgs,
        });
        expect(result.isError).toBeUndefined();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [rawUrl, init] = fetchMock.mock.calls[0] as [unknown, RequestInit | undefined];
        expect(spec.extractKey(rawUrl, init)).toBe(`hdr-${spec.slot}-winner`);
      } finally {
        await harness.close();
      }
    },
  );

  it.each([
    [
      "empty env vars",
      {
        baseEnv: { TANKERKOENIG_API_KEY: "", BUNDESTAG_DIP_API_KEY: "", LOBBYREGISTER_API_KEY: "" },
      },
    ],
    [
      "whitespace-only env vars",
      {
        baseEnv: {
          TANKERKOENIG_API_KEY: "   ",
          BUNDESTAG_DIP_API_KEY: "\t\n",
          LOBBYREGISTER_API_KEY: " \r ",
        },
      },
    ],
    [
      "empty HTTP headers",
      {
        headers: {
          "X-Tankerkoenig-Api-Key": "",
          "X-Bundestag-Dip-Api-Key": "",
          "X-Lobbyregister-Api-Key": "",
        },
      },
    ],
    [
      "whitespace-only HTTP headers",
      {
        headers: {
          "X-Tankerkoenig-Api-Key": "   ",
          "X-Bundestag-Dip-Api-Key": "\t",
          "X-Lobbyregister-Api-Key": " \n ",
        },
      },
    ],
  ])(
    "rejects %s, leaving all 3 tools unregistered and listed in availableWithKey",
    async (_label, authOptions) => {
      const harness = await createKeyedPackHarness({ ...authOptions, extraPacks: [GEO_STUB_PACK] });
      try {
        expect(harness.summary).toEqual({
          activePacks: ["geo"],
          skippedPacks: ["keyed"],
          registeredTools: ["de_stub_geo"],
          availableWithKey: EXPECTED_AVAILABLE_WITH_KEY,
        });
        const { tools } = await harness.client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
      } finally {
        await harness.close();
      }
    },
  );

  it.each([
    [
      "X-Mcp-Packs header excluding keyed",
      {
        headers: {
          [PACKS_HEADER]: "geo,weather",
          "X-Tankerkoenig-Api-Key": "tk-key",
          "X-Bundestag-Dip-Api-Key": "dip-key",
          "X-Lobbyregister-Api-Key": "lobby-key",
        },
      },
    ],
    [
      "?packs= query excluding keyed",
      {
        enabledPacks: "geo,weather",
        baseEnv: {
          TANKERKOENIG_API_KEY: "tk-key",
          BUNDESTAG_DIP_API_KEY: "dip-key",
          LOBBYREGISTER_API_KEY: "lobby-key",
        },
      },
    ],
  ])(
    "registers 0 keyed tools and omits them from availableWithKey when %s even with all 3 keys set",
    async (_label, options) => {
      const harness = await createKeyedPackHarness({ ...options, extraPacks: [GEO_STUB_PACK] });
      try {
        expect(harness.summary).toEqual({
          activePacks: ["geo"],
          skippedPacks: ["keyed"],
          registeredTools: ["de_stub_geo"],
          availableWithKey: [],
        });
        const { tools } = await harness.client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(["de_stub_geo"]);
      } finally {
        await harness.close();
      }
    },
  );
});

describe("keyedOptionalPack multi-tenant cache isolation & edge-cache bypass", () => {
  it.each(KEYED_TOOL_SPECS)(
    "isolates in-memory cache between key-A and key-B and bypasses edgeCache for $tool",
    async (spec) => {
      const keyA = `key-A-${spec.slot}`;
      const keyB = `key-B-${spec.slot}`;
      const fetchMock = vi.fn().mockImplementation((rawUrl: unknown, init?: RequestInit) => {
        const tenant = spec.extractKey(rawUrl, init) === keyA ? "TENANT-A" : "TENANT-B";
        return Promise.resolve(jsonResponse(spec.tagFixture(tenant)));
      });
      vi.stubGlobal("fetch", fetchMock);

      const sharedCache = new TtlLruCache<CachedJsonEnvelope>();
      const edge = createMockEdgeCache();
      const harnessA = await createKeyedPackHarness({
        headers: { [spec.headerName]: keyA },
        cache: sharedCache,
        edgeCache: edge.cache,
      });
      const harnessB = await createKeyedPackHarness({
        headers: { [spec.headerName]: keyB },
        cache: sharedCache,
        edgeCache: edge.cache,
      });

      try {
        const a1 = await harnessA.client.callTool({ name: spec.tool, arguments: spec.sampleArgs });
        expect(a1.isError).toBeUndefined();
        expect(parseToolPayload<{ cached: boolean }>(a1).cached).toBe(false);
        expect(getToolText(a1)).toContain("TENANT-A");
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const a2 = await harnessA.client.callTool({ name: spec.tool, arguments: spec.sampleArgs });
        expect(parseToolPayload<{ cached: boolean }>(a2).cached).toBe(true);
        expect(getToolText(a2)).toContain("TENANT-A");
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const b1 = await harnessB.client.callTool({ name: spec.tool, arguments: spec.sampleArgs });
        expect(b1.isError).toBeUndefined();
        expect(parseToolPayload<{ cached: boolean }>(b1).cached).toBe(false);
        expect(getToolText(b1)).toContain("TENANT-B");
        expect(getToolText(b1)).not.toContain("TENANT-A");
        expect(fetchMock).toHaveBeenCalledTimes(2);

        expect(edge.match).toHaveBeenCalledTimes(0);
        expect(edge.put).toHaveBeenCalledTimes(0);
      } finally {
        await Promise.all([harnessA.close(), harnessB.close()]);
      }
    },
  );

  it.each(KEYED_TOOL_SPECS)(
    "prevents an unauthenticated caller from reading key-A's cached entry for $tool",
    async (spec) => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(spec.tagFixture("TENANT-A")));
      vi.stubGlobal("fetch", fetchMock);

      const sharedCache = new TtlLruCache<CachedJsonEnvelope>();
      const edge = createMockEdgeCache();
      const harnessA = await createKeyedPackHarness({
        headers: { [spec.headerName]: `key-A-${spec.slot}` },
        cache: sharedCache,
        edgeCache: edge.cache,
      });
      const unauthHarness = await createKeyedPackHarness({
        cache: sharedCache,
        edgeCache: edge.cache,
      });

      try {
        await harnessA.client.callTool({ name: spec.tool, arguments: spec.sampleArgs });
        expect(unauthHarness.summary.registeredTools).toEqual([]);

        const toolDef = keyedOptionalPack.tools.find((t) => t.name === spec.tool)!;
        const directRes = await toolDef.execute(spec.sampleArgs, unauthHarness.ctx);
        expect(directRes.isError).toBe(true);
        expect(getToolText(directRes)).not.toContain("TENANT-A");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(edge.match).toHaveBeenCalledTimes(0);
        expect(edge.put).toHaveBeenCalledTimes(0);
      } finally {
        await Promise.all([harnessA.close(), unauthHarness.close()]);
      }
    },
  );
});

interface FailureCase {
  readonly spec: KeyedToolSpec;
  readonly label: string;
  readonly expectedCode: string;
  readonly expectedStatus?: number;
  readonly mockFetch: () => Promise<Response>;
}

const FAILURE_CASES: readonly FailureCase[] = [
  ...KEYED_TOOL_SPECS.flatMap((spec): FailureCase[] => {
    const secret = spec.specialCharKey;
    const encoded = encodeURIComponent(secret);
    return [
      {
        spec,
        label: "HTTP 401",
        expectedCode: "UPSTREAM_AUTH_ERROR",
        expectedStatus: 401,
        mockFetch: () => Promise.resolve(httpLeakResponse(401, "Unauthorized", spec)),
      },
      {
        spec,
        label: "HTTP 403",
        expectedCode: "UPSTREAM_AUTH_ERROR",
        expectedStatus: 403,
        mockFetch: () => Promise.resolve(httpLeakResponse(403, "Forbidden", spec)),
      },
      {
        spec,
        label: "HTTP 429",
        expectedCode: "UPSTREAM_RATE_LIMITED",
        expectedStatus: 429,
        mockFetch: () =>
          Promise.resolve(httpLeakResponse(429, "Rate limited", spec, { "Retry-After": "15" })),
      },
      {
        spec,
        label: "HTTP 500",
        expectedCode: "UPSTREAM_SERVER_ERROR",
        expectedStatus: 500,
        mockFetch: () => Promise.resolve(httpLeakResponse(500, "Server error", spec)),
      },
      {
        spec,
        label: "network error",
        expectedCode: "TOOL_EXECUTION_ERROR",
        mockFetch: () =>
          Promise.reject(
            new TypeError(`fetch failed for ${spec.headerName}: ${secret}`, {
              cause: new Error(`ECONNRESET Authorization: ApiKey ${secret} encoded=${encoded}`),
            }),
          ),
      },
      {
        spec,
        label: "timeout",
        expectedCode: "UPSTREAM_TIMEOUT",
        mockFetch: () =>
          Promise.reject(
            new DOMException(
              `Timed out with Authorization: ApiKey ${secret} ${spec.headerName}: ${secret} encoded=${encoded}`,
              "TimeoutError",
            ),
          ),
      },
      {
        spec,
        label: "Zod schema failure",
        expectedCode: "UPSTREAM_SCHEMA_ERROR",
        mockFetch: () => Promise.resolve(jsonResponse(spec.malformedPayload())),
      },
    ];
  }),
  {
    spec: KEYED_TOOL_SPECS[0]!,
    label: "Tankerkönig HTTP 200 ok:false",
    expectedCode: "UPSTREAM_AUTH_ERROR",
    expectedStatus: 401,
    mockFetch: () => {
      const tk = KEYED_TOOL_SPECS[0]!;
      return Promise.resolve(
        jsonResponse({
          ok: false,
          message: `API-Key ${tk.specialCharKey} (${encodeURIComponent(tk.specialCharKey)}) via ${tk.headerName}: ${tk.specialCharKey} existiert nicht`,
        }),
      );
    },
  },
];

describe("keyedOptionalPack exhaustive secret redaction & stdio stdout hygiene", () => {
  it.each(FAILURE_CASES)(
    "redacts raw/URL-encoded keys and auth headers with zero stdout writes on $spec.tool ($label)",
    async ({ spec, expectedCode, expectedStatus, mockFetch }) => {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(mockFetch));
      await withCapturedStdio(async (getStderr) => {
        const harness = await createKeyedPackHarness({
          headers: { [spec.headerName]: spec.specialCharKey },
        });
        try {
          const res = await harness.client.callTool({
            name: spec.tool,
            arguments: spec.sampleArgs,
          });
          expect(res.isError).toBe(true);
          assertNoSecretLeak(getToolText(res), spec);
          assertNoSecretLeak(JSON.stringify(harness.summary), spec);

          const payload = parseToolPayload<{ error: { code: string; status?: number } }>(res);
          expect(payload.error.code).toBe(expectedCode);
          if (expectedStatus !== undefined) {
            expect(payload.error.status).toBe(expectedStatus);
          }

          const capturedStderr = getStderr();
          expect(capturedStderr.length).toBeGreaterThan(0);
          assertNoSecretLeak(capturedStderr, spec);
        } finally {
          await harness.close();
        }
      });
    },
  );

  it.each(KEYED_TOOL_SPECS)(
    "writes zero bytes to stdout and leaks zero keys during successful execution of $tool",
    async (spec) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(spec.fixture)));
      await withCapturedStdio(async () => {
        const harness = await createKeyedPackHarness({
          headers: { [spec.headerName]: spec.specialCharKey },
        });
        try {
          const res = await harness.client.callTool({
            name: spec.tool,
            arguments: spec.sampleArgs,
          });
          expect(res.isError).toBeUndefined();
          assertNoSecretLeak(getToolText(res), spec);
          assertNoSecretLeak(JSON.stringify(harness.summary), spec);
        } finally {
          await harness.close();
        }
      });
    },
  );
});
