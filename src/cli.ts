import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SERVER_NAME = "german-open-data-mcp";
export const SERVER_VERSION = "0.1.0";

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  void argv;
}

function isDirectExecution(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }

  try {
    return realpathSync(entryArg) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
