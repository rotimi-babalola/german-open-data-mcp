import { describe, expect, it } from "vitest";
import { z } from "zod";
import deploymentDoc from "../../DEPLOYMENT.md?raw";
import {
  EXPECTED_DEFAULT_TOOL_COUNT,
  EXPECTED_HEALTHZ_RUNTIME,
  EXPECTED_HEALTHZ_STATUS,
  EXPECTED_SERVER_NAME,
  FORBIDDEN_KEYED_TOOLS,
  MCP_ACCEPT_HEADER,
} from "../../scripts/worker-smoke.js";
import { createWorkerHandler } from "../../src/worker.js";
import { WORKER_ORIGIN } from "../helpers/worker-test-harness.js";

const CurlJsonRpcBodySchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  method: z.string().min(1),
});

const HealthzResponseSchema = z.object({
  status: z.literal(EXPECTED_HEALTHZ_STATUS),
  runtime: z.literal(EXPECTED_HEALTHZ_RUNTIME),
  version: z.string().min(1),
  defaultTools: z.literal(EXPECTED_DEFAULT_TOOL_COUNT),
});

const InitializeResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  result: z.object({
    serverInfo: z.object({
      name: z.literal(EXPECTED_SERVER_NAME),
    }),
    capabilities: z.object({
      tools: z.record(z.unknown()),
    }),
  }),
});

const ToolsListResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  result: z.object({
    tools: z.array(z.object({ name: z.string().min(1) })),
  }),
});

interface ExtractedCurlCommand {
  method: string;
  path: string;
  headers: Headers;
  body?: string;
  rpcMethod?: string;
}

function extractCurlCommands(markdown: string): ExtractedCurlCommand[] {
  const commands: ExtractedCurlCommand[] = [];
  const bashBlocks = markdown.matchAll(/```bash\r?\n([\s\S]*?)```/g);

  for (const block of bashBlocks) {
    const unfolded = (block[1] ?? "").replace(/\\\r?\n\s*/g, " ");
    for (const rawLine of unfolded.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith("curl ")) continue;

      const urlMatch = line.match(/https:\/\/[^\s'"]+/);
      if (urlMatch === null) {
        throw new Error(`Expected URL in documented curl command: ${line}`);
      }
      const normalizedUrl = new URL(urlMatch[0].replace(/<[^>]+>/g, "example"));

      const headers = new Headers();
      for (const headerMatch of line.matchAll(/-H\s+"([^":]+):\s*([^"]+)"/g)) {
        const name = headerMatch[1]?.trim();
        const value = headerMatch[2]?.trim();
        if (name && value) {
          headers.append(name, value);
        }
      }

      const bodyMatch = line.match(/-d\s+'([^']+)'/);
      const body = bodyMatch?.[1];
      const methodMatch = line.match(/-X\s+([A-Z]+)/);
      const method = methodMatch?.[1] ?? (body !== undefined ? "POST" : "GET");
      const rpcMethod =
        body !== undefined ? CurlJsonRpcBodySchema.parse(JSON.parse(body)).method : undefined;

      commands.push({
        method,
        path: normalizedUrl.pathname,
        headers,
        ...(body !== undefined ? { body } : {}),
        ...(rpcMethod !== undefined ? { rpcMethod } : {}),
      });
    }
  }

  return commands;
}

function requireCurlCommand(
  commands: readonly ExtractedCurlCommand[],
  predicate: (command: ExtractedCurlCommand) => boolean,
  label: string,
): ExtractedCurlCommand {
  const found = commands.find(predicate);
  if (!found) {
    throw new Error(`Expected DEPLOYMENT.md to document a curl command for ${label}`);
  }
  return found;
}

function toWorkerRequest(command: ExtractedCurlCommand, headersOverride?: Headers): Request {
  const headers = headersOverride ?? new Headers(command.headers);
  return new Request(`${WORKER_ORIGIN}${command.path}`, {
    method: command.method,
    headers,
    ...(command.body !== undefined ? { body: command.body } : {}),
  });
}

describe("DEPLOYMENT.md curl commands against createWorkerHandler()", () => {
  const commands = extractCurlCommands(deploymentDoc);

  it("replays the documented GET /healthz curl command and matches the documented JSON example", async () => {
    const healthzCmd = requireCurlCommand(
      commands,
      (cmd) => cmd.method === "GET" && cmd.path === "/healthz",
      "GET /healthz",
    );
    expect(healthzCmd.headers.get("accept")).toBe("application/json");

    const worker = createWorkerHandler({ edgeCache: null });
    const response = await worker.fetch(toWorkerRequest(healthzCmd));
    expect(response.status).toBe(200);
    const livePayload = HealthzResponseSchema.parse(await response.json());

    const documentedMatch = deploymentDoc.match(
      /Expected response \(`200 OK`\):\r?\n\r?\n```json\r?\n([\s\S]*?)```/,
    );
    if (documentedMatch?.[1] === undefined) {
      throw new Error("Expected DEPLOYMENT.md to document a JSON example for GET /healthz");
    }
    const documentedPayload = HealthzResponseSchema.parse(JSON.parse(documentedMatch[1]));
    expect(documentedPayload).toEqual(livePayload);
  });

  it("replays the documented POST /mcp initialize and tools/list curl commands with their own headers", async () => {
    const initCmd = requireCurlCommand(
      commands,
      (cmd) => cmd.method === "POST" && cmd.path === "/mcp" && cmd.rpcMethod === "initialize",
      "POST /mcp initialize",
    );
    const toolsListCmd = requireCurlCommand(
      commands,
      (cmd) => cmd.method === "POST" && cmd.path === "/mcp" && cmd.rpcMethod === "tools/list",
      "POST /mcp tools/list",
    );

    expect(initCmd.headers.get("content-type")).toBe("application/json");
    expect(initCmd.headers.get("accept")).toBe(MCP_ACCEPT_HEADER);
    expect(toolsListCmd.headers.get("content-type")).toBe("application/json");
    expect(toolsListCmd.headers.get("accept")).toBe(MCP_ACCEPT_HEADER);

    const worker = createWorkerHandler({ edgeCache: null });

    const initRes = await worker.fetch(toWorkerRequest(initCmd));
    expect(initRes.status).toBe(200);
    InitializeResponseSchema.parse(await initRes.json());

    const toolsRes = await worker.fetch(toWorkerRequest(toolsListCmd));
    expect(toolsRes.status).toBe(200);
    const toolsJson = ToolsListResponseSchema.parse(await toolsRes.json());
    expect(toolsJson.result.tools).toHaveLength(EXPECTED_DEFAULT_TOOL_COUNT);
    const toolNames = toolsJson.result.tools.map((tool) => tool.name);
    for (const keyedTool of FORBIDDEN_KEYED_TOOLS) {
      expect(toolNames).not.toContain(keyedTool);
    }
  });

  it("confirms the documented HTTP 406 behavior when text/event-stream is omitted from Accept", async () => {
    expect(deploymentDoc).toContain("406");
    const initCmd = requireCurlCommand(
      commands,
      (cmd) => cmd.method === "POST" && cmd.path === "/mcp" && cmd.rpcMethod === "initialize",
      "POST /mcp initialize",
    );

    const headersWithoutSse = new Headers(initCmd.headers);
    headersWithoutSse.set("Accept", "application/json");

    const worker = createWorkerHandler({ edgeCache: null });
    const response = await worker.fetch(toWorkerRequest(initCmd, headersWithoutSse));
    expect(response.status).toBe(406);
  });
});
