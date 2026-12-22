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

export const DispatchInputSchema = z
  .object({
    description: z.string().min(1).optional(),
    required: z.boolean().optional(),
    default: z.string().optional(),
    type: z.enum(["string", "boolean", "choice", "environment"]).optional(),
  })
  .strict();

export const DeployWorkflowSchema = z
  .object({
    name: z.string().min(1),
    on: z
      .object({
        push: z.object({ branches: z.array(z.string()).min(1) }),
        workflow_dispatch: z
          .object({
            inputs: z.record(DispatchInputSchema).optional(),
          })
          .strict(),
      })
      .strict(),
    permissions: z.record(z.string()),
    concurrency: z
      .object({
        group: z.string().min(1),
        "cancel-in-progress": z.boolean(),
      })
      .strict(),
    jobs: z
      .object({
        quality: ReusableCallerJobSchema,
        deploy: WorkflowJobSchema,
      })
      .strict(),
  })
  .strict();

export const PackageManifestSchema = z.object({
  engines: z.record(z.string()).optional(),
  bin: z.record(z.string()).optional(),
  scripts: z.record(z.string()),
});

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export type WorkflowJob = z.infer<typeof WorkflowJobSchema>;
export type DeployWorkflow = z.infer<typeof DeployWorkflowSchema>;

export function normalizeNeeds(needs: string | string[] | undefined): string[] {
  if (needs === undefined) return [];
  return Array.isArray(needs) ? needs : [needs];
}

export function extractNpmRunScripts(command: string): string[] {
  return Array.from(command.matchAll(/\bnpm\s+run\s+([A-Za-z0-9:_-]+)/g), (m) => m[1] ?? "").filter(
    Boolean,
  );
}

export function extractActionMajorVersion(uses: string | undefined): number {
  const match = uses?.match(/@v(\d+)(?:\.\d+)*$/);
  return match?.[1] ? Number(match[1]) : Number.NaN;
}
