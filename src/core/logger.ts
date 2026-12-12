import { redactSecrets, serializeRedactedJson } from "./redact.js";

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

export function createStderrLogger(options: CreateStderrLoggerOptions = {}): Logger {
  const { secrets } = options;

  const write = (level: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    const cleanMessage = redactSecrets(message, secrets);
    const prefix = `[german-open-data-mcp:${level}]`;
    if (meta !== undefined && Object.keys(meta).length > 0) {
      console.error(`${prefix} ${cleanMessage} ${serializeRedactedJson(meta, secrets)}`);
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
