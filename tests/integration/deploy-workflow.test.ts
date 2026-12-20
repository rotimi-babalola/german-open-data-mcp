import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const deployWorkflowPath = resolve(repoRoot, ".github/workflows/deploy-cloudflare.yml");
const packageJsonPath = resolve(repoRoot, "package.json");

const StepSchema = z
  .object({
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    uses: z.string().min(1).optional(),
    run: z.string().optional(),
    if: z.string().optional(),
    with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    env: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    "continue-on-error": z.boolean().optional(),
  })
  .strict();

const ReusableCallerJobSchema = z
  .object({
    name: z.string().min(1).optional(),
    uses: z.string().min(1),
    if: z.string().optional(),
    needs: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    permissions: z.record(z.string()).optional(),
    with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    secrets: z.union([z.literal("inherit"), z.record(z.string())]).optional(),
  })
  .strict();

const RunnerJobSchema = z
  .object({
    name: z.string().min(1).optional(),
    if: z.string().optional(),
    needs: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    "runs-on": z.string().min(1),
    permissions: z.record(z.string()).optional(),
    steps: z.array(StepSchema).min(1),
  })
  .strict();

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
        deploy: RunnerJobSchema,
      })
      .strict(),
  })
  .strict();

const PackageScriptsSchema = z.object({ scripts: z.record(z.string()) });

type DeployWorkflow = z.infer<typeof DeployWorkflowSchema>;

function loadDeployWorkflow(): { raw: string; doc: DeployWorkflow } {
  const raw = readFileSync(deployWorkflowPath, "utf8");
  const doc = DeployWorkflowSchema.parse(parseWorkflowYaml(raw));
  return { raw, doc };
}

function normalizeNeeds(needs: string | string[] | undefined): string[] {
  if (needs === undefined) return [];
  return Array.isArray(needs) ? needs : [needs];
}

function getSecretCheckStep(doc: DeployWorkflow) {
  return doc.jobs.deploy.steps.find(
    (step) =>
      step.env?.CLOUDFLARE_API_TOKEN === "${{ secrets.CLOUDFLARE_API_TOKEN }}" &&
      step.env?.CLOUDFLARE_ACCOUNT_ID === "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}" &&
      typeof step.run === "string",
  );
}

function runSecretCheckScript(script: string, envOverrides: Record<string, string | undefined>) {
  return spawnSync("bash", ["-euo", "pipefail", "-c", script], {
    env: { PATH: process.env.PATH ?? "", ...envOverrides },
    encoding: "utf8",
  });
}

function runUrlResolveScript(script: string, envOverrides: Record<string, string>) {
  const workDir = mkdtempSync(join(tmpdir(), "deploy-url-contract-"));
  const githubOutputFile = join(workDir, "github-output.txt");
  try {
    writeFileSync(githubOutputFile, "", "utf8");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
      env: {
        PATH: process.env.PATH ?? "",
        GITHUB_OUTPUT: githubOutputFile,
        INPUT_WORKER_URL: "",
        VAR_WORKER_URL: "",
        WRANGLER_DEPLOYMENT_URL: "",
        ...envOverrides,
      },
      encoding: "utf8",
    });
    return { result, output: readFileSync(githubOutputFile, "utf8") };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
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

  it("declares least-privilege read-only permissions and serialized non-cancelling concurrency", () => {
    const { doc } = loadDeployWorkflow();

    expect(doc.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(doc.jobs)) {
      if (job.permissions !== undefined) {
        expect(job.permissions).toEqual({ contents: "read" });
      }
    }
    expect(doc.concurrency.group).not.toContain("${{");
    expect(doc.concurrency["cancel-in-progress"]).toBe(false);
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

  it("runs checkout, Node.js 20+ with npm cache, npm ci, deploy, URL resolution, and smoke checks in order", () => {
    const { doc } = loadDeployWorkflow();
    const steps = doc.jobs.deploy.steps;

    const secretCheckIdx = steps.findIndex((step) => step === getSecretCheckStep(doc));
    const checkoutIdx = steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"));
    const setupNodeIdx = steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
    const npmCiIdx = steps.findIndex((step) => /\bnpm ci\b/.test(step.run ?? ""));
    const deployIdx = steps.findIndex((step) => step.uses === "cloudflare/wrangler-action@v3");
    const resolveUrlIdx = steps.findIndex((step) => step.id === "resolve-url");
    const smokeIdx = steps.findIndex((step) => /\bnpm run smoke:worker\b/.test(step.run ?? ""));

    expect(secretCheckIdx).toBeGreaterThanOrEqual(0);
    expect(checkoutIdx).toBeGreaterThan(secretCheckIdx);
    expect(setupNodeIdx).toBeGreaterThan(checkoutIdx);
    expect(npmCiIdx).toBeGreaterThan(setupNodeIdx);
    expect(deployIdx).toBeGreaterThan(npmCiIdx);
    expect(resolveUrlIdx).toBeGreaterThan(deployIdx);
    expect(smokeIdx).toBeGreaterThan(resolveUrlIdx);

    const setupNodeStep = steps[setupNodeIdx];
    expect(setupNodeStep?.with?.cache).toBe("npm");
    const nodeVersion = Number(setupNodeStep?.with?.["node-version"]);
    expect(Number.isFinite(nodeVersion) && nodeVersion >= 20).toBe(true);

    for (const idx of [secretCheckIdx, npmCiIdx, deployIdx, resolveUrlIdx, smokeIdx]) {
      expect(steps[idx]?.if).toBeUndefined();
      expect(steps[idx]?.["continue-on-error"]).not.toBe(true);
    }
  });

  it("deploys with cloudflare/wrangler-action@v3 using only Cloudflare credentials, zero keyed secrets, and no shell interpolation", () => {
    const { raw, doc } = loadDeployWorkflow();
    const deployStep = doc.jobs.deploy.steps.find(
      (step) => step.uses === "cloudflare/wrangler-action@v3",
    );

    expect(deployStep?.id).toBeTruthy();
    expect(deployStep?.with).toEqual({
      apiToken: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
      accountId: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    });
    expect(deployStep?.with).not.toHaveProperty("secrets");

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

  it("fails fast with DEPLOYMENT.md guidance and zero secret leaks when either Cloudflare secret is missing", () => {
    const { doc } = loadDeployWorkflow();
    const script = getSecretCheckStep(doc)?.run ?? "";

    const bothUnset = runSecretCheckScript(script, {});
    expect(bothUnset.status).toBe(1);
    expect(bothUnset.stderr).toContain("CLOUDFLARE_API_TOKEN");
    expect(bothUnset.stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(bothUnset.stderr).toContain("DEPLOYMENT.md");

    const missingAccount = runSecretCheckScript(script, {
      CLOUDFLARE_API_TOKEN: "super-secret-token-value",
      CLOUDFLARE_ACCOUNT_ID: "   ",
    });
    expect(missingAccount.status).toBe(1);
    expect(missingAccount.stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(missingAccount.stderr).toContain("DEPLOYMENT.md");
    expect(missingAccount.stdout + missingAccount.stderr).not.toContain("super-secret-token-value");

    const missingToken = runSecretCheckScript(script, {
      CLOUDFLARE_API_TOKEN: "",
      CLOUDFLARE_ACCOUNT_ID: "secret-account-id-value",
    });
    expect(missingToken.status).toBe(1);
    expect(missingToken.stderr).toContain("CLOUDFLARE_API_TOKEN");
    expect(missingToken.stderr).toContain("DEPLOYMENT.md");
    expect(missingToken.stdout + missingToken.stderr).not.toContain("secret-account-id-value");
  });

  it("passes the pre-deploy secret check silently when both Cloudflare secrets are set", () => {
    const { doc } = loadDeployWorkflow();
    const script = getSecretCheckStep(doc)?.run ?? "";

    const bothPresent = runSecretCheckScript(script, {
      CLOUDFLARE_API_TOKEN: "super-secret-token-value",
      CLOUDFLARE_ACCOUNT_ID: "secret-account-id-value",
    });
    expect(bothPresent.status).toBe(0);
    expect(bothPresent.stdout + bothPresent.stderr).not.toContain("super-secret-token-value");
    expect(bothPresent.stdout + bothPresent.stderr).not.toContain("secret-account-id-value");
  });

  it("wires live URL resolution inputs in strict precedence order and trims trailing slashes", () => {
    const { doc } = loadDeployWorkflow();
    const deployStep = doc.jobs.deploy.steps.find(
      (step) => step.uses === "cloudflare/wrangler-action@v3",
    );
    const resolveStep = doc.jobs.deploy.steps.find((step) => step.id === "resolve-url");

    expect(resolveStep?.env).toEqual({
      INPUT_WORKER_URL: "${{ inputs.worker_url }}",
      VAR_WORKER_URL: "${{ vars.WORKER_URL }}",
      WRANGLER_DEPLOYMENT_URL: `\${{ steps.${deployStep?.id}.outputs.deployment-url }}`,
    });

    const script = resolveStep?.run ?? "";

    const fromInput = runUrlResolveScript(script, {
      INPUT_WORKER_URL: "  https://override.example.com///  ",
      VAR_WORKER_URL: "https://var.example.com",
      WRANGLER_DEPLOYMENT_URL: "https://german-open-data-mcp.example.workers.dev",
    });
    expect(fromInput.result.status).toBe(0);
    expect(fromInput.output).toBe("worker_url=https://override.example.com\n");

    const fromVar = runUrlResolveScript(script, {
      INPUT_WORKER_URL: "   ",
      VAR_WORKER_URL: "https://custom.example.com/base/",
      WRANGLER_DEPLOYMENT_URL: "https://german-open-data-mcp.example.workers.dev",
    });
    expect(fromVar.result.status).toBe(0);
    expect(fromVar.output).toBe("worker_url=https://custom.example.com/base\n");

    const fromWrangler = runUrlResolveScript(script, {
      WRANGLER_DEPLOYMENT_URL: "https://german-open-data-mcp.example.workers.dev/",
    });
    expect(fromWrangler.result.status).toBe(0);
    expect(fromWrangler.output).toBe(
      "worker_url=https://german-open-data-mcp.example.workers.dev\n",
    );
  });

  it("fails explicitly when no Worker URL is available or when a candidate URL is not valid https://", () => {
    const { doc } = loadDeployWorkflow();
    const script = doc.jobs.deploy.steps.find((step) => step.id === "resolve-url")?.run ?? "";

    const missingAll = runUrlResolveScript(script, {});
    expect(missingAll.result.status).toBe(1);
    expect(missingAll.result.stderr).toContain("DEPLOYMENT.md");
    expect(missingAll.output).toBe("");

    for (const badUrl of [
      "http://insecure.example.com",
      "https:no-slashes.example.com",
      "https:///missing-host",
      "not-a-url",
      "https://user:pass@secret.example.com",
      "https://example.com?api_key=leak",
      "https://example.com#frag",
      "https://example.com\\@evil.example.com",
      "https://a.example.com\nhttps://b.example.com",
    ]) {
      const bad = runUrlResolveScript(script, {
        INPUT_WORKER_URL: badUrl,
        VAR_WORKER_URL: "https://fallback.example.com",
      });
      expect(bad.result.status, `Expected "${badUrl}" to be rejected`).toBe(1);
      expect(bad.output).toBe("");
      expect(bad.result.stdout + bad.result.stderr).not.toContain("pass");
      expect(bad.result.stdout + bad.result.stderr).not.toContain("leak");
    }
  });

  it("invokes the package.json smoke verifier CLI with -- --url against the resolved URL", () => {
    const { doc } = loadDeployWorkflow();
    const pkg = PackageScriptsSchema.parse(JSON.parse(readFileSync(packageJsonPath, "utf8")));

    const smokeStep = doc.jobs.deploy.steps.find((step) =>
      /\bnpm run smoke:worker\b/.test(step.run ?? ""),
    );
    expect(smokeStep?.env).toEqual({
      SMOKE_TARGET_URL: "${{ steps.resolve-url.outputs.worker_url }}",
    });
    expect(smokeStep?.run?.trim()).toBe('npm run smoke:worker -- --url "$SMOKE_TARGET_URL"');

    const invokedScripts = doc.jobs.deploy.steps.flatMap((step) =>
      Array.from((step.run ?? "").matchAll(/\bnpm\s+run\s+([A-Za-z0-9:_-]+)/g), (m) => m[1] ?? ""),
    );
    expect(invokedScripts).toContain("smoke:worker");
    for (const scriptName of invokedScripts) {
      expect(Object.prototype.hasOwnProperty.call(pkg.scripts, scriptName)).toBe(true);
    }
  });
});
