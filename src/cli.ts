import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export async function main(): Promise<void> {
  // Bootstrap placeholder; full CLI transport wiring lands in server-cli.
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
