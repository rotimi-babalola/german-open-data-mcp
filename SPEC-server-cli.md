# Spec: `server-cli`

**Module ID:** `server-cli` (depends on: `mcp-core`, `pack-geo-calendar`, `pack-weather-safety`, `pack-mobility-energy`, `pack-business-civic`, `pack-keyed-optional`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Assemble the shared, runtime-agnostic `createMcpServer()` (`src/server.ts`) reused by both the hosted Cloudflare Workers server ([SPEC-cloudflare-worker.md](./SPEC-cloudflare-worker.md)) and the `npx`-ready local CLI (`german-open-data-mcp`), expose the live `de://status` resource, and provide copy-paste client setup documentation (hosted remote URL first, plus local `npx` fallback) for Antigravity, Claude Desktop, and Cursor.

## CLI Interface & Packaging
- **Binary:** `"bin": { "german-open-data-mcp": "dist/cli.js" }` in `package.json` (`files: ["dist", "README.md", "LICENSE"]`).
- **Usage:**
  ```bash
  # Zero-key default (stdio)
  npx -y german-open-data-mcp

  # Select specific packs to keep context lean
  npx -y german-open-data-mcp --packs geo,weather,mobility

  # Streamable HTTP transport for local/remote HTTP clients
  npx -y german-open-data-mcp --transport http --port 3333
  ```
- **Flags:**
  - `--packs <csv|all>`: Comma-separated pack filter (`geo`, `weather`, `mobility`, `business`, `civic`, `keyed`, or `all`). Default: `all`.
  - `--transport <stdio|http>`: Default `stdio`.
  - `--port <number>`: Default `3333` (HTTP mode only).
  - `--host <string>`: Default `127.0.0.1` (HTTP mode only).
  - `--help` / `--version`: Print usage/version and exit 0.

## MCP Server Capabilities
- **Shared Server Factory (`src/server.ts`):** `createMcpServer(config)` MUST remain 100% Web-Standard / runtime-agnostic (zero `node:*` imports) so both `src/cli.ts` and Cloudflare Workers `src/worker.ts` share the exact same tool & resource registration logic.
- **Tools:** Registers all active tools from enabled packs (16 zero-key tools by default + up to 3 keyed tools when env vars or per-request `X-*-Api-Key` headers are provided).
- **Resources:**
  - `de://status` (`application/json`): Reports server version, active packs, registered tool names, cache stats, and unconfigured optional keyed packs (`headerName`, `envVar`, and official docs URL — never secret values).
- **Transports (`src/cli.ts`):**
  - `stdio`: Connects `StdioServerTransport`; guarantees zero non-protocol writes to `stdout`; graceful shutdown on `SIGINT`/`SIGTERM`.
  - `http`: Starts Node `http.Server` serving Streamable HTTP MCP endpoint at `/mcp` (honoring per-request `X-*-Api-Key` headers and `?packs=` / `X-Mcp-Packs`) plus `GET /healthz` returning `{ status: "ok", tools: <count> }`.

## Documentation (`README.md`)
Must include ready-to-paste config snippets with **Zero-Install Hosted Cloud URL first** and local `npx` second:
1. **Zero-Install Cloud Setup (Recommended — Cloudflare Workers `https://.../mcp`):**
   - Ready-to-paste remote MCP config for **Antigravity** (`mcp_config.json`), **Claude Desktop** (`claude_desktop_config.json`), and **Cursor** (`.cursor/mcp.json`)
   - Example `"headers"` snippet showing how users optionally pass `X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, or `X-Lobbyregister-Api-Key` (off by default on the hosted server)
   - Pack filtering via URL query (`https://.../mcp?packs=geo,weather`) for minimal token overhead
2. **Local / Self-Hosted `npx` Setup (Optional Fallback):**
   - Config snippets for Antigravity, Claude Desktop, and Cursor running `npx -y german-open-data-mcp` (`--packs geo,weather`, `--transport http`)
3. **Optional API Key Registration:** Links to free registration for Tankerkönig, Bundestag DIP, and Lobbyregister.

## Testing & Success Criteria
- Integration tests (`tests/integration/mcp-server.test.ts`) using `@modelcontextprotocol/sdk`'s `InMemoryTransport`:
  - Default zero-key server registers exactly 16 tools and responds cleanly to `tools/list` and `resources/read` (`de://status`).
  - `--packs geo,mobility` registers only the 6 tools from `geo` and `mobility`.
  - Setting `TANKERKOENIG_API_KEY=test-key` registers 17 tools including `de_fuel_prices`.
  - Calling a tool end-to-end (e.g., `de_public_holidays` with mocked fetch) returns valid `CallToolResult` JSON with `source` and `cached` metadata.
- HTTP transport smoke test starts server on an ephemeral port (`port: 0`), verifies `GET /healthz` returns HTTP 200, and closes cleanly.
- `npm run build` produces executable `dist/cli.js` with shebang (`#!/usr/bin/env node`), and `node dist/cli.js --help` exits 0 without errors.
