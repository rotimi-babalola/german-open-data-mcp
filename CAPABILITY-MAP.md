# Capability Map: `opende-mcp`

Zero-install Cloudflare Workers remote MCP server and `npx`-ready TypeScript CLI wrapping open German & EU government/public APIs with a zero-key core, default-off opt-in keyed packs (unlocked via user HTTP headers on the cloud or local env vars), TTL/edge caching, rate-limit hygiene, and `stdio` + Streamable HTTP transports.

## Module Table

| Module ID | Responsibility | Depends on | Spec |
|---|---|---|---|
| `mcp-core` | Shared HTTP client (timeout, TTL cache, per-host rate limiter), `zod` validation, LLM response formatter/truncator, pack registry, CLI & env config parser | — | [SPEC-mcp-core.md](./SPEC-mcp-core.md) |
| `pack-geo-calendar` | Geo & holiday tools (`openplzapi.org`, `photon.komoot.io`, `feiertage-api.de`, `mehr-schulferien.de`, `openholidaysapi.org`) | `mcp-core` | [SPEC-pack-geo-calendar.md](./SPEC-pack-geo-calendar.md) |
| `pack-weather-safety` | Weather, warnings, environment, recalls & travel tools (`brightsky.dev`, `warnung.bund.de`, `pegelonline.wsv.de`, `umweltbundesamt.de`, `lebensmittelwarnung.de`, `auswaertiges-amt.de`) | `mcp-core` | [SPEC-pack-weather-safety.md](./SPEC-pack-weather-safety.md) |
| `pack-mobility-energy` | Autobahn & electricity grid tools (`verkehr.autobahn.de`, `smard.de`) | `mcp-core` | [SPEC-pack-mobility-energy.md](./SPEC-pack-mobility-energy.md) |
| `pack-business-civic` | Finance, VAT, news & civic tools (`frankfurter.dev`, EU VIES, `tagesschau.de/api2u`, `abgeordnetenwatch.de`) | `mcp-core` | [SPEC-pack-business-civic.md](./SPEC-pack-business-civic.md) |
| `pack-keyed-optional` | Env-gated tools (`tankerkoenig.de`, `dip.bundestag.de`, `lobbyregister.bundestag.de`) | `mcp-core` | [SPEC-pack-keyed-optional.md](./SPEC-pack-keyed-optional.md) |
| `server-cli` | Shared runtime-agnostic `createMcpServer()` (`de://status` resource), `npx`-ready TypeScript CLI binary (`stdio` + local Streamable HTTP), client setup docs (hosted cloud URL first, plus local `npx` for Antigravity, Claude Desktop, Cursor) | `mcp-core`, all `pack-*` | [SPEC-server-cli.md](./SPEC-server-cli.md) |
| `cloud-worker` | Hosted Cloudflare Workers remote MCP server (`WebStandardStreamableHTTPServerTransport`), per-request `X-*-Api-Key` header unlock, CORS, per-IP rate limiting, Edge Cache, and GitHub Actions CD | `mcp-core`, all `pack-*`, `server-cli` | [SPEC-cloudflare-worker.md](./SPEC-cloudflare-worker.md) |

**Build order:** `mcp-core` → `pack-geo-calendar`, `pack-weather-safety`, `pack-mobility-energy`, `pack-business-civic`, `pack-keyed-optional` (parallel) → `server-cli` → `cloud-worker`

---

## Shared Project Architecture & Conventions

### Tech Stack
- **Runtimes:** Cloudflare Workers (V8 Web Standards — primary zero-install cloud host) & Node.js 20+ (local CLI, native `fetch`, ESM `"type": "module"`)
- **Language:** TypeScript 5+ (`strict: true`); `src/core/**`, `src/packs/**`, and `src/server.ts` MUST use strictly Web-Standard APIs (`fetch`, `URL`, `Headers`, `AbortSignal.timeout`, `crypto.subtle`) with zero `node:*` imports so they run identically in Workers and Node
- **MCP SDK:** `@modelcontextprotocol/sdk` (`McpServer`, `WebStandardStreamableHTTPServerTransport`, `StdioServerTransport`, `StreamableHTTPServerTransport`)
- **Schema Validation:** `zod` (used both for MCP tool input schemas and external API payload validation)
- **Cloud Hosting & Deploy:** Cloudflare Workers (`wrangler` dev/deploy + Edge `caches.default`, automated via GitHub Actions)
- **Build / Bundling:** `tsup` (builds clean ESM CLI binary with shebang `#!/usr/bin/env node` + type declarations)
- **Testing:** `vitest` (unit + mocked upstream contract tests + MCP `InMemoryTransport` & Worker integration tests)
- **Linting / Formatting:** ESLint + Prettier

### Commands
```bash
Dev (stdio):  npm run dev               # tsx src/cli.ts
Dev (http):   npm run dev:http          # tsx src/cli.ts --transport http --port 3333
Dev (worker): npm run dev:worker        # wrangler dev
Deploy:       npm run deploy:worker     # wrangler deploy
Build:        npm run build             # tsup
Typecheck:    npm run typecheck         # tsc --noEmit
Lint:         npm run lint              # eslint .
Test:         npm test                  # vitest run
Test Watch:   npm run test:watch        # vitest
Coverage:     npm run test:coverage     # vitest run --coverage
Inspect:      npm run inspect           # npx @modelcontextprotocol/inspector node dist/cli.js
```

### Project Structure
```text
.github/workflows/
├── ci.yml                     # Lint, typecheck, coverage >=85%, build, wrangler dry-run
└── deploy-cloudflare.yml      # Automated Cloudflare Workers deployment + live smoke test
wrangler.jsonc                 # Cloudflare Workers configuration (zero server-side API keys)
src/
├── core/                      # mcp-core: Web-Standard http client, cache, rate limiter, formatting, registry, config
│   ├── http.ts
│   ├── cache.ts
│   ├── rate-limiter.ts
│   ├── format.ts
│   ├── config.ts
│   └── registry.ts
├── packs/
│   ├── geo-calendar/          # openplzapi, photon, feiertage, mehr-schulferien, openholidays
│   ├── weather-safety/        # brightsky, nina, pegelonline, uba, lebensmittelwarnung, auswaertiges-amt
│   ├── mobility-energy/       # verkehr.autobahn.de, smard.de
│   ├── business-civic/        # frankfurter, eu vies, tagesschau, abgeordnetenwatch
│   └── keyed-optional/        # tankerkoenig, bundestag dip, lobbyregister
├── server.ts                  # Runtime-agnostic createMcpServer(), pack registration, de://status resource
├── worker.ts                  # Cloudflare Workers fetch entrypoint (/mcp, /healthz, CORS, IP rate limit)
└── cli.ts                     # Node CLI entry point (stdio + local Streamable HTTP)
tests/
├── fixtures/                  # Recorded upstream JSON fixtures per API
├── unit/                      # Core & per-pack unit/contract tests
└── integration/               # End-to-end InMemoryTransport, Node HTTP, and Cloudflare Worker tests
```

### Code Style
- Every tool must set MCP tool annotations `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }`.
- Never write logs to `stdout` when running over `stdio` transport (stdout is reserved strictly for JSON-RPC frames; use `console.error` / structured stderr logger).
- Return normalized, compact payloads (drop verbose HTML/unused fields, enforce a default max result count + byte budget) so LLM context windows stay clean.
- Always surface upstream source attribution (`source`, `retrievedAt`, `cached`) in tool responses.

```ts
// Example tool registration pattern
import { z } from "zod";
import type { ToolDefinition } from "../../core/registry.js";
import { formatToolResult } from "../../core/format.js";

export const lookupPostcodeTool: ToolDefinition = {
  name: "de_lookup_postcode",
  pack: "geo",
  title: "German Postcode & Locality Lookup",
  description:
    "Look up German postal codes (PLZ), municipalities, federal states, and streets via OpenPLZ.",
  inputSchema: {
    postalCode: z.string().regex(/^\d{2,5}$/).optional().describe("2–5 digit German postcode (PLZ)"),
    locality: z.string().min(2).optional().describe("City or town name, e.g. 'München'"),
    street: z.string().min(2).optional().describe("Optional street name filter"),
    limit: z.number().int().min(1).max(50).default(15),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async execute(input, ctx) {
    // validate, call ctx.http.getJson(...), normalize, return formatToolResult(...)
    return formatToolResult({ source: "openplzapi.org", data: input });
  },
};
```

### Testing Strategy
- **Unit & contract tests (`tests/unit/`):** Test `mcp-core` (TTL cache expiry, per-host rate limiter, timeout/abort handling, payload truncation, CLI flag/env parsing) and every tool handler against mocked fixtures (`vi.stubGlobal("fetch", ...)`).
- **MCP integration tests (`tests/integration/`):** Connect an MCP `Client` to `createMcpServer()` using `InMemoryTransport`, verify `listTools()` respects `--packs` and env-key gating, call tools end-to-end with mocked fetch, and read `de://status`.
- **Coverage target:** >= 85% line coverage across `src/core/**` and `src/packs/**`.

### Boundaries
- **Always do:**
  - Validate every tool input and upstream payload with `zod`.
  - Keep `src/core/**`, `src/packs/**`, and `src/server.ts` 100% Web-Standard (confine `node:*` imports and `process.argv` to `src/cli.ts`) so Cloudflare Workers and Node 20+ share the exact same runtime code.
  - Keep `stdout` completely clean in `stdio` mode (logs go exclusively to `stderr`).
  - Enforce timeouts (default 8s), TTL/edge caching (with SHA-256 key-fingerprinted isolation for keyed requests), and fair-use per-host & per-IP rate limits.
  - Run `npm run typecheck`, `npm run lint`, and `npm test` before completing any task.
- **Ask first:**
  - Adding non-read-only tools or state-mutating endpoints.
  - Adding new external runtime dependencies beyond `@modelcontextprotocol/sdk` and `zod`.
  - Publishing to npm or adding remote OAuth / database layers.
- **Never do:**
  - Log, echo, or share across users via edge cache any API keys—whether from env vars (`TANKERKOENIG_API_KEY`, `BUNDESTAG_DIP_API_KEY`, `LOBBYREGISTER_API_KEY`) or user HTTP headers (`X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, `X-Lobbyregister-Api-Key`).
  - Store server-side API keys for `pack-keyed-optional` on the public Cloudflare Worker (keyed tools stay off by default unless the caller sends their own header).
  - Write to `stdout` in `stdio` mode.
  - Commit `.env` files or real credentials.
  - Delete or skip failing tests.
