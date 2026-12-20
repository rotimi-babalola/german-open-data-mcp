import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { WorkerHandler } from "../../src/worker.js";

export const WORKER_ORIGIN = "https://mcp.example.dev";
export const WORKER_MCP_URL = `${WORKER_ORIGIN}/mcp`;
export const WORKER_HEALTHZ_URL = `${WORKER_ORIGIN}/healthz`;

export const EXPECTED_DEFAULT_TOOLS = [
  "de_lookup_postcode",
  "de_geocode",
  "de_public_holidays",
  "de_school_holidays",
  "de_weather",
  "de_official_warnings",
  "de_river_levels",
  "de_air_quality",
  "de_food_recalls",
  "de_travel_advisory",
  "de_autobahn_status",
  "de_electricity_grid",
  "eu_exchange_rates",
  "eu_check_vat",
  "de_news",
  "de_politicians_votes",
] as const;

export const EXPECTED_GEO_MOBILITY_TOOLS = [
  "de_lookup_postcode",
  "de_geocode",
  "de_public_holidays",
  "de_school_holidays",
  "de_autobahn_status",
  "de_electricity_grid",
] as const;

export function makeToolsListPost(
  url: string = WORKER_MCP_URL,
  extraHeaders?: Record<string, string>,
  id: number = 1,
): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} }),
  });
}

export interface WithWorkerClientOptions {
  url?: string;
  headers?: Record<string, string>;
  env?: Env;
  onResponse?: (response: Response) => void;
}

export async function withWorkerClient<T>(
  worker: WorkerHandler,
  run: (client: Client) => Promise<T>,
  options?: WithWorkerClientOptions,
): Promise<T> {
  const fetchAdapter: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input.href;
    const response = await worker.fetch(
      new Request(url, init as RequestInit | undefined),
      options?.env,
    );
    options?.onResponse?.(response);
    return response;
  };
  const transport = new StreamableHTTPClientTransport(new URL(options?.url ?? WORKER_MCP_URL), {
    fetch: fetchAdapter,
    ...(options?.headers !== undefined ? { requestInit: { headers: options.headers } } : {}),
  });
  const client = new Client({ name: "worker-integration-test-client", version: "0.1.0" });
  await client.connect(transport);
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

export async function listToolNames(
  worker: WorkerHandler,
  options?: Pick<WithWorkerClientOptions, "url" | "headers" | "env">,
): Promise<string[]> {
  return withWorkerClient(
    worker,
    async (client) => (await client.listTools()).tools.map((tool) => tool.name),
    options,
  );
}
