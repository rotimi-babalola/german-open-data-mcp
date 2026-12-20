import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseWorkflowYaml, type YamlObject } from "../helpers/workflow-yaml.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const ciWorkflowPath = resolve(repoRoot, ".github/workflows/ci.yml");
const packageJsonPath = resolve(repoRoot, "package.json");

interface PackageManifest {
  engines?: Record<string, string>;
  bin?: Record<string, string>;
  scripts?: Record<string, string>;
}

function loadPackageJson(): PackageManifest {
  return JSON.parse(readFileSync(packageJsonPath, "utf8")) as PackageManifest;
}

function extractNpmRunScripts(command: string): string[] {
  const scripts: string[] = [];
  const regex = /\bnpm\s+run\s+([A-Za-z0-9:_-]+)/g;
  let match: RegExpExecArray | null = regex.exec(command);
  while (match !== null) {
    const scriptName = match[1];
    if (scriptName) {
      scripts.push(scriptName);
    }
    match = regex.exec(command);
  }
  return scripts;
}

function loadCiWorkflow(): { raw: string; doc: YamlObject } {
  const raw = readFileSync(ciWorkflowPath, "utf8");
  const doc = parseWorkflowYaml(raw);
  return { raw, doc };
}

function asObject(value: unknown, label: string): YamlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected ${label} to be a YAML mapping`);
  }
  return value as YamlObject;
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected ${label} to be a YAML sequence`);
  }
  return value;
}

function getJobSteps(doc: YamlObject, jobId: string): YamlObject[] {
  const jobs = asObject(doc.jobs, "jobs");
  const job = asObject(jobs[jobId], `jobs.${jobId}`);
  return asArray(job.steps, `jobs.${jobId}.steps`).map((step, index) =>
    asObject(step, `jobs.${jobId}.steps[${String(index)}]`),
  );
}

function getStepRun(step: YamlObject): string {
  return typeof step.run === "string" ? step.run : "";
}

describe(".github/workflows/ci.yml contract", () => {
  it("parses cleanly and triggers on pull_request targeting main, push to main, and workflow_call", () => {
    const { doc } = loadCiWorkflow();
    const on = asObject(doc.on, "on");

    const pullRequest = asObject(on.pull_request, "on.pull_request");
    expect(pullRequest.branches).toEqual(["main"]);

    const push = asObject(on.push, "on.push");
    expect(push.branches).toEqual(["main"]);

    expect(Object.prototype.hasOwnProperty.call(on, "workflow_call")).toBe(true);
  });

  it("declares least-privilege read-only contents permissions without job-level escalation", () => {
    const { doc } = loadCiWorkflow();
    expect(doc.permissions).toEqual({ contents: "read" });

    const jobs = asObject(doc.jobs, "jobs");
    for (const [jobId, jobValue] of Object.entries(jobs)) {
      const job = asObject(jobValue, `jobs.${jobId}`);
      if (job.permissions !== undefined) {
        expect(job.permissions).toEqual({ contents: "read" });
      }
    }
  });

  it("configures workflow+ref concurrency that cancels superseded PR runs without cancelling main or workflow_call runs", () => {
    const { doc } = loadCiWorkflow();
    const concurrency = asObject(doc.concurrency, "concurrency");

    expect(typeof concurrency.group).toBe("string");
    const group = concurrency.group as string;
    expect(group).toContain("github.workflow");
    expect(group).toContain("github.ref");

    expect(typeof concurrency["cancel-in-progress"]).toBe("string");
    const cancelExpr = concurrency["cancel-in-progress"] as string;
    // Must explicitly restrict cancellation to pull_request runs and never cancel main or workflow_call
    expect(cancelExpr).toContain("github.event_name == 'pull_request'");
    expect(cancelExpr).toContain("github.ref != 'refs/heads/main'");
  });

  it("runs the quality job on ubuntu-latest with Node.js 20+ and npm caching enabled", () => {
    const { doc } = loadCiWorkflow();
    const jobs = asObject(doc.jobs, "jobs");
    const quality = asObject(jobs.quality, "jobs.quality");
    expect(quality["runs-on"]).toBe("ubuntu-latest");

    const steps = getJobSteps(doc, "quality");
    const checkoutStep = steps.find(
      (step) => typeof step.uses === "string" && step.uses.startsWith("actions/checkout@"),
    );
    expect(checkoutStep).toBeDefined();

    const setupNodeStep = steps.find(
      (step) => typeof step.uses === "string" && step.uses.startsWith("actions/setup-node@"),
    );
    expect(setupNodeStep).toBeDefined();

    const setupWith = asObject(setupNodeStep?.with, "setup-node.with");
    expect(setupWith.cache).toBe("npm");

    const configuredNode = setupWith["node-version"];
    if (typeof configuredNode === "number") {
      expect(configuredNode).toBeGreaterThanOrEqual(20);
    } else if (
      typeof configuredNode === "string" &&
      configuredNode.includes("matrix.node-version")
    ) {
      const strategy = asObject(quality.strategy, "jobs.quality.strategy");
      const matrix = asObject(strategy.matrix, "jobs.quality.strategy.matrix");
      const versions = asArray(matrix["node-version"], "matrix.node-version");
      expect(versions.length).toBeGreaterThan(0);
      for (const version of versions) {
        const numeric = Number(version);
        expect(Number.isFinite(numeric)).toBe(true);
        expect(numeric).toBeGreaterThanOrEqual(20);
      }
      expect(versions.map(Number)).toContain(20);
    } else {
      throw new Error(`Unsupported setup-node node-version value: ${String(configuredNode)}`);
    }
  });

  it("executes all six mandatory quality gates in order with unconditional Wrangler dry-run", () => {
    const { doc } = loadCiWorkflow();
    const steps = getJobSteps(doc, "quality");

    const findStepIndex = (matcher: (run: string) => boolean): number =>
      steps.findIndex((step) => matcher(getStepRun(step)));

    const installIdx = findStepIndex((run) => /\bnpm ci\b/.test(run));
    const lintIdx = findStepIndex((run) => /\bnpm run lint\b/.test(run));
    const typecheckIdx = findStepIndex((run) => /\bnpm run typecheck\b/.test(run));
    const coverageIdx = findStepIndex((run) => /\bnpm run test:coverage\b/.test(run));
    const buildIdx = findStepIndex((run) => /\bnpm run build\b/.test(run));
    const shebangIdx = findStepIndex(
      (run) => run.includes("dist/cli.js") && run.includes("#!/usr/bin/env node"),
    );
    const wranglerIdx = findStepIndex((run) => /\bnpx wrangler deploy --dry-run\b/.test(run));

    expect(installIdx).toBeGreaterThanOrEqual(0);
    expect(lintIdx).toBeGreaterThan(installIdx);
    expect(typecheckIdx).toBeGreaterThan(lintIdx);
    expect(coverageIdx).toBeGreaterThan(typecheckIdx);
    expect(buildIdx).toBeGreaterThan(coverageIdx);
    expect(shebangIdx).toBeGreaterThanOrEqual(buildIdx);
    expect(wranglerIdx).toBeGreaterThan(shebangIdx);

    const wranglerStep = steps[wranglerIdx];
    expect(wranglerStep?.if).toBeUndefined();

    for (const idx of [
      installIdx,
      lintIdx,
      typecheckIdx,
      coverageIdx,
      buildIdx,
      shebangIdx,
      wranglerIdx,
    ]) {
      expect(steps[idx]?.["continue-on-error"]).not.toBe(true);
    }
  });

  it("verifies dist/cli.js existence and #!/usr/bin/env node shebang in the workflow's actual check script", () => {
    const { doc } = loadCiWorkflow();
    const steps = getJobSteps(doc, "quality");
    const shebangStep = steps.find((step) => {
      const run = getStepRun(step);
      return run.includes("dist/cli.js") && run.includes("#!/usr/bin/env node");
    });

    expect(shebangStep).toBeDefined();
    const script = getStepRun(shebangStep!);

    const workDir = mkdtempSync(join(tmpdir(), "ci-shebang-contract-"));
    try {
      // Missing dist/cli.js must fail
      const missingResult = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
        cwd: workDir,
        encoding: "utf8",
      });
      expect(missingResult.status).not.toBe(0);

      // Wrong shebang must fail
      mkdirSync(join(workDir, "dist"), { recursive: true });
      writeFileSync(join(workDir, "dist/cli.js"), "console.log('no shebang');\n", "utf8");
      const badShebangResult = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
        cwd: workDir,
        encoding: "utf8",
      });
      expect(badShebangResult.status).not.toBe(0);

      // Valid #!/usr/bin/env node shebang must succeed
      writeFileSync(
        join(workDir, "dist/cli.js"),
        "#!/usr/bin/env node\nconsole.log('ok');\n",
        "utf8",
      );
      const validResult = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
        cwd: workDir,
        encoding: "utf8",
      });
      expect(validResult.status).toBe(0);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("keeps formatting check in quality and restricts pr-hygiene to pull_request events", () => {
    const { doc } = loadCiWorkflow();
    const qualitySteps = getJobSteps(doc, "quality");
    expect(qualitySteps.some((step) => /\bnpm run format:check\b/.test(getStepRun(step)))).toBe(
      true,
    );

    const jobs = asObject(doc.jobs, "jobs");
    const prHygiene = asObject(jobs["pr-hygiene"], "jobs.pr-hygiene");
    expect(prHygiene.if).toBe("github.event_name == 'pull_request'");
    expect(prHygiene["runs-on"]).toBe("ubuntu-latest");

    // Ensure the reusable quality job makes no PR-only payload assumptions
    expect(JSON.stringify(jobs.quality)).not.toContain("github.event.pull_request");
  });

  it("requires zero Cloudflare or third-party secrets so fork PRs and workflow_call run safely", () => {
    const { raw } = loadCiWorkflow();

    expect(raw).not.toMatch(/\bsecrets\./);
    expect(raw).not.toContain("CLOUDFLARE_API_TOKEN");
    expect(raw).not.toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(raw).not.toContain("TANKERKOENIG_API_KEY");
    expect(raw).not.toContain("BUNDESTAG_DIP_API_KEY");
    expect(raw).not.toContain("LOBBYREGISTER_API_KEY");
  });

  it("references only npm scripts defined in package.json and matches CLI bin and Node engine floor", () => {
    const { doc } = loadCiWorkflow();
    const pkg = loadPackageJson();
    const scripts = pkg.scripts ?? {};
    const jobs = asObject(doc.jobs, "jobs");

    const invokedScripts: string[] = [];
    for (const jobId of Object.keys(jobs)) {
      for (const step of getJobSteps(doc, jobId)) {
        invokedScripts.push(...extractNpmRunScripts(getStepRun(step)));
      }
    }

    expect(invokedScripts.length).toBeGreaterThanOrEqual(5);
    for (const scriptName of invokedScripts) {
      expect(
        Object.prototype.hasOwnProperty.call(scripts, scriptName),
        `Expected package.json scripts to define "${scriptName}"`,
      ).toBe(true);
    }

    expect(pkg.bin?.["german-open-data-mcp"]).toBe("dist/cli.js");
    expect(pkg.engines?.node).toMatch(/^>=20(\.|$)/);
  });
});
