import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  KEY_ENV_VARS,
  KEY_HEADERS,
  type ApiKeySlot,
  type ApiKeysConfig,
  type PackName,
  type ServerConfig,
} from "./config.js";
import { UpstreamHttpError, collectErrorMessages } from "./errors.js";
import { formatToolError } from "./format.js";
import { createHttpClient, type HttpClient } from "./http.js";
import { createStderrLogger, type Logger } from "./logger.js";
import { redactSecrets } from "./redact.js";

export type { HttpClient } from "./http.js";

export const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const satisfies ToolAnnotations;

export type ReadOnlyToolAnnotations = typeof READ_ONLY_TOOL_ANNOTATIONS;

export interface ToolContext {
  config: ServerConfig;
  logger: Logger;
  http: HttpClient;
}

export interface KeyedToolContext extends ToolContext {
  apiKey: string;
}

export type ToolContextFor<TKey extends ApiKeySlot | undefined> = TKey extends ApiKeySlot
  ? KeyedToolContext
  : ToolContext;

export type ToolInputShape = Record<string, z.ZodTypeAny>;

export type InferToolInput<TShape extends ToolInputShape> = z.output<z.ZodObject<TShape>>;

export interface ToolDefinition<
  TShape extends ToolInputShape = ToolInputShape,
  TValidated = InferToolInput<TShape>,
  TContext extends ToolContext = ToolContext,
> {
  readonly name: string;
  readonly pack: PackName;
  readonly title: string;
  readonly description: string;
  readonly source?: string;
  readonly inputSchema: TShape;
  readonly validateInput?: z.ZodType<TValidated, z.ZodTypeDef, unknown>;
  readonly annotations?: ReadOnlyToolAnnotations;
  readonly requiredKey?: ApiKeySlot;
  readonly docsUrl?: string;
  execute(input: TValidated, ctx: TContext): Promise<CallToolResult>;
}

export interface AnyToolDefinition {
  readonly name: string;
  readonly pack: PackName;
  readonly title: string;
  readonly description: string;
  readonly source?: string;
  readonly inputSchema: ToolInputShape;
  readonly annotations?: ReadOnlyToolAnnotations;
  readonly requiredKey?: ApiKeySlot;
  readonly docsUrl?: string;
  execute(input: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult>;
}

export function defineTool<
  TShape extends ToolInputShape,
  TValidated,
  TKey extends ApiKeySlot | undefined = undefined,
>(
  definition: ToolDefinition<TShape, TValidated, ToolContextFor<TKey>> & {
    readonly validateInput: z.ZodType<TValidated, z.ZodTypeDef, unknown>;
    readonly requiredKey?: TKey;
  },
): AnyToolDefinition;
export function defineTool<
  TShape extends ToolInputShape,
  TKey extends ApiKeySlot | undefined = undefined,
>(
  definition: ToolDefinition<TShape, InferToolInput<TShape>, ToolContextFor<TKey>> & {
    readonly validateInput?: undefined;
    readonly requiredKey?: TKey;
  },
): AnyToolDefinition;
export function defineTool<
  TShape extends ToolInputShape,
  TValidated = InferToolInput<TShape>,
  TKey extends ApiKeySlot | undefined = undefined,
>(definition: ToolDefinition<TShape, TValidated, ToolContextFor<TKey>>): AnyToolDefinition {
  const validator =
    definition.validateInput ??
    (z.object(definition.inputSchema) as unknown as z.ZodType<TValidated, z.ZodTypeDef, unknown>);
  const executeImpl = definition.execute as (
    input: TValidated,
    ctx: ToolContext | KeyedToolContext,
  ) => Promise<CallToolResult>;
  return {
    name: definition.name,
    pack: definition.pack,
    title: definition.title,
    description: definition.description,
    inputSchema: definition.inputSchema,
    ...(definition.source !== undefined ? { source: definition.source } : {}),
    ...(definition.annotations !== undefined ? { annotations: definition.annotations } : {}),
    ...(definition.requiredKey !== undefined ? { requiredKey: definition.requiredKey } : {}),
    ...(definition.docsUrl !== undefined ? { docsUrl: definition.docsUrl } : {}),
    async execute(rawInput, ctx) {
      const parsed = validator.safeParse(rawInput);
      if (!parsed.success) {
        return formatToolError(parsed.error, {
          context: "input",
          ...(definition.source !== undefined ? { source: definition.source } : {}),
          maxResponseChars: ctx.config.maxResponseChars,
        });
      }
      if (definition.requiredKey !== undefined) {
        const apiKey = ctx.config.keys[definition.requiredKey]?.trim();
        if (!apiKey) {
          const header = KEY_HEADERS[definition.requiredKey];
          const envVar = KEY_ENV_VARS[definition.requiredKey];
          const hint = definition.docsUrl
            ? `Obtain an API key at ${definition.docsUrl} and pass it via ${header} (HTTP header) or ${envVar} (env var).`
            : `Provide an API key via ${header} (HTTP header) or ${envVar} (env var).`;
          return formatToolError(
            new UpstreamHttpError(
              401,
              `API key is required for ${definition.name}. Provide it via HTTP header ${header} or environment variable ${envVar}.`,
            ),
            {
              ...(definition.source !== undefined ? { source: definition.source } : {}),
              hint,
              maxResponseChars: ctx.config.maxResponseChars,
            },
          );
        }
        return executeImpl(parsed.data, { ...ctx, apiKey });
      }
      return executeImpl(parsed.data, ctx);
    },
  };
}

export interface ToolPack {
  readonly id: PackName;
  readonly description: string;
  readonly tools: readonly AnyToolDefinition[];
}

export interface KeyedToolAvailability {
  tool: string;
  envVar: string;
  headerName: string;
  docsUrl: string;
}

export interface RegistrationSummary {
  activePacks: PackName[];
  skippedPacks: PackName[];
  registeredTools: string[];
  availableWithKey: KeyedToolAvailability[];
}

export interface ToolPackRegistrationPlan {
  toolsToRegister: AnyToolDefinition[];
  summary: RegistrationSummary;
}

export interface RegisterToolPacksOptions {
  logger?: Logger;
  http?: HttpClient;
}

export function collectActiveSecrets(keys: ApiKeysConfig): string[] {
  return Object.values(keys).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

export function planToolPackRegistration(
  packs: readonly ToolPack[],
  config: ServerConfig,
): ToolPackRegistrationPlan {
  const activePacks: PackName[] = [];
  const skippedPacks: PackName[] = [];
  const registeredTools: string[] = [];
  const availableWithKey: KeyedToolAvailability[] = [];
  const toolsToRegister: AnyToolDefinition[] = [];

  for (const pack of packs) {
    if (!config.enabledPacks.has(pack.id)) {
      skippedPacks.push(pack.id);
      continue;
    }

    let packRegisteredCount = 0;

    for (const tool of pack.tools) {
      const keySlot = tool.requiredKey;
      if (keySlot !== undefined) {
        if (!config.enabledPacks.has("keyed")) {
          continue;
        }
        const resolvedKey = config.keys[keySlot];
        if (typeof resolvedKey !== "string" || resolvedKey.trim().length === 0) {
          availableWithKey.push({
            tool: tool.name,
            envVar: KEY_ENV_VARS[keySlot],
            headerName: KEY_HEADERS[keySlot],
            docsUrl: tool.docsUrl ?? "",
          });
          continue;
        }
      }

      toolsToRegister.push(tool);
      registeredTools.push(tool.name);
      packRegisteredCount += 1;
    }

    if (packRegisteredCount > 0) {
      activePacks.push(pack.id);
    } else {
      skippedPacks.push(pack.id);
    }
  }

  return {
    toolsToRegister,
    summary: {
      activePacks,
      skippedPacks,
      registeredTools,
      availableWithKey,
    },
  };
}

export function registerToolPacks(
  server: McpServer,
  packs: readonly ToolPack[],
  config: ServerConfig,
  options: RegisterToolPacksOptions = {},
): RegistrationSummary {
  const activeSecrets = collectActiveSecrets(config.keys);
  const logger = options.logger ?? createStderrLogger({ secrets: activeSecrets });
  const http =
    options.http ??
    createHttpClient({
      requestTimeoutMs: config.requestTimeoutMs,
      logger,
      secrets: activeSecrets,
    });
  const ctx: ToolContext = {
    config,
    logger,
    http,
  };

  const plan = planToolPackRegistration(packs, config);

  for (const tool of plan.toolsToRegister) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { ...READ_ONLY_TOOL_ANNOTATIONS },
      },
      async (args) => {
        try {
          return await tool.execute(args as Record<string, unknown>, ctx);
        } catch (error: unknown) {
          const safeError = redactSecrets(collectErrorMessages(error), activeSecrets);
          logger.error(`Tool "${tool.name}" failed`, { error: safeError });
          return formatToolError(error, {
            ...(tool.source !== undefined ? { source: tool.source } : {}),
            secrets: activeSecrets,
            maxResponseChars: config.maxResponseChars,
          });
        }
      },
    );
  }

  return plan.summary;
}
