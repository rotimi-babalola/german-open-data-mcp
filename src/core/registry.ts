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
import { collectErrorMessages } from "./errors.js";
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

export type ToolInputShape = Record<string, z.ZodTypeAny>;

export type InferToolInput<TShape extends ToolInputShape> = z.output<z.ZodObject<TShape>>;

export interface ToolDefinition<
  TShape extends ToolInputShape = ToolInputShape,
  TValidated = InferToolInput<TShape>,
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
  execute(input: TValidated, ctx: ToolContext): Promise<CallToolResult>;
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

export function defineTool<TShape extends ToolInputShape, TValidated>(
  definition: ToolDefinition<TShape, TValidated> & {
    readonly validateInput: z.ZodType<TValidated, z.ZodTypeDef, unknown>;
  },
): AnyToolDefinition;
export function defineTool<TShape extends ToolInputShape>(
  definition: ToolDefinition<TShape, InferToolInput<TShape>> & {
    readonly validateInput?: undefined;
  },
): AnyToolDefinition;
export function defineTool<TShape extends ToolInputShape, TValidated = InferToolInput<TShape>>(
  definition: ToolDefinition<TShape, TValidated>,
): AnyToolDefinition {
  const validator =
    definition.validateInput ??
    (z.object(definition.inputSchema) as unknown as z.ZodType<TValidated, z.ZodTypeDef, unknown>);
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
      return definition.execute(parsed.data, ctx);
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

export interface RegisterToolPacksOptions {
  logger?: Logger;
  http?: HttpClient;
}

export function collectActiveSecrets(keys: ApiKeysConfig): string[] {
  return Object.values(keys).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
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

  const activePacks: PackName[] = [];
  const skippedPacks: PackName[] = [];
  const registeredTools: string[] = [];
  const availableWithKey: KeyedToolAvailability[] = [];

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
    activePacks,
    skippedPacks,
    registeredTools,
    availableWithKey,
  };
}
