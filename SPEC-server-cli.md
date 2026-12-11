# Spec: `server-cli`

**Module ID:** `server-cli` (depends on: `mcp-core`, `pack-geo-calendar`, `pack-weather-safety`, `pack-mobility-energy`, `pack-business-civic`, `pack-keyed-optional`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Package all packs into an `npx`-ready TypeScript CLI and MCP server (`german-open-data-mcp`) supporting both local `stdio` and optional Streamable HTTP transports, a live `de://status` resource, and copy-paste client setup documentation for Antigravity, Claude Desktop, and Cursor.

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
- **Tools:** Registers all active tools from enabled packs (16 zero-key tools by default + up to 3 keyed tools when env vars are set).
- **Resources:**
  - `de://status` (`application/json`): Reports server version, active packs, registered tool names, cache stats, and unconfigured optional keyed packs (env var name + official docs URL — never secret values).
- **Transports:**
  - `stdio`: Connects `StdioServerTransport`; guarantees zero non-protocol writes to `stdout`; graceful shutdown on `SIGINT`/`SIGTERM`.
  - `http`: Starts Node `http.Server` serving Streamable HTTP MCP endpoint at `/mcp` plus `GET /healthz` returning `{ status: "ok", tools: <count> }`.

## Documentation (`README.md`)
Must include ready-to-paste config snippets for:
1. **Antigravity** (`mcp_config.json`)
2. **Claude Desktop** (`claude_desktop_config.json`)
3. **Cursor** (`.cursor/mcp.json`)
4. **Optional API key setup** (links to free registration for Tankerkönig, Bundestag DIP, Lobbyregister)
5. **Pack filtering examples** (`--packs geo,weather`) for minimal token overhead.

## Testing & Success Criteria
- Integration tests (`tests/integration/mcp-server.test.ts`) using `@modelcontextprotocol/sdk`'s `InMemoryTransport`:
  - Default zero-key server registers exactly 16 tools and responds cleanly to `tools/list` and `resources/read` (`de://status`).
  - `--packs geo,mobility` registers only the 6 tools from `geo` and `mobility`.
  - Setting `TANKERKOENIG_API_KEY=test-key` registers 17 tools including `de_fuel_prices`.
  - Calling a tool end-to-end (e.g., `de_public_holidays` with mocked fetch) returns valid `CallToolResult` JSON with `source` and `cached` metadata.
- HTTP transport smoke test starts server on an ephemeral port (`port: 0`), verifies `GET /healthz` returns HTTP 200, and closes cleanly.
- `npm run build` produces executable `dist/cli.js` with shebang (`#!/usr/bin/env node`), and `node dist/cli.js --help` exits 0 without errors.
