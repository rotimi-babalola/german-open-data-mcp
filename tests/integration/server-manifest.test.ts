import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { KEY_ENV_VARS, KEY_HEADERS, PACKS_HEADER } from "../../src/core/config.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "../../src/core/http.js";
import { SERVER_NAME } from "../../src/server.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER_JSON_PATH = resolve(REPO_ROOT, "server.json");
const PACKAGE_JSON_PATH = resolve(REPO_ROOT, "package.json");

const EXPECTED_SCHEMA_URL =
  "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
const EXPECTED_REMOTE_URL = "https://opende.dev/mcp";
const EXPECTED_WEBSITE_URL = "https://opende.dev";

const KeyValueInputSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    isRequired: z.boolean(),
    isSecret: z.boolean(),
  })
  .strict();

const RemoteTransportSchema = z
  .object({
    type: z.enum(["streamable-http", "sse"]),
    url: z.string().url(),
    headers: z.array(KeyValueInputSchema).optional(),
  })
  .strict();

const PackageEntrySchema = z
  .object({
    registryType: z.enum(["npm", "pypi", "oci", "nuget", "mcpb"]),
    registryBaseUrl: z.string().url().optional(),
    identifier: z.string().min(1),
    version: z.string().min(1),
    runtimeHint: z.string().min(1).optional(),
    transport: z
      .object({
        type: z.enum(["stdio", "streamable-http", "sse"]),
      })
      .strict(),
    environmentVariables: z.array(KeyValueInputSchema).optional(),
  })
  .strict();

const ServerManifestSchema = z
  .object({
    $schema: z.literal(EXPECTED_SCHEMA_URL),
    name: z.string().regex(/^[a-z0-9.-]+\/[a-z0-9._-]+$/),
    title: z.string().min(1).max(100),
    description: z.string().min(1).max(100),
    websiteUrl: z.string().url(),
    repository: z
      .object({
        url: z.string().url(),
        source: z.literal("github"),
      })
      .strict(),
    version: z.string().min(1),
    remotes: z.array(RemoteTransportSchema).min(1),
    packages: z.array(PackageEntrySchema).min(1),
  })
  .strict();

const PackageIdentitySchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  mcpName: z.string().min(1),
});

function loadManifests() {
  const server = ServerManifestSchema.parse(
    JSON.parse(readFileSync(SERVER_JSON_PATH, "utf8")) as unknown,
  );
  const pkg = PackageIdentitySchema.parse(
    JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8")) as unknown,
  );
  return { server, pkg };
}

describe("MCP Registry server.json manifest contract", () => {
  it("matches the official schema shape, package.json mcpName/version, and repository URLs", () => {
    const { server, pkg } = loadManifests();

    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.version).toBe(DEFAULT_VERSION);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.websiteUrl).toBe(EXPECTED_WEBSITE_URL);
    expect(server.repository).toEqual({
      url: PROJECT_REPO_URL,
      source: "github",
    });
  });

  it("declares the hosted Streamable HTTP remote endpoint with optional pack and keyed headers", () => {
    const { server } = loadManifests();
    const remote = server.remotes[0];

    expect(remote).toBeDefined();
    expect(remote?.type).toBe("streamable-http");
    expect(remote?.url).toBe(EXPECTED_REMOTE_URL);

    const headers = remote?.headers ?? [];
    const headerByName = new Map(headers.map((entry) => [entry.name, entry]));

    expect(headerByName.get(PACKS_HEADER)).toMatchObject({
      isRequired: false,
      isSecret: false,
    });

    for (const keyHeader of Object.values(KEY_HEADERS)) {
      expect(headerByName.get(keyHeader)).toMatchObject({
        isRequired: false,
        isSecret: true,
      });
    }
  });

  it("declares the npm stdio package matching package.json with optional pack and keyed env vars", () => {
    const { server, pkg } = loadManifests();
    const npmPkg = server.packages.find((entry) => entry.registryType === "npm");

    expect(npmPkg).toBeDefined();
    expect(npmPkg?.registryBaseUrl).toBe("https://registry.npmjs.org");
    expect(npmPkg?.identifier).toBe(SERVER_NAME);
    expect(npmPkg?.identifier).toBe(pkg.name);
    expect(npmPkg?.version).toBe(pkg.version);
    expect(npmPkg?.runtimeHint).toBe("npx");
    expect(npmPkg?.transport).toEqual({ type: "stdio" });

    const envVars = npmPkg?.environmentVariables ?? [];
    const envByName = new Map(envVars.map((entry) => [entry.name, entry]));

    expect(envByName.get("DE_MCP_PACKS")).toMatchObject({
      isRequired: false,
      isSecret: false,
    });

    for (const keyEnvVar of Object.values(KEY_ENV_VARS)) {
      expect(envByName.get(keyEnvVar)).toMatchObject({
        isRequired: false,
        isSecret: true,
      });
    }
  });
});
