import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_DEFAULT_TOOL_COUNT,
  EXPECTED_SERVER_NAME,
  FORBIDDEN_KEYED_TOOLS,
  MCP_ACCEPT_HEADER,
} from "../../scripts/worker-smoke.js";
import { KEY_ENV_VARS, KEY_HEADERS, resolveRequestConfig } from "../../src/core/config.js";
import { createMcpServer } from "../../src/server.js";
import { PackageManifestSchema, extractNpmRunScripts } from "../helpers/workflow-contract.js";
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

function extractCurlJsonPayloads(markdown: string): string[] {
  const matches = markdown.matchAll(/-d\s+'(\{[^\n']+\})'/g);
  return Array.from(matches, (match) => match[1] ?? "").filter(Boolean);
}

async function postStatelessMcp(body: unknown, acceptHeader: string): Promise<Response> {
  const server = createMcpServer(resolveRequestConfig());
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    const request = new Request("https://example.workers.dev/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: acceptHeader,
      },
      body: JSON.stringify(body),
    });
    return await transport.handleRequest(request, { parsedBody: body });
  } finally {
    await Promise.allSettled([transport.close(), server.close()]);
  }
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
    const deployYaml = parseWorkflowYaml(deployRaw);

    const workflowSecrets = new Set(
      Array.from(deployRaw.matchAll(/\bsecrets\.([A-Za-z0-9_]+)\b/g), (m) => m[1] ?? ""),
    );
    for (const secretName of workflowSecrets) {
      expect(doc).toContain(secretName);
    }

    const workflowVars = new Set(
      Array.from(deployRaw.matchAll(/\bvars\.([A-Za-z0-9_]+)\b/g), (m) => m[1] ?? ""),
    );
    for (const varName of workflowVars) {
      expect(doc).toContain(varName);
    }

    const dispatchInputs = (
      (deployYaml.on as Record<string, unknown> | undefined)?.workflow_dispatch as
        { inputs?: Record<string, unknown> } | undefined
    )?.inputs;
    for (const inputName of Object.keys(dispatchInputs ?? {})) {
      expect(doc).toContain(inputName);
    }

    for (const envVar of Object.values(KEY_ENV_VARS)) {
      expect(doc).toContain(envVar);
    }
    for (const headerName of Object.values(KEY_HEADERS)) {
      expect(doc).toContain(headerName);
    }
    for (const keyedTool of FORBIDDEN_KEYED_TOOLS) {
      expect(doc).toContain(keyedTool);
    }
  });

  it("documents manual curl payloads and Streamable HTTP headers that pass against the stateless MCP transport", async () => {
    const doc = readDeploymentDoc();
    expect(doc).toContain(`Accept: ${MCP_ACCEPT_HEADER}`);
    expect(doc).toContain("Content-Type: application/json");
    expect(doc).toContain("406");
    expect(doc).toContain("/healthz");
    expect(doc).toContain("npx wrangler deployments list");
    expect(doc).toContain("npx wrangler rollback");
    expect(doc).toContain("git revert");

    const payloads = extractCurlJsonPayloads(doc);
    const parsedPayloads = payloads.map(
      (raw) => JSON.parse(raw) as { method?: string; id?: number },
    );
    const initPayload = parsedPayloads.find((p) => p.method === "initialize");
    const toolsListPayload = parsedPayloads.find((p) => p.method === "tools/list");
    expect(initPayload).toBeDefined();
    expect(toolsListPayload).toBeDefined();

    const missingAcceptRes = await postStatelessMcp(initPayload, "application/json");
    expect(missingAcceptRes.status).toBe(406);

    const initRes = await postStatelessMcp(initPayload, MCP_ACCEPT_HEADER);
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result?: { serverInfo?: { name?: string } } };
    expect(initJson.result?.serverInfo?.name).toBe(EXPECTED_SERVER_NAME);

    const toolsRes = await postStatelessMcp(toolsListPayload, MCP_ACCEPT_HEADER);
    expect(toolsRes.status).toBe(200);
    const toolsJson = (await toolsRes.json()) as { result?: { tools?: Array<{ name: string }> } };
    expect(toolsJson.result?.tools).toHaveLength(EXPECTED_DEFAULT_TOOL_COUNT);
    const toolNames = (toolsJson.result?.tools ?? []).map((t) => t.name);
    for (const keyedTool of FORBIDDEN_KEYED_TOOLS) {
      expect(toolNames).not.toContain(keyedTool);
    }
  });
});
