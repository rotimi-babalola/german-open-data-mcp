import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "tsup";
import type { TestProject } from "vitest/node";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TSUP_CONFIG_PATH = resolve(REPO_ROOT, "tsup.config.ts");

async function buildCli(): Promise<void> {
  await build({
    config: TSUP_CONFIG_PATH,
    silent: true,
  });
}

/**
 * Vitest globalSetup for the `integration` project: builds `dist/cli.js` once
 * in the main process before workers spawn and rebuilds before watch-mode reruns.
 */
export async function setup(project: TestProject): Promise<void> {
  await buildCli();

  project.onTestsRerun(async (specs) => {
    if (specs.some((spec) => spec.project.name === project.name)) {
      await buildCli();
    }
  });
}
