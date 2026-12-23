import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { PackName } from "../core/config.js";
import type { KeyedToolAvailability, RegistrationSummary } from "../core/registry.js";

export type PromptArgsShape = Record<string, z.ZodTypeAny>;

export type InferPromptArgs<TShape extends PromptArgsShape> = {
  [K in keyof TShape]: z.output<TShape[K]>;
};

export interface PromptRenderContext {
  readonly registeredTools: ReadonlySet<string>;
  readonly availableWithKey: ReadonlyMap<string, KeyedToolAvailability>;
}

export const KEYED_AVAILABILITY_NOTE_HEADING =
  "Optional keyed tools (currently unavailable — do NOT call):";

export interface OptionalKeyedToolStepSpec {
  readonly tool: string;
  readonly summary: string;
  readonly step: string;
}

export interface ResolvedKeyedToolSteps {
  readonly steps: readonly string[];
  readonly noteLines: readonly string[];
}

export interface BuiltInPromptConfig<TShape extends PromptArgsShape = PromptArgsShape> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredPacks: readonly PackName[];
  readonly requiredTools: readonly string[];
  readonly argsSchema: TShape;
  build(args: InferPromptArgs<TShape>, ctx: PromptRenderContext): GetPromptResult;
}

export interface BuiltInPromptDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredPacks: readonly PackName[];
  readonly requiredTools: readonly string[];
  build(rawArgs: Record<string, unknown>, ctx: PromptRenderContext): GetPromptResult;
  register(server: McpServer, ctx: PromptRenderContext): void;
}

export interface BuiltInPromptRegistrationPlan {
  readonly promptsToRegister: readonly BuiltInPromptDefinition[];
  readonly renderContext: PromptRenderContext;
}

export function buildUserPromptResult(
  description: string,
  lines: readonly string[],
): GetPromptResult {
  return {
    description,
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: lines.join("\n"),
        },
      },
    ],
  };
}

export function definePrompt<TShape extends PromptArgsShape>(
  definition: BuiltInPromptConfig<TShape>,
): BuiltInPromptDefinition {
  const argsObjectSchema = z.object(definition.argsSchema);

  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    requiredPacks: definition.requiredPacks,
    requiredTools: definition.requiredTools,
    build(rawArgs, ctx) {
      const parsed = argsObjectSchema.parse(rawArgs);
      return definition.build(parsed, ctx);
    },
    register(server, ctx) {
      server.registerPrompt<PromptArgsShape>(
        definition.name,
        {
          title: definition.title,
          description: definition.description,
          argsSchema: definition.argsSchema,
        },
        (args) => definition.build(args as InferPromptArgs<TShape>, ctx),
      );
    },
  };
}

export function resolveKeyedToolSteps(
  ctx: PromptRenderContext,
  specs: readonly OptionalKeyedToolStepSpec[],
): ResolvedKeyedToolSteps {
  const steps: string[] = [];
  const lockedLines: string[] = [];

  for (const spec of specs) {
    if (ctx.registeredTools.has(spec.tool)) {
      steps.push(spec.step);
      continue;
    }
    const availability = ctx.availableWithKey.get(spec.tool);
    if (availability === undefined) {
      continue;
    }
    lockedLines.push(
      `- ${availability.tool} (${spec.summary}): currently locked — do NOT call ${availability.tool}. Unlock via HTTP header ${availability.headerName} or environment variable ${availability.envVar}.`,
    );
  }

  const noteLines =
    lockedLines.length === 0 ? [] : ["", KEYED_AVAILABILITY_NOTE_HEADING, ...lockedLines];

  return { steps, noteLines };
}

export function createPromptRenderContext(
  summary: Pick<RegistrationSummary, "registeredTools" | "availableWithKey">,
): PromptRenderContext {
  const availableWithKey = new Map<string, KeyedToolAvailability>();
  for (const item of summary.availableWithKey) {
    availableWithKey.set(item.tool, { ...item });
  }
  return {
    registeredTools: new Set<string>(summary.registeredTools),
    availableWithKey,
  };
}

export function planPrompts(
  prompts: readonly BuiltInPromptDefinition[],
  summary: RegistrationSummary,
): BuiltInPromptRegistrationPlan {
  const activePacks = new Set<PackName>(summary.activePacks);
  const renderContext = createPromptRenderContext(summary);
  const promptsToRegister = prompts.filter(
    (prompt) =>
      prompt.requiredPacks.every((pack) => activePacks.has(pack)) &&
      prompt.requiredTools.every((tool) => renderContext.registeredTools.has(tool)),
  );

  return {
    promptsToRegister,
    renderContext,
  };
}

export function registerPrompts(
  server: McpServer,
  prompts: readonly BuiltInPromptDefinition[],
  summary: RegistrationSummary,
): string[] {
  const plan = planPrompts(prompts, summary);
  for (const prompt of plan.promptsToRegister) {
    prompt.register(server, plan.renderContext);
  }
  return plan.promptsToRegister.map((prompt) => prompt.name);
}
