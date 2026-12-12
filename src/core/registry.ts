import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import {
  KEY_ENV_VARS,
  KEY_HEADERS,
  KEY_SLOTS,
  type ApiKeySlot,
  type ApiKeysConfig,
  type PackName,
  type ServerConfig,
} from "./config.js";
import { formatToolError, redactSecrets } from "./format.js";

export const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const satisfies ToolAnnotations;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface CreateStderrLoggerOptions {
  secrets?: readonly string[];
}

function safeSerializeMeta(meta: Record<string, unknown>, secrets?: readonly string[]): string {
  try {
    return redactSecrets(JSON.stringify(meta), secrets);
  } catch {
    return redactSecrets(String(meta), secrets);
  }
}

export function createStderrLogger(options: CreateStderrLoggerOptions = {}): Logger {
  const { secrets } = options;

  const write = (level: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    const cleanMessage = redactSecrets(message, secrets);
    const prefix = `[german-open-data-mcp:${level}]`;
    if (meta !== undefined && Object.keys(meta).length > 0) {
      console.error(`${prefix} ${cleanMessage} ${safeSerializeMeta(meta, secrets)}`);
      return;
    }
    console.error(`${prefix} ${cleanMessage}`);
  };

  return {
    debug: (message, meta) => write("debug", message, meta),
    info: (message, meta) => write("info", message, meta),
    warn: (message, meta) => write("warn", message, meta),
    error: (message, meta) => write("error", message, meta),
  };
}

export interface ToolContext {
  config: ServerConfig;
  logger: Logger;
  http?: unknown;
}

export type ToolInputShape = Record<string, z.ZodTypeAny>;

export interface ToolDefinition<TInput = Record<string, unknown>> {
  name: string;
  pack: PackName;
  title: string;
  description: string;
  inputSchema: ToolInputShape;
  annotations?: ToolAnnotations;
  requiresKeyEnv?: string;
  requiresKeyHeader?: string;
  docsUrl?: string;
  execute(input: TInput, ctx: ToolContext): Promise<CallToolResult>;
}

export interface ToolPack {
  id: PackName;
  description: string;
  tools: readonly ToolDefinition[];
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
  http?: unknown;
}

const ENV_TO_KEY_SLOT = new Map<string, ApiKeySlot>(
  KEY_SLOTS.map((slot) => [KEY_ENV_VARS[slot], slot]),
);

const HEADER_TO_KEY_SLOT = new Map<string, ApiKeySlot>(
  KEY_SLOTS.map((slot) => [KEY_HEADERS[slot].toLowerCase(), slot]),
);

function collectActiveSecrets(keys: ApiKeysConfig): string[] {
  return Object.values(keys).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

function isKeyedTool(tool: ToolDefinition): boolean {
  return (
    tool.pack === "keyed" ||
    tool.requiresKeyEnv !== undefined ||
    tool.requiresKeyHeader !== undefined
  );
}

function resolveKeyForTool(tool: ToolDefinition, keys: ApiKeysConfig): string | undefined {
  if (tool.requiresKeyEnv !== undefined) {
    const slot = ENV_TO_KEY_SLOT.get(tool.requiresKeyEnv);
    if (slot !== undefined) {
      return keys[slot];
    }
  }
  if (tool.requiresKeyHeader !== undefined) {
    const slot = HEADER_TO_KEY_SLOT.get(tool.requiresKeyHeader.toLowerCase());
    if (slot !== undefined) {
      return keys[slot];
    }
  }
  return undefined;
}

export function registerToolPacks(
  server: McpServer,
  packs: readonly ToolPack[],
  config: ServerConfig,
  options: RegisterToolPacksOptions = {},
): RegistrationSummary {
  const activeSecrets = collectActiveSecrets(config.keys);
  const logger = options.logger ?? createStderrLogger({ secrets: activeSecrets });
  const ctx: ToolContext = {
    config,
    logger,
    ...(options.http !== undefined ? { http: options.http } : {}),
  };

  const activePacks: PackName[] = [];
  const skippedPacks: PackName[] = [];
  const registeredTools: string[] = [];
  const availableWithKey: KeyedToolAvailability[] = [];

  for (const pack of packs) {
    const packEnabled = config.enabledPacks.has(pack.id);
    let packRegisteredCount = 0;

    for (const tool of pack.tools) {
      const keyed = isKeyedTool(tool);
      const resolvedKey = keyed ? resolveKeyForTool(tool, config.keys) : undefined;
      const hasValidKey = typeof resolvedKey === "string" && resolvedKey.trim().length > 0;

      if (keyed && !hasValidKey) {
        availableWithKey.push({
          tool: tool.name,
          envVar: tool.requiresKeyEnv ?? "",
          headerName: tool.requiresKeyHeader ?? "",
          docsUrl: tool.docsUrl ?? "",
        });
        continue;
      }

      if (!packEnabled) {
        continue;
      }

      if (keyed && !config.enabledPacks.has("keyed")) {
        continue;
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
            const safeError = redactSecrets(
              error instanceof Error ? error.message : String(error),
              activeSecrets,
            );
            logger.error(`Tool "${tool.name}" failed`, { error: safeError });
            return formatToolError(error, { secrets: activeSecrets });
          }
        },
      );

      registeredTools.push(tool.name);
      packRegisteredCount += 1;
    }

    if (packEnabled && packRegisteredCount > 0) {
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
