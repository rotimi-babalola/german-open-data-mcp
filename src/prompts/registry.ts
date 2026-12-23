import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { PackName } from "../core/config.js";
import type { RegistrationSummary } from "../core/registry.js";

export type PromptArgsShape = Record<string, z.ZodTypeAny>;

export type InferPromptArgs<TShape extends PromptArgsShape> = {
  [K in keyof TShape]: z.output<TShape[K]>;
};

export interface PromptRenderContext {
  readonly registeredTools: ReadonlySet<string>;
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
  const argsSchema: PromptArgsShape = definition.argsSchema;
  const argsObjectSchema = z.object(definition.argsSchema);

  const build = (rawArgs: Record<string, unknown>, ctx: PromptRenderContext): GetPromptResult => {
    const parsed = argsObjectSchema.parse(rawArgs);
    return definition.build(parsed, ctx);
  };

  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    requiredPacks: definition.requiredPacks,
    requiredTools: definition.requiredTools,
    build,
    register(server, ctx) {
      server.registerPrompt(
        definition.name,
        {
          title: definition.title,
          description: definition.description,
          argsSchema,
        },
        (args) => build(args, ctx),
      );
    },
  };
}

export function createPromptRenderContext(
  summary: Pick<RegistrationSummary, "registeredTools">,
): PromptRenderContext {
  return {
    registeredTools: new Set<string>(summary.registeredTools),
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
