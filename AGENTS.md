# AGENTS.md — `german-open-data-mcp`

Dual-runtime TypeScript MCP server wrapping open German & EU public APIs:
1. **Cloudflare Workers (`src/worker.ts`)** — stateless remote Streamable HTTP MCP server (`/mcp`, `/healthz`), zero-install primary target.
2. **Node.js 20+ CLI (`src/cli.ts`)** — `npx`-ready `german-open-data-mcp` binary supporting `stdio` and local Streamable HTTP.

Exposes **16 zero-key tools** across 5 default packs (`geo`, `weather`, `mobility`, `business`, `civic`) plus **3 opt-in keyed tools** (`keyed` pack, off by default unless unlocked via caller `X-*-Api-Key` HTTP headers or local env vars) and the `de://status` resource.

## Spec Pointers (Load Only What Your Task Touches)

- **Module graph, build order, directory layout & canonical `ToolDefinition` snippet**: read [CAPABILITY-MAP.md](./CAPABILITY-MAP.md). Build order: `mcp-core` → `pack-*` (parallel) → `server-cli` → `cloud-worker`.
- **HTTP client, TTL/edge cache, per-host rate limiter, response truncator, config & registry (`src/core/**`)**: read [SPEC-mcp-core.md](./SPEC-mcp-core.md).
- **PLZ postcodes, Photon geocoding, public & school holidays (`src/packs/geo-calendar/**`, pack `geo`)**: read [SPEC-pack-geo-calendar.md](./SPEC-pack-geo-calendar.md).
- **DWD/BrightSky weather, NINA warnings, river levels, UBA air quality, food recalls & Foreign Office travel (`src/packs/weather-safety/**`, pack `weather`)**: read [SPEC-pack-weather-safety.md](./SPEC-pack-weather-safety.md).
- **Autobahn traffic & SMARD electricity grid (`src/packs/mobility-energy/**`, pack `mobility`)**: read [SPEC-pack-mobility-energy.md](./SPEC-pack-mobility-energy.md).
- **ECB exchange rates, EU VIES VAT, Tagesschau news & Abgeordnetenwatch (`src/packs/business-civic/**`, packs `business` + `civic`)**: read [SPEC-pack-business-civic.md](./SPEC-pack-business-civic.md).
- **Opt-in keyed tools — Tankerkönig, Bundestag DIP, Lobbyregister (`src/packs/keyed-optional/**`, pack `keyed`)**: read [SPEC-pack-keyed-optional.md](./SPEC-pack-keyed-optional.md).
- **Shared `createMcpServer()`, `de://status` resource, Node CLI flags & client setup docs (`src/server.ts`, `src/cli.ts`, `README.md`)**: read [SPEC-server-cli.md](./SPEC-server-cli.md).
- **Cloudflare Workers fetch handler, CORS, IP rate limiting, Edge Cache & GitHub Actions CI/CD (`src/worker.ts`, `wrangler.jsonc`, `.github/workflows/**`)**: read [SPEC-cloudflare-worker.md](./SPEC-cloudflare-worker.md).

## Cross-Cutting Invariants

### 1. Web-Standard Runtime Boundary
- Write `src/core/**`, `src/packs/**`, and `src/server.ts` using strictly Web-Standard APIs (`fetch`, `URL`, `Headers`, `AbortSignal.timeout`, `crypto.subtle`).
- Confine `node:*` imports, `process.argv`, and `process.env` access exclusively to `src/cli.ts` so Cloudflare Workers and Node.js 20+ execute the exact same core and pack code.

### 2. Transport & Protocol Hygiene
- **`stdio` transport:** Reserve `stdout` exclusively for MCP JSON-RPC frames. Write all logs and diagnostics to `stderr` (`console.error`).
- **Cloudflare Workers transport:** Run `WebStandardStreamableHTTPServerTransport` in stateless per-request mode (`sessionIdGenerator: undefined`), building a request-scoped `McpServer` from `resolveRequestConfig(...)` on each request. Reject request bodies over `64 KB` (`413`) and enforce per-IP rate limiting (`CF-Connecting-IP`, 60 req/min → `429` with `Retry-After`).

### 3. Keyed Pack Isolation & Secret Hygiene
- Register keyed tools (`de_fuel_prices`, `de_bundestag_bills`, `de_lobbyregister`) **only** when the `keyed` pack is enabled and the caller provides the matching `X-*-Api-Key` header or local env var. Configure zero keyed-pack secrets on the hosted Cloudflare Worker; list unconfigured keyed tools under `availableWithKey` (`{ tool, headerName, envVar, docsUrl }`) in `de://status`.
- Key in-memory LRU cache entries for keyed requests with a Web Crypto SHA-256 fingerprint of the caller's API key (never the raw key). Bypass Cloudflare `caches.default` completely for keyed requests; use `caches.default` strictly for zero-key public `GET` requests.
- Redact `apikey`, `api_key`, `key` query params and `Authorization`, `X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, and `X-Lobbyregister-Api-Key` headers from all errors, logs, and status outputs. Commit zero `.env` files or real credentials.

### 4. Tool Contract & Upstream Politeness
- Keep runtime dependencies limited to `@modelcontextprotocol/sdk` and `zod`. Ask before adding any new runtime dependency, database/auth layer, or state-mutating tool.
- Validate all tool inputs and upstream payloads with `zod`, converting upstream HTTP failures, timeouts, and schema mismatches into structured `isError: true` MCP tool results with actionable hints.
- Set `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }` on every tool.
- Route all upstream calls through `mcp-core` (`requestTimeoutMs` default 8,000 ms, descriptive `User-Agent`, per-host token buckets including `www.tagesschau.de` ≤ 50 req/60 min and `www.abgeordnetenwatch.de` ≤ 25 req/1 min).
- Strip raw HTML and unused media arrays, keep serialized responses within `maxResponseChars` (16,000 chars) via `formatToolResult`, and attach `{ source, retrievedAt, cached }` attribution on every response.

### 5. Cloudflare Workers Configuration
- Keep `compatibility_date` current in `wrangler.jsonc`, set both `observability.enabled` and `observability.traces.enabled` to `true`, and regenerate types with `npx wrangler types` if bindings change.

### 6. PR Slicing & Commit Hygiene
- Ship **one upstream tool/API per PR** (aim for ≤ 500 changed lines excluding `tests/fixtures/**`). Split upstream schema/normalization helpers into a sibling `*-normalize.ts` file once a tool module approaches ~350 lines.
- Keep **one unit test file per tool** with small, focused `it(...)` blocks (one behavior per test so an early failure does not mask later checks).
- Write a concise 2–4 bullet commit and PR body for non-trivial changes documenting upstream quirks and design tradeoffs (TTL choices, index/enum remapping, lookback windows, sentinel values).

## Verification & Completion Criteria

Once `package.json` is scaffolded (see [CAPABILITY-MAP.md](./CAPABILITY-MAP.md) for the script contract):

- **Typecheck:** `npm run typecheck` (`tsc --noEmit`)
- **Lint:** `npm run lint` (`eslint .`)
- **Unit & integration tests:** `npm test` (`vitest run`)
- **Coverage gate:** `npm run test:coverage` (≥ 85% line coverage across `src/core/**` and `src/packs/**`)
- **CLI bundle:** `npm run build` (`tsup` → executable `dist/cli.js` with `#!/usr/bin/env node`)
- **Worker bundle dry-run:** `npx wrangler deploy --dry-run` (verifies zero Node-polyfill errors)

A task is complete only when:
1. Every new or modified tool/core module has unit & contract tests against recorded JSON fixtures in `tests/fixtures/` (`vi.stubGlobal("fetch", ...)`), plus `InMemoryTransport` or Worker integration tests in `tests/integration/` whenever registration, headers, caching, or transports change.
2. All failing tests are fixed at the root cause (never skipped or deleted) and line coverage across `src/core/**` and `src/packs/**` remains ≥ 85%.
3. `npm run typecheck`, `npm run lint`, `npm test`, and (when runtime/worker code changes) `npx wrangler deploy --dry-run` pass cleanly.
