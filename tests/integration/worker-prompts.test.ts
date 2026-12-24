import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY_HEADERS } from "../../src/core/config.js";
import { createWorkerHandler } from "../../src/worker.js";
import { getPromptMessageText, splitPromptSections } from "../helpers/prompt-test-helpers.js";
import {
  createSpyLogger,
  expectCorsHeaders,
  readStatusResource,
} from "../helpers/web-test-helpers.js";
import { WORKER_MCP_URL, withWorkerClient } from "../helpers/worker-test-harness.js";

const CANONICAL_PROMPTS = [
  "de_morning_briefing",
  "de_road_trip_check",
  "eu_invoice_check",
  "de_parliament_brief",
  "de_pre_trip_check",
] as const;

describe("Cloudflare Worker stateless POST /mcp prompt parity and multi-tenant isolation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("default zero-key prompt parity", () => {
    it("advertises all five built-in prompts in canonical order with CORS headers, zero upstream fetch calls, and unchanged de://status", async () => {
      const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
      vi.stubGlobal("fetch", fetchMock);

      const worker = createWorkerHandler({ edgeCache: null });
      const responses: Response[] = [];

      await withWorkerClient(
        worker,
        async (client) => {
          const { prompts } = await client.listPrompts();
          expect(prompts.map((prompt) => prompt.name)).toEqual([...CANONICAL_PROMPTS]);

          const invoiceResult = await client.getPrompt({
            name: "eu_invoice_check",
            arguments: {
              vatId: "de 129-274 202",
              amount: "2499.50",
              currency: "usd",
              date: "2026-07-15",
              state: "Bavaria",
            },
          });
          const invoiceText = getPromptMessageText(invoiceResult);
          expect(invoiceText).toContain('vatId: "DE129274202"');
          expect(invoiceText).toContain("eu_check_vat");
          expect(invoiceText).toMatch(/Germany.*omit|omit.*Germany/i);
          expect(invoiceText).toContain("eu_exchange_rates");
          expect(invoiceText).toContain('base: "USD"');
          expect(invoiceText).toContain("amount: 2499.50");
          expect(invoiceText).toContain("de_public_holidays");
          expect(invoiceText).toContain('state: "BY"');
          expect(invoiceText).toContain("source");
          expect(invoiceText).toContain("retrievedAt");

          const roadTripText = getPromptMessageText(
            await client.getPrompt({
              name: "de_road_trip_check",
              arguments: { origin: "München", destination: "Berlin" },
            }),
          );
          const roadTripSections = splitPromptSections(roadTripText);
          expect(roadTripSections.executableBody).toContain("de_autobahn_status");
          expect(roadTripSections.executableBody).not.toContain("de_fuel_prices");
          expect(roadTripSections.unlockNote).toContain("de_fuel_prices");
          expect(roadTripSections.unlockNote).toContain("X-Tankerkoenig-Api-Key");

          const parliamentText = getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Klimaschutz" },
            }),
          );
          const parliamentSections = splitPromptSections(parliamentText);
          expect(parliamentSections.executableBody).toContain("de_politicians_votes");
          expect(parliamentSections.executableBody).toContain("de_news");
          expect(parliamentSections.executableBody).not.toContain("de_bundestag_bills");
          expect(parliamentSections.executableBody).not.toContain("de_lobbyregister");
          expect(parliamentSections.unlockNote).toContain("de_bundestag_bills");
          expect(parliamentSections.unlockNote).toContain("de_lobbyregister");

          const status = await readStatusResource(client);
          expect(Object.keys(status.payload).sort()).toEqual([
            "activePacks",
            "availableWithKey",
            "cache",
            "name",
            "registeredTools",
            "skippedPacks",
            "toolCount",
            "version",
          ]);
        },
        {
          onResponse(response) {
            responses.push(response);
          },
        },
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(responses.length).toBeGreaterThan(0);
      for (const response of responses) {
        expectCorsHeaders(response.headers);
      }
    });
  });

  describe("per-request pack filtering (?packs= and X-Mcp-Packs)", () => {
    it.each([
      ["?packs=business query parameter", `${WORKER_MCP_URL}?packs=business`, undefined],
      ["X-Mcp-Packs: business header", WORKER_MCP_URL, { "X-Mcp-Packs": "business" }],
    ])(
      "returns strictly eu_invoice_check and omits de_public_holidays via %s without affecting subsequent callers",
      async (_label, url, headers) => {
        const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected fetch"));
        vi.stubGlobal("fetch", fetchMock);

        const worker = createWorkerHandler({ edgeCache: null });

        await withWorkerClient(
          worker,
          async (client) => {
            const { prompts } = await client.listPrompts();
            expect(prompts.map((prompt) => prompt.name)).toEqual(["eu_invoice_check"]);

            const text = getPromptMessageText(
              await client.getPrompt({
                name: "eu_invoice_check",
                arguments: { vatId: "AT U18522105", amount: "1500", currency: "CHF", state: "BY" },
              }),
            );
            expect(text).toContain("eu_check_vat");
            expect(text).toContain("eu_exchange_rates");
            expect(text).not.toContain("de_public_holidays");
            expect(text).not.toContain("SEPA");
          },
          { url, ...(headers !== undefined ? { headers } : {}) },
        );

        await withWorkerClient(worker, async (client) => {
          const { prompts } = await client.listPrompts();
          expect(prompts.map((prompt) => prompt.name)).toEqual([...CANONICAL_PROMPTS]);
        });

        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["?packs=geo,mobility query parameter", `${WORKER_MCP_URL}?packs=geo,mobility`, undefined],
      ["X-Mcp-Packs: geo,mobility header", WORKER_MCP_URL, { "X-Mcp-Packs": "geo,mobility" }],
    ])(
      "returns strictly de_road_trip_check with geo companions and without weather or keyed unlock notes via %s",
      async (_label, url, headers) => {
        const worker = createWorkerHandler({ edgeCache: null });

        await withWorkerClient(
          worker,
          async (client) => {
            const { prompts } = await client.listPrompts();
            expect(prompts.map((prompt) => prompt.name)).toEqual(["de_road_trip_check"]);

            const text = getPromptMessageText(
              await client.getPrompt({
                name: "de_road_trip_check",
                arguments: { origin: "Hamburg", destination: "Hannover" },
              }),
            );
            const { executableBody, unlockNote } = splitPromptSections(text);
            expect(executableBody).toContain("de_autobahn_status");
            expect(executableBody).toContain("de_school_holidays");
            expect(executableBody).not.toContain("de_weather");
            expect(executableBody).not.toContain("de_fuel_prices");
            expect(unlockNote).toBe("");
          },
          { url, ...(headers !== undefined ? { headers } : {}) },
        );
      },
    );

    it("gives ?packs= precedence over X-Mcp-Packs for prompts/list", async () => {
      const worker = createWorkerHandler({ edgeCache: null });

      await withWorkerClient(
        worker,
        async (client) => {
          const { prompts } = await client.listPrompts();
          expect(prompts.map((prompt) => prompt.name)).toEqual(["eu_invoice_check"]);
        },
        {
          url: `${WORKER_MCP_URL}?packs=business`,
          headers: { "X-Mcp-Packs": "civic" },
        },
      );
    });

    it("advertises no prompts capability when ?packs=geo has no qualifying prompts", async () => {
      const worker = createWorkerHandler({ edgeCache: null });

      await withWorkerClient(
        worker,
        async (client) => {
          expect(client.getServerCapabilities()?.prompts).toBeUndefined();
        },
        { url: `${WORKER_MCP_URL}?packs=geo` },
      );
    });

    it("omits keyed steps and unlock notes when ?packs=civic excludes keyed even if X-Bundestag-Dip-Api-Key is supplied", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const dipSecret = "dip-pack-excluded-secret-111";

      await withWorkerClient(
        worker,
        async (client) => {
          const { prompts } = await client.listPrompts();
          expect(prompts.map((prompt) => prompt.name)).toEqual(["de_parliament_brief"]);

          const text = getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Rente" },
            }),
          );
          const { executableBody, unlockNote } = splitPromptSections(text);
          expect(executableBody).toContain("de_politicians_votes");
          expect(executableBody).toContain("de_news");
          expect(executableBody).not.toContain("de_bundestag_bills");
          expect(executableBody).not.toContain("de_lobbyregister");
          expect(unlockNote).toBe("");
          expect(text).not.toContain(dipSecret);
        },
        {
          url: `${WORKER_MCP_URL}?packs=civic`,
          headers: { [KEY_HEADERS.bundestagDip]: dipSecret },
        },
      );
    });
  });

  describe("per-request X-*-Api-Key prompt unlocking parity", () => {
    it("unlocks de_fuel_prices on de_road_trip_check via X-Tankerkoenig-Api-Key without leaking the key", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const secret = "tk-worker-prompt-secret-101";

      await withWorkerClient(
        worker,
        async (client) => {
          const text = getPromptMessageText(
            await client.getPrompt({
              name: "de_road_trip_check",
              arguments: { origin: "Köln", destination: "Frankfurt", autobahnen: "a3" },
            }),
          );
          const { executableBody, unlockNote } = splitPromptSections(text);
          expect(executableBody).toContain("de_autobahn_status");
          expect(executableBody).toContain("de_fuel_prices");
          expect(unlockNote).toBe("");
          expect(text).not.toContain(secret);
          expect(text).not.toContain("X-Tankerkoenig-Api-Key");
        },
        { headers: { [KEY_HEADERS.tankerkoenig]: secret } },
      );
    });

    it("handles partial unlock for de_parliament_brief with only X-Bundestag-Dip-Api-Key", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const dipSecret = "dip-worker-prompt-secret-202";

      await withWorkerClient(
        worker,
        async (client) => {
          const text = getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Schuldenbremse" },
            }),
          );
          const { executableBody, unlockNote } = splitPromptSections(text);
          expect(executableBody).toContain("de_bundestag_bills");
          expect(executableBody).not.toContain("de_lobbyregister");
          expect(unlockNote).toContain("de_lobbyregister");
          expect(unlockNote).toContain("X-Lobbyregister-Api-Key");
          expect(unlockNote).not.toContain("de_bundestag_bills");
          expect(text).not.toContain(dipSecret);
        },
        { headers: { [KEY_HEADERS.bundestagDip]: dipSecret } },
      );
    });

    it("handles partial unlock for de_parliament_brief with only X-Lobbyregister-Api-Key", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const lobbySecret = "lobby-worker-prompt-secret-303";

      await withWorkerClient(
        worker,
        async (client) => {
          const text = getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Energiewende" },
            }),
          );
          const { executableBody, unlockNote } = splitPromptSections(text);
          expect(executableBody).toContain("de_lobbyregister");
          expect(executableBody).not.toContain("de_bundestag_bills");
          expect(unlockNote).toContain("de_bundestag_bills");
          expect(unlockNote).toContain("X-Bundestag-Dip-Api-Key");
          expect(unlockNote).not.toContain("de_lobbyregister");
          expect(text).not.toContain(lobbySecret);
        },
        { headers: { [KEY_HEADERS.lobbyregister]: lobbySecret } },
      );
    });

    it("unlocks both parliament keyed tools when both headers are provided and omits unlock notes", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const dipSecret = "dip-worker-both-secret-404";
      const lobbySecret = "lobby-worker-both-secret-505";

      await withWorkerClient(
        worker,
        async (client) => {
          const text = getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Digitalisierung" },
            }),
          );
          const { executableBody, unlockNote } = splitPromptSections(text);
          expect(executableBody).toContain("de_bundestag_bills");
          expect(executableBody).toContain("de_lobbyregister");
          expect(unlockNote).toBe("");
          expect(text).not.toContain(dipSecret);
          expect(text).not.toContain(lobbySecret);
        },
        {
          headers: {
            [KEY_HEADERS.bundestagDip]: dipSecret,
            [KEY_HEADERS.lobbyregister]: lobbySecret,
          },
        },
      );
    });

    it("keeps keyed prompt steps locked when X-*-Api-Key headers are blank or whitespace-only", async () => {
      const worker = createWorkerHandler({ edgeCache: null });

      await withWorkerClient(
        worker,
        async (client) => {
          const roadTripText = getPromptMessageText(
            await client.getPrompt({
              name: "de_road_trip_check",
              arguments: { origin: "Berlin", destination: "Leipzig" },
            }),
          );
          const { executableBody, unlockNote } = splitPromptSections(roadTripText);
          expect(executableBody).not.toContain("de_fuel_prices");
          expect(unlockNote).toContain("de_fuel_prices");
        },
        {
          headers: {
            [KEY_HEADERS.tankerkoenig]: "   ",
            [KEY_HEADERS.bundestagDip]: "",
            [KEY_HEADERS.lobbyregister]: "\t",
          },
        },
      );
    });
  });

  describe("concurrent and sequential cross-user isolation and error secret hygiene", () => {
    it("isolates concurrent authenticated, unauthenticated, and pack-filtered callers as well as subsequent requests", async () => {
      const worker = createWorkerHandler({ edgeCache: null });
      const secrets = {
        tk: "tk-isolation-concurrent-secret-aaa",
        dip: "dip-isolation-concurrent-secret-bbb",
        lobby: "lobby-isolation-concurrent-secret-ccc",
      };

      const [authedResult, unauthedResult, businessResult] = await Promise.all([
        withWorkerClient(
          worker,
          async (client) => {
            const roadTrip = getPromptMessageText(
              await client.getPrompt({
                name: "de_road_trip_check",
                arguments: { origin: "München", destination: "Berlin" },
              }),
            );
            const parliament = getPromptMessageText(
              await client.getPrompt({
                name: "de_parliament_brief",
                arguments: { topic: "Verkehrswende" },
              }),
            );
            return { roadTrip, parliament };
          },
          {
            headers: {
              [KEY_HEADERS.tankerkoenig]: secrets.tk,
              [KEY_HEADERS.bundestagDip]: secrets.dip,
              [KEY_HEADERS.lobbyregister]: secrets.lobby,
            },
          },
        ),
        withWorkerClient(worker, async (client) => {
          const roadTrip = getPromptMessageText(
            await client.getPrompt({
              name: "de_road_trip_check",
              arguments: { origin: "München", destination: "Berlin" },
            }),
          );
          const parliament = getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Verkehrswende" },
            }),
          );
          return { roadTrip, parliament };
        }),
        withWorkerClient(
          worker,
          async (client) => {
            const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name);
            const invoice = getPromptMessageText(
              await client.getPrompt({
                name: "eu_invoice_check",
                arguments: { vatId: "DE129274202", amount: "500", currency: "USD" },
              }),
            );
            return { prompts, invoice };
          },
          { url: `${WORKER_MCP_URL}?packs=business` },
        ),
      ]);

      // Authenticated caller sees unlocked executable steps and zero secrets
      const authedRoad = splitPromptSections(authedResult.roadTrip);
      expect(authedRoad.executableBody).toContain("de_fuel_prices");
      expect(authedRoad.unlockNote).toBe("");

      const authedParl = splitPromptSections(authedResult.parliament);
      expect(authedParl.executableBody).toContain("de_bundestag_bills");
      expect(authedParl.executableBody).toContain("de_lobbyregister");
      expect(authedParl.unlockNote).toBe("");

      // Concurrent unauthenticated caller NEVER observes unlocked keyed steps
      const unauthedRoad = splitPromptSections(unauthedResult.roadTrip);
      expect(unauthedRoad.executableBody).not.toContain("de_fuel_prices");
      expect(unauthedRoad.unlockNote).toContain("de_fuel_prices");

      const unauthedParl = splitPromptSections(unauthedResult.parliament);
      expect(unauthedParl.executableBody).not.toContain("de_bundestag_bills");
      expect(unauthedParl.executableBody).not.toContain("de_lobbyregister");
      expect(unauthedParl.unlockNote).toContain("de_bundestag_bills");
      expect(unauthedParl.unlockNote).toContain("de_lobbyregister");

      // Concurrent pack-filtered caller sees strictly business prompt without geo tools
      expect(businessResult.prompts).toEqual(["eu_invoice_check"]);
      expect(businessResult.invoice).not.toContain("de_public_holidays");

      // Sequential unauthenticated follow-up caller stays strictly zero-key
      await withWorkerClient(worker, async (client) => {
        const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name);
        expect(prompts).toEqual([...CANONICAL_PROMPTS]);

        const followUpRoad = splitPromptSections(
          getPromptMessageText(
            await client.getPrompt({
              name: "de_road_trip_check",
              arguments: { origin: "Hamburg", destination: "Köln" },
            }),
          ),
        );
        expect(followUpRoad.executableBody).not.toContain("de_fuel_prices");
        expect(followUpRoad.unlockNote).toContain("de_fuel_prices");

        const followUpParl = splitPromptSections(
          getPromptMessageText(
            await client.getPrompt({
              name: "de_parliament_brief",
              arguments: { topic: "Haushalt" },
            }),
          ),
        );
        expect(followUpParl.executableBody).not.toContain("de_bundestag_bills");
        expect(followUpParl.executableBody).not.toContain("de_lobbyregister");
        expect(followUpParl.unlockNote).toContain("de_bundestag_bills");
        expect(followUpParl.unlockNote).toContain("de_lobbyregister");
      });

      const allOutputs = [
        authedResult.roadTrip,
        authedResult.parliament,
        unauthedResult.roadTrip,
        unauthedResult.parliament,
        businessResult.invoice,
      ].join("\n");
      for (const secret of Object.values(secrets)) {
        expect(allOutputs).not.toContain(secret);
      }
    });

    it.each([
      ["malformed vatId", "eu_invoice_check", { vatId: "GR094014201" }],
      ["non-positive amount", "eu_invoice_check", { vatId: "DE129274202", amount: "0" }],
      ["impossible date", "eu_invoice_check", { vatId: "DE129274202", date: "2026-02-30" }],
      ["unknown state", "eu_invoice_check", { vatId: "DE129274202", state: "Atlantis" }],
      ["unknown prompt", "de_unknown_prompt", {}],
    ])(
      "returns MCP InvalidParams with CORS headers and zero secret leakage on invalid prompts/get (%s)",
      async (_label, name, args) => {
        const logger = createSpyLogger();
        const worker = createWorkerHandler({ edgeCache: null, logger });
        const secrets = {
          tk: "tk-error-leak-guard-111",
          dip: "dip-error-leak-guard-222",
          lobby: "lobby-error-leak-guard-333",
        };
        const responses: Response[] = [];

        await withWorkerClient(
          worker,
          async (client) => {
            await expect(client.getPrompt({ name, arguments: args })).rejects.toSatisfy(
              (error: unknown) => {
                if (!(error instanceof McpError) || error.code !== ErrorCode.InvalidParams) {
                  return false;
                }
                return Object.values(secrets).every((secret) => !error.message.includes(secret));
              },
            );
          },
          {
            headers: {
              [KEY_HEADERS.tankerkoenig]: secrets.tk,
              [KEY_HEADERS.bundestagDip]: secrets.dip,
              [KEY_HEADERS.lobbyregister]: secrets.lobby,
            },
            onResponse(response) {
              responses.push(response);
            },
          },
        );

        expect(responses.length).toBeGreaterThan(0);
        for (const response of responses) {
          expectCorsHeaders(response.headers);
        }

        const allLogs = JSON.stringify([
          ...vi.mocked(logger.debug).mock.calls,
          ...vi.mocked(logger.info).mock.calls,
          ...vi.mocked(logger.warn).mock.calls,
          ...vi.mocked(logger.error).mock.calls,
        ]);
        for (const secret of Object.values(secrets)) {
          expect(allLogs).not.toContain(secret);
        }
      },
    );
  });
});
