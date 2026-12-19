import { z } from "zod";
import { UpstreamHttpError } from "../../core/errors.js";

export const ABGEORDNETENWATCH_RESOURCES = ["politicians", "polls", "committees"] as const;
export type AbgeordnetenwatchResource = (typeof ABGEORDNETENWATCH_RESOURCES)[number];

const SOFT_HYPHEN_REGEX = /\u00ad/g;
const BAD_PARAM_MESSAGE_REGEX =
  /\bnot\s+valid\b|\binvalid\b|\bunknown\s+param|\bno\s+related\s+data\b|\brelated\s+data\b|\bbad\s+request\b|\bparameter/i;
const NOT_FOUND_MESSAGE_REGEX =
  /\bnot\s+found\b|\bno\s+[a-z_ -]*entity(?:\s+with\s+id)?\b|\bdoes\s+not\s+exist\b|\bexistiert\s+nicht\b/i;

export function cleanAbgeordnetenwatchText(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const cleaned = raw.replace(SOFT_HYPHEN_REGEX, "").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

export function extractUniqueTopicLabels(
  rawTopics: ReadonlyArray<{ label?: string | null } | null | undefined> | null | undefined,
): string[] {
  const seenTopics = new Set<string>();
  const topics: string[] = [];
  for (const topic of rawTopics ?? []) {
    const label = cleanAbgeordnetenwatchText(topic?.label);
    if (label !== undefined && !seenTopics.has(label)) {
      seenTopics.add(label);
      topics.push(label);
    }
  }
  return topics;
}

function mapAbgeordnetenwatchErrorStatus(statusMessage: string | undefined): number {
  if (statusMessage !== undefined) {
    if (BAD_PARAM_MESSAGE_REGEX.test(statusMessage)) {
      return 400;
    }
    if (NOT_FOUND_MESSAGE_REGEX.test(statusMessage)) {
      return 404;
    }
  }
  return 502;
}

function buildAbgeordnetenwatchApiError(
  status: string,
  rawStatusMessage: string | null | undefined,
): UpstreamHttpError {
  const statusMessage = cleanAbgeordnetenwatchText(rawStatusMessage);
  const httpStatus = mapAbgeordnetenwatchErrorStatus(statusMessage);
  const message =
    statusMessage !== undefined
      ? `Abgeordnetenwatch API error (${status}): ${statusMessage}`
      : `Abgeordnetenwatch API returned non-ok status '${status}'.`;
  return new UpstreamHttpError(httpStatus, message);
}

const metaResultSchema = z.object({
  count: z.number().int().nonnegative().nullish(),
  total: z.number().int().nonnegative().nullish(),
  range_start: z.number().int().nonnegative().nullish(),
  range_end: z.number().int().nonnegative().nullish(),
  entity_id: z.union([z.string(), z.number()]).nullish(),
  entity_type: z.string().nullish(),
});

export const preprocessEmptyPhpArray = (value: unknown): unknown =>
  Array.isArray(value) && value.length === 0 ? {} : value;

const abgeordnetenwatchMetaSchema = z.object({
  status: z.string().trim().min(1),
  status_message: z.string().nullish(),
  result: z.preprocess(preprocessEmptyPhpArray, metaResultSchema.nullish()),
});

export type AbgeordnetenwatchMeta = z.infer<typeof abgeordnetenwatchMetaSchema>;

export function createAbgeordnetenwatchEnvelopeSchema<T>(
  dataSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
) {
  return z
    .object({
      meta: abgeordnetenwatchMetaSchema,
      data: z.unknown(),
    })
    .transform((envelope, ctx): { meta: AbgeordnetenwatchMeta; data: T } => {
      if (envelope.meta.status.toLowerCase() !== "ok") {
        throw buildAbgeordnetenwatchApiError(envelope.meta.status, envelope.meta.status_message);
      }

      const parsedData = dataSchema.safeParse(envelope.data);
      if (!parsedData.success) {
        for (const issue of parsedData.error.issues) {
          ctx.addIssue({
            ...issue,
            path: ["data", ...issue.path],
          });
        }
        return z.NEVER;
      }

      return {
        meta: envelope.meta,
        data: parsedData.data,
      };
    });
}

export const labeledRefSchema = z.object({
  id: z.number().int().nullish(),
  label: z.string().nullish(),
});

export function extractTotalAvailable(meta: AbgeordnetenwatchMeta): number | undefined {
  const total = meta.result?.total;
  return typeof total === "number" && Number.isInteger(total) && total >= 0 ? total : undefined;
}
