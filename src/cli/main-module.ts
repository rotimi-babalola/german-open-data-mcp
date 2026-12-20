import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION_CANDIDATES = ["", ".js", ".mjs", ".cjs", ".ts"] as const;

function tryRealpath(filePath: string): string | null {
  try {
    return realpathSync(filePath);
  } catch {
    return null;
  }
}

export function isMainModule(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) {
    return false;
  }

  const modulePath = fileURLToPath(moduleUrl);
  const realModulePath = tryRealpath(modulePath) ?? resolve(modulePath);
  const resolvedArgv = resolve(argv1);

  for (const ext of EXTENSION_CANDIDATES) {
    if (tryRealpath(`${resolvedArgv}${ext}`) === realModulePath) {
      return true;
    }
  }

  return false;
}
