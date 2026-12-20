import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_KEYED_TOOLS } from "../../scripts/worker-smoke.js";
import { KEY_ENV_VARS, KEY_HEADERS } from "../../src/core/config.js";
import {
  DeployWorkflowSchema,
  PackageManifestSchema,
  extractNpmRunScripts,
} from "../helpers/workflow-contract.js";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const deploymentDocPath = resolve(repoRoot, "DEPLOYMENT.md");
const readmePath = resolve(repoRoot, "README.md");
const packageJsonPath = resolve(repoRoot, "package.json");
const deployWorkflowPath = resolve(repoRoot, ".github/workflows/deploy-cloudflare.yml");

function readDeploymentDoc(): string {
  expect(existsSync(deploymentDocPath), "Expected DEPLOYMENT.md to exist at repository root").toBe(
    true,
  );
  return readFileSync(deploymentDocPath, "utf8");
}

describe("DEPLOYMENT.md documentation contract", () => {
  it("exists at the repository root and is linked cleanly from README.md", () => {
    const deploymentDoc = readDeploymentDoc();
    expect(deploymentDoc.trim().length).toBeGreaterThan(0);

    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toMatch(/\[[^\]]*DEPLOYMENT\.md[^\]]*\]\(\.\/DEPLOYMENT\.md\)/);
  });

  it("references only existing workflow files and valid package.json npm scripts", () => {
    const doc = readDeploymentDoc();
    const pkg = PackageManifestSchema.parse(JSON.parse(readFileSync(packageJsonPath, "utf8")));

    const referencedWorkflows = new Set(
      Array.from(doc.matchAll(/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml/g), (m) => m[0]),
    );
    expect(referencedWorkflows.has(".github/workflows/ci.yml")).toBe(true);
    expect(referencedWorkflows.has(".github/workflows/deploy-cloudflare.yml")).toBe(true);
    for (const workflowRelPath of referencedWorkflows) {
      expect(
        existsSync(resolve(repoRoot, workflowRelPath)),
        `Expected referenced workflow "${workflowRelPath}" to exist`,
      ).toBe(true);
    }

    const referencedScripts = extractNpmRunScripts(doc);
    expect(referencedScripts).toContain("smoke:worker");
    for (const scriptName of referencedScripts) {
      expect(
        Object.prototype.hasOwnProperty.call(pkg.scripts, scriptName),
        `Expected npm script "${scriptName}" documented in DEPLOYMENT.md to exist in package.json`,
      ).toBe(true);
    }
  });

  it("matches deploy-cloudflare.yml secrets, variables, workflow_dispatch input, and zero-keyed-secret symbols", () => {
    const doc = readDeploymentDoc();
    const deployRaw = readFileSync(deployWorkflowPath, "utf8");
    const deployYaml = DeployWorkflowSchema.parse(parseWorkflowYaml(deployRaw));

    const workflowSecrets = new Set(
      Array.from(deployRaw.matchAll(/\bsecrets\.([A-Za-z0-9_]+)\b/g), (m) => m[1] ?? "").filter(
        Boolean,
      ),
    );
    expect(workflowSecrets.size).toBeGreaterThan(0);
    for (const secretName of workflowSecrets) {
      expect(doc).toContain(secretName);
    }

    const workflowVars = new Set(
      Array.from(deployRaw.matchAll(/\bvars\.([A-Za-z0-9_]+)\b/g), (m) => m[1] ?? "").filter(
        Boolean,
      ),
    );
    expect(workflowVars.size).toBeGreaterThan(0);
    for (const varName of workflowVars) {
      expect(doc).toContain(varName);
    }

    const dispatchInputs = deployYaml.on.workflow_dispatch.inputs;
    if (dispatchInputs === undefined) {
      throw new Error("Expected deploy-cloudflare.yml to declare workflow_dispatch.inputs");
    }
    const dispatchInputNames = Object.keys(dispatchInputs);
    expect(dispatchInputNames.length).toBeGreaterThan(0);
    expect(dispatchInputNames).toContain("worker_url");
    for (const inputName of dispatchInputNames) {
      expect(doc).toContain(inputName);
    }

    const keyEnvVars = Object.values(KEY_ENV_VARS);
    expect(keyEnvVars.length).toBeGreaterThan(0);
    for (const envVar of keyEnvVars) {
      expect(doc).toContain(envVar);
    }

    const keyHeaders = Object.values(KEY_HEADERS);
    expect(keyHeaders.length).toBeGreaterThan(0);
    for (const headerName of keyHeaders) {
      expect(doc).toContain(headerName);
    }

    expect(FORBIDDEN_KEYED_TOOLS.length).toBeGreaterThan(0);
    for (const keyedTool of FORBIDDEN_KEYED_TOOLS) {
      expect(doc).toContain(keyedTool);
    }
  });

  it("documents the production rollback runbook with Wrangler and git revert recovery steps", () => {
    const doc = readDeploymentDoc();
    expect(doc).toContain("npx wrangler deployments list");
    expect(doc).toContain("npx wrangler rollback");
    expect(doc).toContain("npm run smoke:worker");
    expect(doc).toContain("git revert");
  });
});
