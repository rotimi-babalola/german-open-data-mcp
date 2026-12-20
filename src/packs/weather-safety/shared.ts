import { z } from "zod";
import type { FetchResult } from "../../core/http.js";
import { compareCodeUnits, latestIsoTimestamp } from "../../core/text.js";

export { compareCodeUnits, latestIsoTimestamp };

export interface FeedFetchSuccess<TFeed, TData> {
  feed: TFeed;
  data: TData;
  cached: boolean;
  retrievedAt: string;
}

export interface FeedFetchFailure<TFeed> {
  feed: TFeed;
  reason: unknown;
}

export interface SettledFeedFetches<TFeed, TData> {
  successes: Array<FeedFetchSuccess<TFeed, TData>>;
  failures: Array<FeedFetchFailure<TFeed>>;
  allCached: boolean;
  latestRetrievedAt: string;
}

export async function settleFeedFetches<TFeed, TData>(
  feeds: readonly TFeed[],
  fetchFeed: (feed: TFeed) => Promise<FetchResult<TData>>,
): Promise<SettledFeedFetches<TFeed, TData>> {
  const outcomes = await Promise.allSettled(feeds.map((feed) => fetchFeed(feed)));
  const successes: Array<FeedFetchSuccess<TFeed, TData>> = [];
  const failures: Array<FeedFetchFailure<TFeed>> = [];
  let firstError: unknown;
  let allCached = true;
  let latestRetrievedAt = "";

  for (const [index, outcome] of outcomes.entries()) {
    const feed = feeds[index];
    if (feed === undefined) {
      continue;
    }
    if (outcome.status === "rejected") {
      allCached = false;
      if (firstError === undefined) {
        firstError = outcome.reason;
      }
      failures.push({ feed, reason: outcome.reason });
      continue;
    }

    const { data, cached, retrievedAt } = outcome.value;
    if (!cached) {
      allCached = false;
    }
    latestRetrievedAt = latestIsoTimestamp(latestRetrievedAt, retrievedAt);
    successes.push({ feed, data, cached, retrievedAt });
  }

  if (successes.length === 0) {
    throw firstError;
  }

  return {
    successes,
    failures,
    allCached,
    latestRetrievedAt,
  };
}

export const nullableString = z.string().nullish();
export const nullableFiniteNumber = z.number().finite().nullish();

export function trimNonEmpty(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function firstText(...values: Array<string | null | undefined>): string | undefined {
  for (const value of values) {
    const clean = trimNonEmpty(value);
    if (clean !== undefined) {
      return clean;
    }
  }
  return undefined;
}

export function firstNumber(...values: Array<number | null | undefined>): number | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

export function compareIsoTimestamps(
  a: string | null | undefined,
  b: string | null | undefined,
  order: "asc" | "desc",
): number {
  const hasA = a !== undefined && a !== null && a.length > 0;
  const hasB = b !== undefined && b !== null && b.length > 0;
  if (!hasA && !hasB) {
    return 0;
  }
  if (!hasA) {
    return 1;
  }
  if (!hasB) {
    return -1;
  }
  if (a === b) {
    return 0;
  }
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (Number.isFinite(msA) && Number.isFinite(msB) && msA !== msB) {
    return order === "asc" ? msA - msB : msB - msA;
  }
  return order === "asc" ? compareCodeUnits(a, b) : compareCodeUnits(b, a);
}

export function normalizeUnixTimestamp(raw: number | string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) {
      return null;
    }
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d{9,}$/.test(trimmed)) {
    return normalizeUnixTimestamp(Number(trimmed));
  }
  const parsedMs = Date.parse(trimmed);
  return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : null;
}

export function matchesCaseInsensitive(
  needle: string | undefined,
  ...candidates: Array<string | null | undefined>
): boolean {
  if (needle === undefined) {
    return true;
  }
  const lowerNeedle = needle.toLowerCase();
  return candidates.some((candidate) => {
    const clean = trimNonEmpty(candidate);
    return clean !== undefined && clean.toLowerCase().includes(lowerNeedle);
  });
}

export function omitUndefined<T extends object>(record: T): T {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result as T;
}
