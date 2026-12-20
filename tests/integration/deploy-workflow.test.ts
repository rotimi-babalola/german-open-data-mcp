import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  PackageManifestSchema,
  ReusableCallerJobSchema,
  WorkflowJobSchema,
  extractNpmRunScripts,
  normalizeNeeds,
  type WorkflowStep,
} from "../helpers/workflow-contract.js";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const deployWorkflowPath = resolve(repoRoot, ".github/workflows/deploy-cloudflare.yml");
const resolveUrlScriptPath = resolve(repoRoot, "scripts/resolve-worker-url.ts");
const packageJsonPath = resolve(repoRoot, "package.json");

const DispatchInputSchema = z
  .object({
    description: z.string().min(1).optional(),
    required: z.boolean().optional(),
    default: z.string().optional(),
    type: z.enum(["string", "boolean", "choice", "environment"]).optional(),
  })
  .strict();

const DeployWorkflowSchema = z
  .object({
    name: z.string().min(1),
    on: z
      .object({
        push: z.object({ branches: z.array(z.string()).min(1) }),
        workflow_dispatch: z
          .object({
            inputs: z.record(DispatchInputSchema).optional(),
          })
          .strict(),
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
        deploy: WorkflowJobSchema,
      })
      .strict(),
  })
  .strict();

type DeployWorkflow = z.infer<typeof DeployWorkflowSchema>;

function loadDeployWorkflow(): { raw: string; doc: DeployWorkflow } {
  const raw = readFileSync(deployWorkflowPath, "utf8");
  const doc = DeployWorkflowSchema.parse(parseWorkflowYaml(raw));
  return { raw, doc };
}

function requireStepRun(
  step: WorkflowStep | undefined,
  label: string,
): WorkflowStep & {
  run: string;
} {
  if (!step || typeof step.run !== "string" || step.run.trim().length === 0) {
    throw new Error(`Expected deploy workflow to define a non-empty run script for ${label}`);
  }
  return { ...step, run: step.run };
}

function requireSecretCheckStep(doc: DeployWorkflow): WorkflowStep & { run: string } {
  const step = doc.jobs.deploy.steps.find(
    (candidate) =>
      candidate.env?.CLOUDFLARE_API_TOKEN === "${{ secrets.CLOUDFLARE_API_TOKEN }}" &&
      candidate.env?.CLOUDFLARE_ACCOUNT_ID === "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}" &&
      typeof candidate.run === "string",
  );
  return requireStepRun(step, "Cloudflare secret check step");
}

function requireDeployStep(doc: DeployWorkflow): WorkflowStep & { id: string } {
  const step = doc.jobs.deploy.steps.find(
    (candidate) => candidate.uses === "cloudflare/wrangler-action@v3",
  );
  if (!step || typeof step.id !== "string" || step.id.trim().length === 0) {
    throw new Error(
      "Expected deploy workflow to define a cloudflare/wrangler-action@v3 step with a non-empty id",
    );
  }
  return { ...step, id: step.id };
}

function requireStepWithRunById(doc: DeployWorkflow, id: string): WorkflowStep & { run: string } {
  const step = doc.jobs.deploy.steps.find((candidate) => candidate.id === id);
  return requireStepRun(step, `step id "${id}"`);
}

function requireSmokeStep(doc: DeployWorkflow): WorkflowStep & { run: string } {
  const step = doc.jobs.deploy.steps.find((candidate) =>
    /\bnpm run smoke:worker\b/.test(candidate.run ?? ""),
  );
  return requireStepRun(step, "post-deploy smoke verification step");
}

function runSecretCheckScript(script: string, envOverrides: Record<string, string | undefined>) {
  const result = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
    env: { PATH: process.env.PATH ?? "", ...envOverrides },
    encoding: "utf8",
  });
  expect(result.error).toBeUndefined();
  return result;
}

describe(".github/workflows/deploy-cloudflare.yml contract", () => {
  it("parses cleanly and triggers on push to main and workflow_dispatch with optional worker_url input", () => {
    const { doc } = loadDeployWorkflow();

    expect(doc.on.push.branches).toEqual(["main"]);
    expect(doc.on.workflow_dispatch.inputs?.worker_url).toMatchObject({
      required: false,
      type: "string",
    });
  });

  it("declares least-privilege read-only permissions, serialized non-cancelling concurrency, and bounded deploy timeout", () => {
    const { doc } = loadDeployWorkflow();

    expect(doc.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(doc.jobs)) {
      if (job.permissions !== undefined) {
        expect(job.permissions).toEqual({ contents: "read" });
      }
    }
    expect(doc.concurrency.group).not.toContain("${{");
    expect(doc.concurrency["cancel-in-progress"]).toBe(false);
    expect(doc.jobs.deploy["timeout-minutes"]).toBeGreaterThan(0);
    expect(doc.jobs.deploy["timeout-minutes"]).toBeLessThanOrEqual(30);
  });

  it("gates deployment behind the reusable CI workflow via workflow_call without forwarding secrets", () => {
    const { doc } = loadDeployWorkflow();

    expect(doc.jobs.quality.uses).toBe("./.github/workflows/ci.yml");
    expect(doc.jobs.quality.if).toBeUndefined();
    expect(doc.jobs.quality.secrets).toBeUndefined();
    expect(normalizeNeeds(doc.jobs.deploy.needs)).toContain("quality");
    expect(doc.jobs.deploy.if).toBeUndefined();
    expect(doc.jobs.deploy["runs-on"]).toBe("ubuntu-latest");

    const referencedCiPath = resolve(repoRoot, doc.jobs.quality.uses.replace(/^\.\//, ""));
    const ciDoc = parseWorkflowYaml(readFileSync(referencedCiPath, "utf8"));
    expect(ciDoc.on).toHaveProperty("workflow_call");
  });

  it("orders secret check, checkout, Node 20+ setup, npm ci, pre-deploy override validation, deploy, URL resolution, and smoke checks", () => {
    const { doc } = loadDeployWorkflow();
    const steps = doc.jobs.deploy.steps;
    const secretCheckRun = requireSecretCheckStep(doc).run;

    const secretCheckIdx = steps.findIndex((step) => step.run === secretCheckRun);
    const checkoutIdx = steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"));
    const setupNodeIdx = steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
    const npmCiIdx = steps.findIndex((step) => /\bnpm ci\b/.test(step.run ?? ""));
    const validateOverridesIdx = steps.findIndex((step) => step.id === "validate-url-overrides");
    const deployIdx = steps.findIndex((step) => step.uses === "cloudflare/wrangler-action@v3");
    const resolveUrlIdx = steps.findIndex((step) => step.id === "resolve-url");
    const smokeIdx = steps.findIndex((step) => /\bnpm run smoke:worker\b/.test(step.run ?? ""));

    expect(secretCheckIdx).toBeGreaterThanOrEqual(0);
    expect(checkoutIdx).toBeGreaterThan(secretCheckIdx);
    expect(setupNodeIdx).toBeGreaterThan(checkoutIdx);
    expect(npmCiIdx).toBeGreaterThan(setupNodeIdx);
    expect(validateOverridesIdx).toBeGreaterThan(npmCiIdx);
    expect(deployIdx).toBeGreaterThan(validateOverridesIdx);
    expect(resolveUrlIdx).toBeGreaterThan(deployIdx);
    expect(smokeIdx).toBeGreaterThan(resolveUrlIdx);

    const setupNodeStep = steps[setupNodeIdx];
    expect(setupNodeStep?.with?.cache).toBe("npm");
    const nodeVersion = Number(setupNodeStep?.with?.["node-version"]);
    expect(Number.isFinite(nodeVersion) && nodeVersion >= 20).toBe(true);

    for (const idx of [
      secretCheckIdx,
      npmCiIdx,
      validateOverridesIdx,
      deployIdx,
      resolveUrlIdx,
      smokeIdx,
    ]) {
      expect(steps[idx]?.if).toBeUndefined();
      expect(steps[idx]?.["continue-on-error"]).not.toBe(true);
    }
  });

  it("deploys with cloudflare/wrangler-action@v3 using only Cloudflare credentials, zero keyed secrets, and no shell interpolation", () => {
    const { raw, doc } = loadDeployWorkflow();
    const deployStep = requireDeployStep(doc);

    expect(deployStep.with).toEqual({
      apiToken: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
      accountId: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    });
    expect(deployStep.with).not.toHaveProperty("secrets");

    for (const forbiddenSecret of [
      "TANKERKOENIG_API_KEY",
      "BUNDESTAG_DIP_API_KEY",
      "LOBBYREGISTER_API_KEY",
    ]) {
      expect(raw).not.toContain(forbiddenSecret);
    }

    const referencedSecrets = new Set(
      Array.from(raw.matchAll(/\bsecrets\.([A-Za-z0-9_]+)\b/g), (match) => match[1] ?? ""),
    );
    expect([...referencedSecrets].sort()).toEqual([
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
    ]);

    for (const step of doc.jobs.deploy.steps) {
      if (step.run !== undefined) {
        expect(step.run).not.toContain("${{");
      }
    }
  });

  it.each([
    {
      label: "both secrets unset",
      env: {},
      expectedMissing: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
      secretValue: undefined,
    },
    {
      label: "whitespace-only account ID",
      env: {
        CLOUDFLARE_API_TOKEN: "super-secret-token-value",
        CLOUDFLARE_ACCOUNT_ID: "   ",
      },
      expectedMissing: ["CLOUDFLARE_ACCOUNT_ID"],
      secretValue: "super-secret-token-value",
    },
    {
      label: "empty API token",
      env: {
        CLOUDFLARE_API_TOKEN: "",
        CLOUDFLARE_ACCOUNT_ID: "secret-account-id-value",
      },
      expectedMissing: ["CLOUDFLARE_API_TOKEN"],
      secretValue: "secret-account-id-value",
    },
  ])(
    "fails fast with DEPLOYMENT.md guidance and zero secret leaks when $label",
    ({ env, expectedMissing, secretValue }) => {
      const { doc } = loadDeployWorkflow();
      const script = requireSecretCheckStep(doc).run;

      const result = runSecretCheckScript(script, env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("DEPLOYMENT.md");
      for (const secretName of expectedMissing) {
        expect(result.stderr).toContain(secretName);
      }
      if (secretValue !== undefined) {
        expect(result.stdout + result.stderr).not.toContain(secretValue);
      }
    },
  );

  it("passes the pre-deploy secret check silently when both Cloudflare secrets are set", () => {
    const { doc } = loadDeployWorkflow();
    const script = requireSecretCheckStep(doc).run;

    const bothPresent = runSecretCheckScript(script, {
      CLOUDFLARE_API_TOKEN: "super-secret-token-value",
      CLOUDFLARE_ACCOUNT_ID: "secret-account-id-value",
    });
    expect(bothPresent.status).toBe(0);
    expect(bothPresent.stdout + bothPresent.stderr).not.toContain("super-secret-token-value");
    expect(bothPresent.stdout + bothPresent.stderr).not.toContain("secret-account-id-value");
  });

  it("validates explicit Worker URL overrides before deploy via scripts/resolve-worker-url.ts", () => {
    const { doc } = loadDeployWorkflow();
    const validateStep = requireStepWithRunById(doc, "validate-url-overrides");

    expect(existsSync(resolveUrlScriptPath)).toBe(true);
    expect(validateStep.env).toEqual({
      INPUT_WORKER_URL: "${{ inputs.worker_url }}",
      VAR_WORKER_URL: "${{ vars.WORKER_URL }}",
    });
    expect(validateStep.run.trim()).toBe(
      "npx --no-install tsx scripts/resolve-worker-url.ts --validate-overrides",
    );
  });

  it("wires post-deploy Worker URL resolution with strict precedence via scripts/resolve-worker-url.ts", () => {
    const { doc } = loadDeployWorkflow();
    const deployStep = requireDeployStep(doc);
    const resolveStep = requireStepWithRunById(doc, "resolve-url");

    expect(existsSync(resolveUrlScriptPath)).toBe(true);
    expect(resolveStep.env).toEqual({
      INPUT_WORKER_URL: "${{ inputs.worker_url }}",
      VAR_WORKER_URL: "${{ vars.WORKER_URL }}",
      WRANGLER_DEPLOYMENT_URL: `\${{ steps.${deployStep.id}.outputs.deployment-url }}`,
    });
    expect(resolveStep.run.trim()).toBe("npx --no-install tsx scripts/resolve-worker-url.ts");
  });

  it("invokes the package.json smoke verifier CLI with -- --url against the resolved URL", () => {
    const { doc } = loadDeployWorkflow();
    const pkg = PackageManifestSchema.parse(JSON.parse(readFileSync(packageJsonPath, "utf8")));
    const smokeStep = requireSmokeStep(doc);

    expect(smokeStep.env).toEqual({
      SMOKE_TARGET_URL: "${{ steps.resolve-url.outputs.worker_url }}",
    });
    expect(smokeStep.run.trim()).toBe('npm run smoke:worker -- --url "$SMOKE_TARGET_URL"');

    const invokedScripts = doc.jobs.deploy.steps.flatMap((step) =>
      extractNpmRunScripts(step.run ?? ""),
    );
    expect(invokedScripts).toContain("smoke:worker");
    for (const scriptName of invokedScripts) {
      expect(Object.prototype.hasOwnProperty.call(pkg.scripts, scriptName)).toBe(true);
    }
  });
});
