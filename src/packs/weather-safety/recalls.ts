import { z } from "zod";
import { classifyToolError, formatToolResult } from "../../core/format.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  defineTool,
  type InferToolInput,
} from "../../core/registry.js";
import { BundeslandCode } from "../geo-calendar/index.js";
import {
  RECALLS_ENDPOINT_URL,
  RECALLS_SOURCE,
  RECALLS_TTL_SECONDS,
  RECALL_CATEGORIES,
  buildRecallFeedUrl,
  compareRecalls,
  createRecallsRssSchema,
  recallDedupeKey,
  selectRecallFeeds,
  type NormalizedFoodRecall,
  type NormalizedRecallCategory,
  type RecallCategoryFilter,
  type RecallUpstreamFeedType,
} from "./recalls-normalize.js";
import { matchesCaseInsensitive, omitUndefined, settleFeedFetches } from "./shared.js";

export {
  RECALLS_ENDPOINT_URL,
  RECALLS_SOURCE,
  RECALLS_TTL_SECONDS,
  RECALL_CATEGORIES,
  buildRecallFeedUrl,
  type NormalizedFoodRecall,
  type NormalizedRecallCategory,
  type RecallCategoryFilter,
  type RecallUpstreamFeedType,
};

export interface FailedRecallFeed {
  feed: RecallUpstreamFeedType;
  code: string;
  message: string;
}

const RSS_ACCEPT_HEADER = "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8";

const recallsInputShape = {
  category: z
    .enum(RECALL_CATEGORIES)
    .default("all")
    .describe(
      "Recall category filter: 'food', 'cosmetics', 'consumer_products', or 'all' (default 'all')",
    ),
  state: BundeslandCode.optional().describe(
    "Optional 2-letter German federal state code (BundeslandCode, e.g. 'BY', 'NW', 'BE')",
  ),
  query: z
    .string()
    .trim()
    .min(1, "query must not be empty.")
    .optional()
    .describe("Optional case-insensitive keyword filter matching title, reason, or manufacturer"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(15)
    .describe("Maximum number of recalls to return (1–50, default 15)"),
};

type RecallsInput = InferToolInput<typeof recallsInputShape>;

function reconcileTruncatedRecallsCount(data: unknown): void {
  if (data === null || typeof data !== "object") {
    return;
  }
  const record = data as Record<string, unknown>;
  if (Array.isArray(record["recalls"])) {
    record["count"] = record["recalls"].length;
  }
}

export const foodRecallsTool = defineTool({
  name: "de_food_recalls",
  pack: "weather",
  title: "German Food & Consumer Product Recalls",
  description:
    "Fetch official German food, cosmetics, and consumer product recalls from lebensmittelwarnung.de with optional category, federal state (Bundesland), and keyword filters.",
  source: RECALLS_SOURCE,
  inputSchema: recallsInputShape,
  annotations: READ_ONLY_TOOL_ANNOTATIONS,
  async execute(input: RecallsInput, ctx) {
    const feeds = selectRecallFeeds(input.category);

    const { successes, failures, allCached, latestRetrievedAt } = await settleFeedFetches(
      feeds,
      (feed) =>
        ctx.http.fetchText(buildRecallFeedUrl(feed.type), {
          headers: { Accept: RSS_ACCEPT_HEADER },
          schema: createRecallsRssSchema(feed.category),
          ttlSeconds: RECALLS_TTL_SECONDS,
        }),
    );

    const failedFeeds: FailedRecallFeed[] = failures.map(({ feed, reason }) => {
      const classified = classifyToolError(reason);
      ctx.logger.warn("Food recalls sub-feed failed; continuing with remaining feeds", {
        feed: feed.type,
        code: classified.code,
        message: classified.message,
      });
      return {
        feed: feed.type,
        code: classified.code,
        message: classified.message,
      };
    });

    const deduped = new Map<string, NormalizedFoodRecall>();
    for (const { data: items } of successes) {
      for (const item of items) {
        const key = recallDedupeKey(item);
        if (!deduped.has(key)) {
          deduped.set(key, item);
        }
      }
    }

    const filtered: NormalizedFoodRecall[] = [];
    for (const item of deduped.values()) {
      if (input.state !== undefined && !item.affectedStates.includes(input.state)) {
        continue;
      }
      if (!matchesCaseInsensitive(input.query, item.title, item.reason, item.manufacturer)) {
        continue;
      }
      filtered.push(item);
    }

    filtered.sort(compareRecalls);
    const limited = filtered.slice(0, input.limit);

    const filters = omitUndefined({
      category: input.category,
      state: input.state,
      query: input.query,
    });

    return formatToolResult({
      source: RECALLS_SOURCE,
      retrievedAt: latestRetrievedAt || new Date().toISOString(),
      cached: allCached,
      maxResponseChars: ctx.config.maxResponseChars,
      onTruncate: reconcileTruncatedRecallsCount,
      data: {
        filters,
        count: limited.length,
        totalMatched: filtered.length,
        ...(failedFeeds.length > 0 ? { failedFeeds } : {}),
        recalls: limited,
      },
    });
  },
});
