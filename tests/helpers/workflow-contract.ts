import { z } from "zod";

export const WorkflowStepSchema = z
  .object({
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    uses: z.string().min(1).optional(),
    run: z.string().optional(),
    if: z.string().optional(),
    with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    env: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    "continue-on-error": z.boolean().optional(),
  })
  .strict();

export const ReusableCallerJobSchema = z
  .object({
    name: z.string().min(1).optional(),
    uses: z.string().min(1),
    if: z.string().optional(),
    needs: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    permissions: z.record(z.string()).optional(),
    with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    secrets: z.union([z.literal("inherit"), z.record(z.string())]).optional(),
  })
  .strict();

export const WorkflowJobSchema = z
  .object({
    name: z.string().min(1).optional(),
    if: z.string().optional(),
    needs: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    "runs-on": z.string().min(1),
    "timeout-minutes": z.number().int().positive().optional(),
    permissions: z.record(z.string()).optional(),
    strategy: z
      .object({
        "fail-fast": z.boolean().optional(),
        matrix: z.record(z.array(z.union([z.string(), z.number()]))),
      })
      .optional(),
    steps: z.array(WorkflowStepSchema).min(1),
  })
  .strict();

export const PackageManifestSchema = z.object({
  engines: z.record(z.string()).optional(),
  bin: z.record(z.string()).optional(),
  scripts: z.record(z.string()),
});

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export type WorkflowJob = z.infer<typeof WorkflowJobSchema>;

export function normalizeNeeds(needs: string | string[] | undefined): string[] {
  if (needs === undefined) return [];
  return Array.isArray(needs) ? needs : [needs];
}

export function extractNpmRunScripts(command: string): string[] {
  return Array.from(command.matchAll(/\bnpm\s+run\s+([A-Za-z0-9:_-]+)/g), (m) => m[1] ?? "").filter(
    Boolean,
  );
}
