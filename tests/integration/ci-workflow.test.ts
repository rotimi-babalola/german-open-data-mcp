import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../..");
const ciWorkflowPath = resolve(repoRoot, ".github/workflows/ci.yml");
const packageJsonPath = resolve(repoRoot, "package.json");

const WorkflowStepSchema = z
  .object({
    name: z.string().min(1).optional(),
    uses: z.string().min(1).optional(),
    run: z.string().optional(),
    if: z.string().optional(),
    with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    env: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
    "continue-on-error": z.boolean().optional(),
  })
  .strict();

const WorkflowJobSchema = z
  .object({
    name: z.string().min(1).optional(),
    if: z.string().optional(),
    "runs-on": z.string().min(1),
    permissions: z.record(z.string()).optional(),
    strategy: z
      .object({
        "fail-fast": z.boolean().optional(),
        matrix: z.record(z.array(z.union([z.string(), z.number()]))),
      })
      .optional(),
    steps: z.array(WorkflowStepSchema).min(1),
  })
  .strict();

const CiWorkflowSchema = z
  .object({
    name: z.string().min(1),
    on: z.object({
      pull_request: z.object({ branches: z.array(z.string()).min(1) }),
      push: z.object({ branches: z.array(z.string()).min(1) }),
      workflow_call: z.union([z.null(), z.record(z.unknown())]),
    }),
    permissions: z.record(z.string()),
    concurrency: z.object({
      group: z.string().min(1),
      "cancel-in-progress": z.union([z.boolean(), z.string().min(1)]),
    }),
    jobs: z
      .object({
        quality: WorkflowJobSchema,
        "pr-hygiene": WorkflowJobSchema,
      })
      .catchall(WorkflowJobSchema),
  })
  .strict();

const PackageManifestSchema = z.object({
  engines: z.record(z.string()).optional(),
  bin: z.record(z.string()).optional(),
  scripts: z.record(z.string()),
});

type CiWorkflow = z.infer<typeof CiWorkflowSchema>;

function loadCiWorkflow(): { raw: string; doc: CiWorkflow } {
  const raw = readFileSync(ciWorkflowPath, "utf8");
  const doc = CiWorkflowSchema.parse(parseWorkflowYaml(raw));
  return { raw, doc };
}

function extractNpmRunScripts(command: string): string[] {
  return Array.from(command.matchAll(/\bnpm\s+run\s+([A-Za-z0-9:_-]+)/g), (m) => m[1] ?? "").filter(
    Boolean,
  );
}

describe(".github/workflows/ci.yml contract", () => {
  it("parses as valid YAML 1.2 and defines PR, main push, and workflow_call triggers", () => {
    const { doc } = loadCiWorkflow();

    expect(doc.on.pull_request.branches).toEqual(["main"]);
    expect(doc.on.push.branches).toEqual(["main"]);
    expect(doc.on).toHaveProperty("workflow_call");
  });

  it("declares least-privilege read-only contents permissions without job-level escalation", () => {
    const { doc } = loadCiWorkflow();
    expect(doc.permissions).toEqual({ contents: "read" });

    for (const job of Object.values(doc.jobs)) {
      if (job.permissions !== undefined) {
        expect(job.permissions).toEqual({ contents: "read" });
      }
    }
  });

  it("namespaces concurrency group for reusable callers and cancels only standalone non-main PR runs", () => {
    const { doc } = loadCiWorkflow();
    expect(doc.concurrency.group).toBe("ci-${{ github.workflow }}-${{ github.ref }}");
    expect(doc.concurrency["cancel-in-progress"]).toBe(
      "${{ github.event_name == 'pull_request' && github.ref != 'refs/heads/main' && contains(github.workflow_ref, '/.github/workflows/ci.yml@') }}",
    );
  });

  it("runs the quality job on ubuntu-latest with Node.js 20+ and npm caching enabled", () => {
    const { doc } = loadCiWorkflow();
    const quality = doc.jobs.quality;
    expect(quality["runs-on"]).toBe("ubuntu-latest");

    const checkoutStep = quality.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkoutStep).toBeDefined();

    const setupNodeStep = quality.steps.find((step) =>
      step.uses?.startsWith("actions/setup-node@"),
    );
    expect(setupNodeStep?.with?.cache).toBe("npm");

    const configuredNode = setupNodeStep?.with?.["node-version"];
    const nodeVersions =
      typeof configuredNode === "number"
        ? [configuredNode]
        : typeof configuredNode === "string" && configuredNode.includes("matrix.node-version")
          ? (quality.strategy?.matrix["node-version"] ?? []).map(Number)
          : [];

    expect(nodeVersions.length).toBeGreaterThan(0);
    for (const version of nodeVersions) {
      expect(Number.isFinite(version) && version >= 20).toBe(true);
    }
    expect(nodeVersions).toContain(20);
    expect(nodeVersions).toContain(22);
  });

  it("executes all mandatory quality gates in order (gating Wrangler dry-run to Node 22)", () => {
    const { doc } = loadCiWorkflow();
    expect(doc.jobs.quality.if).toBeUndefined();
    const steps = doc.jobs.quality.steps;
    const mandatoryGates: Array<{
      matches: (run: string) => boolean;
      expectedIf?: string;
    }> = [
      { matches: (run) => /\bnpm ci\b/.test(run) },
      { matches: (run) => /\bnpm run format:check\b/.test(run) },
      { matches: (run) => /\bnpm run lint\b/.test(run) },
      { matches: (run) => /\bnpm run typecheck\b/.test(run) },
      { matches: (run) => /\bnpm run test:coverage\b/.test(run) },
      { matches: (run) => /\bnpm run build\b/.test(run) },
      { matches: (run) => run.includes("dist/cli.js") && run.includes("#!/usr/bin/env node") },
      {
        matches: (run) => /\bnpx wrangler deploy --dry-run\b/.test(run),
        expectedIf: "matrix.node-version == 22",
      },
    ];

    let previousIdx = -1;
    for (const { matches, expectedIf } of mandatoryGates) {
      const idx = steps.findIndex((step) => matches(step.run ?? ""));
      expect(idx).toBeGreaterThan(previousIdx);
      expect(steps[idx]?.if).toBe(expectedIf);
      expect(steps[idx]?.["continue-on-error"]).not.toBe(true);
      previousIdx = idx;
    }
  });

  it("verifies dist/cli.js existence and #!/usr/bin/env node shebang via the workflow script", () => {
    const { doc } = loadCiWorkflow();
    const shebangStep = doc.jobs.quality.steps.find((step) => {
      const run = step.run ?? "";
      return run.includes("dist/cli.js") && run.includes("#!/usr/bin/env node");
    });

    const script = shebangStep?.run;
    if (typeof script !== "string") {
      throw new Error("Expected quality job to include a CLI shebang check step");
    }

    const workDir = mkdtempSync(join(tmpdir(), "ci-shebang-contract-"));
    try {
      const expectExit = (expectedStatus: number): void => {
        const result = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
          cwd: workDir,
          encoding: "utf8",
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(expectedStatus);
      };

      expectExit(1);

      mkdirSync(join(workDir, "dist"), { recursive: true });
      writeFileSync(join(workDir, "dist/cli.js"), "console.log('no shebang');\n", "utf8");
      expectExit(1);

      writeFileSync(
        join(workDir, "dist/cli.js"),
        "#!/usr/bin/env node\nconsole.log('ok');\n",
        "utf8",
      );
      expectExit(0);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("restricts pr-hygiene to standalone pull_request runs and keeps quality PR-payload-free", () => {
    const { doc } = loadCiWorkflow();
    const prHygiene = doc.jobs["pr-hygiene"];

    expect(prHygiene.if).toBe(
      "github.event_name == 'pull_request' && contains(github.workflow_ref, '/.github/workflows/ci.yml@')",
    );
    expect(prHygiene["runs-on"]).toBe("ubuntu-latest");
    expect(JSON.stringify(doc.jobs.quality)).not.toContain("github.event.pull_request");
  });

  it("requires zero secrets so fork PRs and workflow_call callers run safely", () => {
    const { raw } = loadCiWorkflow();
    expect(raw).not.toMatch(/\bsecrets\./);
    for (const secretName of [
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_ACCOUNT_ID",
      "TANKERKOENIG_API_KEY",
      "BUNDESTAG_DIP_API_KEY",
      "LOBBYREGISTER_API_KEY",
    ]) {
      expect(raw).not.toContain(secretName);
    }
  });

  it("references only npm scripts defined in package.json and matches CLI bin and Node engine floor", () => {
    const { doc } = loadCiWorkflow();
    const pkg = PackageManifestSchema.parse(JSON.parse(readFileSync(packageJsonPath, "utf8")));

    const invokedScripts = Object.values(doc.jobs).flatMap((job) =>
      job.steps.flatMap((step) => extractNpmRunScripts(step.run ?? "")),
    );

    expect(invokedScripts.length).toBeGreaterThanOrEqual(5);
    for (const scriptName of invokedScripts) {
      expect(
        Object.prototype.hasOwnProperty.call(pkg.scripts, scriptName),
        `Expected package.json scripts to define "${scriptName}"`,
      ).toBe(true);
    }

    expect(pkg.bin?.["german-open-data-mcp"]).toBe("dist/cli.js");
    expect(pkg.engines?.node).toMatch(/^>=20(\.|$)/);
  });
});
