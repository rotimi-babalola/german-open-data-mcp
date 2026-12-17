import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";
import { classifyToolError, formatToolError, formatToolResult } from "../../core/format.js";
import { READ_ONLY_TOOL_ANNOTATIONS, defineTool, type ToolContext } from "../../core/registry.js";
import { latestIsoTimestamp } from "../../core/text.js";
import {
  AUTOBAHN_SERVICES,
  autobahnRoadsResponseSchema,
  createAutobahnServiceResponseSchema,
  filterAndRankAutobahnItems,
  interleaveServiceBuckets,
  normalizeAutobahnItem,
  normalizeRoadId,
  normalizeRoadList,
  type AutobahnService,
  type NormalizedAutobahnItem,
  type RawAutobahnItem,
} from "./autobahn-normalize.js";

export { AUTOBAHN_SERVICES, type AutobahnService, type NormalizedAutobahnItem };

export const AUTOBAHN_SOURCE = "verkehr.autobahn.de";
export const AUTOBAHN_API_BASE_URL = "https://verkehr.autobahn.de/o/autobahn";
export const AUTOBAHN_ROADS_TTL_SECONDS = 86_400;
export const AUTOBAHN_LIVE_TTL_SECONDS = 120;
export const AUTOBAHN_INFRA_TTL_SECONDS = 300;
export const DEFAULT_AUTOBAHN_SERVICES: readonly AutobahnService[] = [
  "closure",
  "warning",
  "roadworks",
];

interface ServiceDescriptor {
  readonly upstreamSegment: string;
  readonly ttlSeconds: number;
  readonly schema: z.ZodType<RawAutobahnItem[], z.ZodTypeDef, unknown>;
}

function createServiceDescriptor(upstreamSegment: string, ttlSeconds: number): ServiceDescriptor {
  return {
    upstreamSegment,
    ttlSeconds,
    schema: createAutobahnServiceResponseSchema(upstreamSegment),
  };
}

const SERVICE_DESCRIPTORS: Readonly<Record<AutobahnService, ServiceDescriptor>> = {
  closure: createServiceDescriptor("closure", AUTOBAHN_LIVE_TTL_SECONDS),
  warning: createServiceDescriptor("warning", AUTOBAHN_LIVE_TTL_SECONDS),
  roadworks: createServiceDescriptor("roadworks", AUTOBAHN_INFRA_TTL_SECONDS),
  webcam: createServiceDescriptor("webcam", AUTOBAHN_LIVE_TTL_SECONDS),
  parking: createServiceDescriptor("parking_lorry", AUTOBAHN_INFRA_TTL_SECONDS),
  ev_charging: createServiceDescriptor("electric_charging_station", AUTOBAHN_INFRA_TTL_SECONDS),
};

export interface AutobahnServiceCount {
  service: AutobahnService;
  totalCount: number;
  returnedCount: number;
}

export interface DegradedAutobahnService {
  service: AutobahnService;
  code: string;
  message: string;
}

const autobahnInputShape = {
  roadId: z
    .string()
    .optional()
    .describe(
      "German Autobahn identifier such as 'A3', 'A9', 'A100', or 'A99a' (omit to list all available Autobahn IDs)",
    ),
  services: z
    .array(z.enum(AUTOBAHN_SERVICES))
    .min(1, "services must contain at least 1 service.")
    .default([...DEFAULT_AUTOBAHN_SERVICES])
    .describe("Autobahn services to query (default ['closure', 'warning', 'roadworks'])"),
  query: z
    .string()
    .trim()
    .min(1, "query must not be empty.")
    .optional()
    .describe(
      "Optional case-insensitive substring filter on title, subtitle, description, or parking features",
    ),
  limitPerService: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(15)
    .describe("Maximum number of items returned per service (1–50, default 15)"),
};

const normalizedRoadIdSchema = z.string().transform((raw, ctx) => {
  const normalized = normalizeRoadId(raw);
  if (normalized === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "roadId must be a German Autobahn identifier such as 'A3', 'A9', or 'A100' (omit roadId to list all available Autobahns).",
    });
    return z.NEVER;
  }
  return normalized;
});

const validatedAutobahnInputSchema = z.object({
  ...autobahnInputShape,
  roadId: normalizedRoadIdSchema.optional(),
});

type ValidatedAutobahnInput = z.infer<typeof validatedAutobahnInputSchema>;

interface StatusResponseData {
  serviceCounts: AutobahnServiceCount[];
  returnedCount: number;
  items: NormalizedAutobahnItem[];
}

function reconcileTruncatedStatusCounts(data: unknown): void {
  if (data === null || typeof data !== "object") {
    return;
  }
  const status = data as Partial<StatusResponseData>;
  if (!Array.isArray(status.items) || !Array.isArray(status.serviceCounts)) {
    return;
  }
  const countsByService = new Map<AutobahnService, number>();
  for (const item of status.items) {
    countsByService.set(item.service, (countsByService.get(item.service) ?? 0) + 1);
  }
  status.returnedCount = status.items.length;
  for (const entry of status.serviceCounts) {
    entry.returnedCount = countsByService.get(entry.service) ?? 0;
  }
}

async function executeRoadListMode(
  input: ValidatedAutobahnInput,
  ctx: ToolContext,
): Promise<CallToolResult> {
  const response = await ctx.http.fetchJson(`${AUTOBAHN_API_BASE_URL}/`, {
    schema: autobahnRoadsResponseSchema,
    ttlSeconds: AUTOBAHN_ROADS_TTL_SECONDS,
  });

  const allRoads = normalizeRoadList(response.data.roads);
  const needle = input.query?.toLowerCase();
  const roads =
    needle === undefined
      ? allRoads
      : allRoads.filter((road) => road.toLowerCase().includes(needle));

  return formatToolResult({
    source: AUTOBAHN_SOURCE,
    retrievedAt: response.retrievedAt,
    cached: response.cached,
    maxResponseChars: ctx.config.maxResponseChars,
    data: {
      mode: "roads",
      ...(input.query !== undefined ? { query: input.query } : {}),
      totalCount: roads.length,
      returnedCount: roads.length,
      roads,
    },
  });
}

async function executeStatusMode(
  roadId: string,
  input: ValidatedAutobahnInput,
  ctx: ToolContext,
): Promise<CallToolResult> {
  const requestedServices = [...new Set(input.services)];

  const settled = await Promise.allSettled(
    requestedServices.map(async (service) => {
      const descriptor = SERVICE_DESCRIPTORS[service];
      const url = `${AUTOBAHN_API_BASE_URL}/${encodeURIComponent(roadId)}/services/${descriptor.upstreamSegment}`;
      const response = await ctx.http.fetchJson(url, {
        schema: descriptor.schema,
        ttlSeconds: descriptor.ttlSeconds,
      });
      return { service, response };
    }),
  );

  const serviceBuckets: NormalizedAutobahnItem[][] = [];
  const serviceCounts: AutobahnServiceCount[] = [];
  const degradedServices: DegradedAutobahnService[] = [];
  const rejectedErrors: unknown[] = [];
  let totalCount = 0;
  let successCount = 0;
  let allCached = true;
  let latestRetrievedAt = "";

  for (const [index, outcome] of settled.entries()) {
    const service = requestedServices[index]!;
    if (outcome.status === "rejected") {
      allCached = false;
      rejectedErrors.push(outcome.reason);
      const classified = classifyToolError(outcome.reason);
      degradedServices.push({ service, code: classified.code, message: classified.message });
      continue;
    }

    successCount += 1;
    const { response } = outcome.value;
    if (!response.cached) {
      allCached = false;
    }
    latestRetrievedAt = latestIsoTimestamp(latestRetrievedAt, response.retrievedAt);

    const normalized = response.data.map((raw, itemIndex) =>
      normalizeAutobahnItem(raw, service, itemIndex),
    );
    const ranked = filterAndRankAutobahnItems(normalized, input.query, input.limitPerService);
    totalCount += ranked.totalCount;
    serviceCounts.push({
      service,
      totalCount: ranked.totalCount,
      returnedCount: ranked.returnedCount,
    });
    serviceBuckets.push(ranked.items);
  }

  if (successCount === 0) {
    const clientError = rejectedErrors.find(
      (err): err is UpstreamHttpError =>
        err instanceof UpstreamHttpError && (err.status === 400 || err.status === 404),
    );
    if (clientError !== undefined) {
      return formatToolError(clientError, {
        source: AUTOBAHN_SOURCE,
        maxResponseChars: ctx.config.maxResponseChars,
        hint: `Unknown or unavailable roadId "${roadId}". Omit roadId to list all valid German Autobahn IDs (e.g. 'A1', 'A3', 'A9').`,
      });
    }
    throw rejectedErrors[0];
  }

  const items = interleaveServiceBuckets(serviceBuckets);

  return formatToolResult({
    source: AUTOBAHN_SOURCE,
    retrievedAt: latestRetrievedAt || new Date().toISOString(),
    cached: allCached,
    maxResponseChars: ctx.config.maxResponseChars,
    onTruncate: reconcileTruncatedStatusCounts,
    data: {
      mode: "status",
      roadId,
      services: requestedServices,
      ...(input.query !== undefined ? { query: input.query } : {}),
      limitPerService: input.limitPerService,
      serviceCounts,
      totalCount,
      returnedCount: items.length,
      degradedServices,
      items,
    },
  });
}

export const autobahnStatusTool = defineTool({
  name: "de_autobahn_status",
  pack: "mobility",
  title: "German Autobahn Motorway Status",
  description:
    "List valid German Autobahn IDs or query live motorway closures, traffic warnings, roadworks, webcams, truck parking, and EV charging stations from Die Autobahn GmbH (verkehr.autobahn.de).",
  source: AUTOBAHN_SOURCE,
  inputSchema: autobahnInputShape,
  validateInput: validatedAutobahnInputSchema,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input, ctx) {
    return input.roadId === undefined
      ? executeRoadListMode(input, ctx)
      : executeStatusMode(input.roadId, input, ctx);
  },
});
