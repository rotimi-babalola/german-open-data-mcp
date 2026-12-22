import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_VERSION } from "../../src/core/http.js";
import {
  ReusableCallerJobSchema,
  WorkflowJobSchema,
  extractActionMajorVersion,
  normalizeNeeds,
  type WorkflowStep,
} from "../helpers/workflow-contract.js";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const releaseWorkflowPath = resolve(repoRoot, ".github/workflows/release-npm.yml");

const ReleaseWorkflowSchema = z
  .object({
    name: z.string().min(1),
    on: z
      .object({
        push: z.object({
          tags: z.array(z.string().min(1)).min(1),
        }),
      })
      .strict(),
    permissions: z.record(z.string()),
    concurrency: z
      .object({
        group: z.string().min(1),
        "cancel-in-progress": z.boolean(),
      })
      .strict(),
    jobs: z
      .object({
        quality: ReusableCallerJobSchema,
        publish: WorkflowJobSchema,
      })
      .strict(),
  })
  .strict();

type ReleaseWorkflow = z.infer<typeof ReleaseWorkflowSchema>;

function loadReleaseWorkflow(): { raw: string; doc: ReleaseWorkflow } {
  const raw = readFileSync(releaseWorkflowPath, "utf8");
  const doc = ReleaseWorkflowSchema.parse(parseWorkflowYaml(raw));
  return { raw, doc };
}

function requireVersionCheckStep(doc: ReleaseWorkflow): WorkflowStep & { run: string } {
  const step = doc.jobs.publish.steps.find(
    (candidate) =>
      candidate.env?.RELEASE_TAG === "${{ github.ref_name }}" && typeof candidate.run === "string",
  );
  if (!step || typeof step.run !== "string") {
    throw new Error("Expected release workflow to define a tag-version verification step");
  }
  return { ...step, run: step.run };
}

describe(".github/workflows/release-npm.yml contract", () => {
  it("triggers on v* tag pushes with serialized non-cancelling concurrency", () => {
    const { doc } = loadReleaseWorkflow();

    expect(doc.on.push.tags).toEqual(["v*"]);
    expect(doc.concurrency.group).toBe("release-npm-${{ github.ref }}");
    expect(doc.concurrency["cancel-in-progress"]).toBe(false);
  });

  it("enforces least-privilege permissions and OIDC Trusted Publishing with zero static secrets", () => {
    const { raw, doc } = loadReleaseWorkflow();

    expect(doc.permissions).toEqual({ contents: "read" });
    expect(doc.jobs.publish.permissions).toEqual({
      contents: "read",
      "id-token": "write",
    });
    expect(doc.jobs.publish["timeout-minutes"]).toBeGreaterThan(0);
    expect(doc.jobs.publish["timeout-minutes"]).toBeLessThanOrEqual(30);

    expect(raw).not.toMatch(/\bsecrets\./);
    for (const forbidden of [
      "NPM_TOKEN",
      "NODE_AUTH_TOKEN",
      "TANKERKOENIG_API_KEY",
      "BUNDESTAG_DIP_API_KEY",
      "LOBBYREGISTER_API_KEY",
    ]) {
      expect(raw).not.toContain(forbidden);
    }

    for (const step of doc.jobs.publish.steps) {
      if (step.run !== undefined) {
        expect(step.run).not.toContain("${{");
      }
    }
  });

  it("gates npm publish behind the reusable CI workflow without forwarding secrets", () => {
    const { doc } = loadReleaseWorkflow();

    expect(doc.jobs.quality.uses).toBe("./.github/workflows/ci.yml");
    expect(doc.jobs.quality.if).toBeUndefined();
    expect(doc.jobs.quality.secrets).toBeUndefined();
    expect(normalizeNeeds(doc.jobs.publish.needs)).toContain("quality");
    expect(doc.jobs.publish["runs-on"]).toBe("ubuntu-latest");
  });

  it("uses Node 24+ with npm registry-url, Node 24-native actions, and publishes with provenance", () => {
    const { doc } = loadReleaseWorkflow();
    const steps = doc.jobs.publish.steps;

    const checkoutIdx = steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"));
    const setupNodeIdx = steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
    const npmCiIdx = steps.findIndex((step) => /\bnpm ci\b/.test(step.run ?? ""));
    const verifyTagIdx = steps.findIndex(
      (step) => step.env?.RELEASE_TAG === "${{ github.ref_name }}",
    );
    const publishIdx = steps.findIndex((step) =>
      /\bnpm publish --provenance --access public\b/.test(step.run ?? ""),
    );

    expect(checkoutIdx).toBeGreaterThanOrEqual(0);
    expect(setupNodeIdx).toBeGreaterThan(checkoutIdx);
    expect(npmCiIdx).toBeGreaterThan(setupNodeIdx);
    expect(verifyTagIdx).toBeGreaterThan(npmCiIdx);
    expect(publishIdx).toBeGreaterThan(verifyTagIdx);

    const setupNodeStep = steps[setupNodeIdx];
    expect(Number(setupNodeStep?.with?.["node-version"])).toBeGreaterThanOrEqual(24);
    expect(setupNodeStep?.with?.["registry-url"]).toBe("https://registry.npmjs.org");
    expect(setupNodeStep?.with?.cache).toBe("npm");
    expect(extractActionMajorVersion(steps[checkoutIdx]?.uses)).toBeGreaterThanOrEqual(5);
    expect(extractActionMajorVersion(setupNodeStep?.uses)).toBeGreaterThanOrEqual(5);
  });

  it("accepts a matching v<version> tag and rejects a mismatched tag via its verification step", () => {
    const { doc } = loadReleaseWorkflow();
    const script = requireVersionCheckStep(doc).run;

    const matching = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH ?? "", RELEASE_TAG: `v${DEFAULT_VERSION}` },
      encoding: "utf8",
    });
    expect(matching.error).toBeUndefined();
    expect(matching.status).toBe(0);

    const mismatched = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH ?? "", RELEASE_TAG: "v9.9.9" },
      encoding: "utf8",
    });
    expect(mismatched.error).toBeUndefined();
    expect(mismatched.status).toBe(1);
    expect(mismatched.stderr).toContain("Tag mismatch");
  });
});
