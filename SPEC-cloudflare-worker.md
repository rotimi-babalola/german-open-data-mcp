# Spec: `cloud-worker`

**Module ID:** `cloud-worker` (depends on: `mcp-core`, `pack-geo-calendar`, `pack-weather-safety`, `pack-mobility-energy`, `pack-business-civic`, `pack-keyed-optional`, `server-cli`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Host `german-open-data-mcp` on **Cloudflare Workers** as a zero-install, publicly accessible remote MCP server (`https://<worker-domain>/mcp`) so users can connect directly from Antigravity, Claude Desktop, Cursor, or any MCP client by URL—without installing Node.js or running any local process.

## Runtime & Transport (`src/worker.ts`, `wrangler.jsonc`)
- **Runtime:** Cloudflare Workers (V8 Web Standards runtime) configured via `wrangler.jsonc` (`name: "german-open-data-mcp"`, `main: "src/worker.ts"`).
- **MCP Transport:** `@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js` (`WebStandardStreamableHTTPServerTransport`) running in **stateless per-request mode** (`sessionIdGenerator: undefined`), creating a lightweight request-scoped `McpServer` via `createMcpServer(requestConfig)` on each incoming request.
- **Zero Extra Runtime Dependencies:** Reuses the shared Web-Standard `mcp-core`, `packs/*`, and `createMcpServer()` directly—no Durable Objects or additional runtime packages beyond `@modelcontextprotocol/sdk` and `zod` are required.

## Endpoints
- **`/mcp` (Streamable HTTP MCP endpoint):**
  - `OPTIONS /mcp`: Returns `204 No Content` with CORS preflight headers.
  - `POST /mcp` (plus stateless `GET` / `DELETE` handling per MCP Streamable HTTP spec, returning proper JSON-RPC responses or `405 Method Not Allowed` for unsupported stateful streams).
  - Supports pack filtering via `?packs=geo,weather` query parameter or `X-Mcp-Packs: geo,weather` header (defaults to `all`).
- **`GET /healthz`:** Returns HTTP `200` JSON: `{ status: "ok", runtime: "cloudflare-workers", version: "<pkg.version>", defaultTools: 16 }`.
- **`GET /`:** Returns a lightweight JSON discovery document (`name`, `version`, `mcpEndpoint: "/mcp"`, `healthEndpoint: "/healthz"`, `docsUrl`) so visiting the Worker URL in a browser clearly explains how to connect.

## Keyed Tools Policy (Off by Default; User Keys via Request Headers)
- **Zero Server-Side Keys:** No `TANKERKOENIG_API_KEY`, `BUNDESTAG_DIP_API_KEY`, or `LOBBYREGISTER_API_KEY` secrets or vars are configured on the hosted Cloudflare Worker.
- **Default Unauthenticated Behavior:** Requests without API key headers expose strictly the **16 zero-key tools**. The `de://status` resource lists all 3 keyed tools under `availableWithKey` with `{ tool, headerName, envVar, docsUrl }` (never any secret values).
- **Caller-Supplied HTTP Headers (case-insensitive):**
  - `X-Tankerkoenig-Api-Key` → unlocks `de_fuel_prices` for that request only
  - `X-Bundestag-Dip-Api-Key` → unlocks `de_bundestag_bills` for that request only
  - `X-Lobbyregister-Api-Key` → unlocks `de_lobbyregister` for that request only
- **Strict Cross-User Cache & Secret Isolation:**
  - Keyed tool upstream fetches MUST NEVER read from or write to Cloudflare's shared `caches.default`.
  - In-isolate LRU cache keys for keyed tools MUST include a Web Crypto SHA-256 fingerprint of the caller's API key (never the raw key) so callers without a key or with a different/invalid key can never read another user's cached payload.
  - All `X-*-Api-Key` header values are redacted from error messages, logs, and `de://status`.

## Public Cloud Hardening & Edge Caching
- **CORS:**
  - `Access-Control-Allow-Origin: *`
  - `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`
  - `Access-Control-Allow-Headers: Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Tankerkoenig-Api-Key, X-Bundestag-Dip-Api-Key, X-Lobbyregister-Api-Key, X-Mcp-Packs`
  - `Access-Control-Expose-Headers: Mcp-Session-Id`
- **Request Body Guard:** Reject request payloads larger than `64 KB` with HTTP `413 Payload Too Large` before parsing JSON.
- **Per-IP Rate Limiting:** Enforce a per-client-IP token bucket keyed by `CF-Connecting-IP` (default `60 req / 1 min` per IP, returning HTTP `429 Too Many Requests` with `Retry-After`) in addition to `mcp-core`'s per-upstream-host rate limiter (`tagesschau.de` <= 50/hr, `abgeordnetenwatch.de` <= 25/min).
- **Two-Tier Edge Cache for Zero-Key Requests:** Public zero-key upstream `GET` calls check the in-isolate LRU+TTL cache first, then Cloudflare `caches.default` (respecting `ttlSeconds` via `Cache-Control: public, max-age=<ttlSeconds>`), protecting upstream German public APIs across cold starts and isolates.

## CI/CD & Automated Deployment
- **`.github/workflows/ci.yml`:** Runs on every PR and push to `main`: `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test:coverage` (>= 85%), `npm run build`, and `npx wrangler deploy --dry-run`.
- **`.github/workflows/deploy-cloudflare.yml`:** Deploys to Cloudflare Workers on push to `main` (and `workflow_dispatch`) via `cloudflare/wrangler-action@v3` authenticated by `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` GitHub repository secrets (with no keyed-pack secrets configured on Cloudflare). Runs an automated post-deploy smoke test against the live Worker URL verifying `GET /healthz` returns HTTP `200` and an unauthenticated `POST /mcp` (`tools/list`) returns the 16 zero-key tools.

## Testing & Success Criteria
- Integration tests (`tests/integration/worker.test.ts`):
  - Default `POST /mcp` (`tools/list`) without key headers returns exactly **16** zero-key tools, and `de://status` reports all 3 keyed tools in `availableWithKey` with `headerName`, `envVar`, and `docsUrl`.
  - `POST /mcp` with `X-Tankerkoenig-Api-Key: user-key-1` returns **17** tools including `de_fuel_prices` without exposing `"user-key-1"` in `de://status` or error messages.
  - Cross-user isolation: a subsequent/concurrent request without the header still sees only **16** tools, and a request with a different/invalid key cannot read cached `de_fuel_prices` data fetched under `user-key-1`.
  - `?packs=geo,mobility` (and `X-Mcp-Packs: geo,mobility`) registers only the **6** tools from `geo` and `mobility`.
  - `OPTIONS /mcp` returns CORS headers (`204`), oversized bodies (> 64 KB) return `413`, excessive requests from one `CF-Connecting-IP` return `429` with `Retry-After`, and `GET /healthz` returns `200`.
- `npx wrangler deploy --dry-run` bundles `src/worker.ts` cleanly with zero Node-polyfill errors.
