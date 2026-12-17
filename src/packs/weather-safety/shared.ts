import { z } from "zod";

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

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

export function latestIsoTimestamp(...timestamps: Array<string | undefined>): string {
  let latest = "";
  for (const ts of timestamps) {
    if (ts !== undefined && ts > latest) {
      latest = ts;
    }
  }
  return latest;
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
