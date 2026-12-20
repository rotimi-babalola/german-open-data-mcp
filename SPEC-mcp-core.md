# Spec: `mcp-core`

**Module ID:** `mcp-core` (depends on: none)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Provide the shared runtime backbone used by every tool pack: polite HTTP fetching with TTL caching, per-host rate limiting, timeouts, `zod` validation, compact LLM-friendly response formatting with truncation guards, CLI/env configuration parsing, and a strongly typed toolpack registry.

## Core Components & Boundary Contracts

### 1. Configuration (`src/core/config.ts`)
```ts
export type PackName =
  | "geo"
  | "weather"
  | "mobility"
  | "business"
  | "civic"
  | "keyed";

export interface ServerConfig {
  transport: "stdio" | "http";
  port: number;                   // default 3333 (used only for http)
  host: string;                   // default "127.0.0.1"
  enabledPacks: Set<PackName>;    // parsed from --packs / DE_MCP_PACKS (default: all)
  requestTimeoutMs: number;       // default 8000
  maxResponseChars: number;       // default 16000
  keys: {
    tankerkoenig?: string;        // process.env.TANKERKOENIG_API_KEY
    bundestagDip?: string;        // process.env.BUNDESTAG_DIP_API_KEY
    lobbyregister?: string;       // process.env.LOBBYREGISTER_API_KEY
  };
}
```
- **Runtime-agnostic request config (`resolveRequestConfig`):** Pure Web-Standard function (zero `process` access) accepting optional base env/vars, incoming HTTP `Headers`, and URL query string (`?packs=geo,weather`) so Cloudflare Workers (`src/worker.ts`) and Node HTTP mode construct per-request `ServerConfig` identically.
- **Per-request HTTP headers (case-insensitive):**
  - `X-Tankerkoenig-Api-Key` → `keys.tankerkoenig`
  - `X-Bundestag-Dip-Api-Key` → `keys.bundestagDip`
  - `X-Lobbyregister-Api-Key` → `keys.lobbyregister`
  - `X-Mcp-Packs` (or `?packs=` query param) → `enabledPacks`
- **Node CLI parser (`parseCliConfig`):** Parses `--packs <csv|all>`, `--transport <stdio|http>`, `--port <num>`, `--host <addr>`, `--help`, `--version` with env fallbacks `DE_MCP_PACKS`, `DE_MCP_TRANSPORT`, `DE_MCP_PORT`.

### 2. HTTP Client, TTL Cache & Per-Host Rate Limiter (`src/core/http.ts`, `cache.ts`, `rate-limiter.ts`)
```ts
export interface FetchOptions {
  ttlSeconds?: number;            // default 300; 0 disables cache
  timeoutMs?: number;             // default config.requestTimeoutMs
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: unknown;
  cacheKey?: string;
}

export interface FetchJsonOptions<T> extends FetchOptions {
  schema: z.ZodType<T>;
}

export interface FetchTextOptions<T = string> extends FetchOptions {
  schema?: z.ZodType<T>;          // optional transform/validator run before caching
}

export interface FetchResult<T> {
  data: T;
  cached: boolean;
  retrievedAt: string;
}
```
- **Web-Standard Runtime Compatibility:** `src/core/**` uses strictly Web-Standard APIs (`fetch`, `URL`, `Headers`, `AbortSignal.timeout`, `crypto.subtle`) with zero `node:*` imports so it runs identically on Cloudflare Workers and Node.js 20+.
- **User-Agent:** Sends descriptive `german-open-data-mcp/<version> (+https://github.com/...)` header so public German APIs can identify traffic politely.
- **In-memory LRU + TTL Cache & Optional Cloudflare Edge Cache:** Bounded (max 500 entries) with automatic expiry; caches GET responses (JSON via `fetchJson` and XML/text via `fetchText`, always validated against the provided schema before writing to cache) and opt-in POST responses (e.g., VIES). When running on Cloudflare Workers, public **zero-key** GET requests also consult Cloudflare `caches.default` (respecting `ttlSeconds`) to survive cold starts and shield upstream APIs across isolates.
- **Keyed Cache Isolation:** When a request uses an API key (from env or user HTTP header), `cacheKey` MUST incorporate a non-reversible Web Crypto SHA-256 fingerprint of the key (never the raw key), and keyed responses MUST NEVER be read from or written to shared Cloudflare `caches.default`—preventing cross-user cache leakage.
- **Per-Host Token Bucket Rate Limiter:** Protects upstream fair-use ceilings:
  - `www.tagesschau.de`: max 50 req / 60 min (safely below 60/hr limit)
  - `www.abgeordnetenwatch.de`: max 25 req / 1 min (below 30/min limit)
  - Default host cap: 60 req / 1 min
  - When rate-limited, returns a structured `RateLimitError` telling the LLM how long to wait rather than spamming upstream.
- **Error hygiene:** Strips any query parameters named `apikey`, `api_key`, `key`, and any `Authorization`, `x-tankerkoenig-api-key`, `x-bundestag-dip-api-key`, or `x-lobbyregister-api-key` headers before formatting error messages or stderr logs.

### 3. Response Formatter (`src/core/format.ts`)
- Produces standard MCP `CallToolResult`: `{ content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], isError?: boolean }`.
- Enforces `maxResponseChars` (default 16,000 chars): if serialized output exceeds the budget, truncates array fields cleanly and appends `truncated: true` + `hint` advising tighter filters.
- Converts upstream timeouts, HTTP 4xx/5xx, and `zod` schema mismatches into clean `isError: true` MCP tool responses with actionable hints (never unhandled promise rejections).

### 4. Pack & Tool Registry (`src/core/registry.ts`)
- Defines `ToolPack` (`id`, `description`, `tools: ToolDefinition[]`) and `ToolDefinition` (including optional `requiresKeyEnv?: string`, `requiresKeyHeader?: string`, `docsUrl?: string`) and registers active packs onto `McpServer`.
- Tracks enabled vs. skipped tools/packs so `de://status` can report exact availability (`availableWithKey: { tool, envVar, headerName, docsUrl }[]`) without leaking any secret values.

## Testing & Success Criteria
- Unit tests verify:
  - TTL cache hit/miss, expiry, LRU eviction at max capacity, and SHA-256 key-fingerprinted isolation for keyed requests.
  - Per-host rate limiter enforces Tagesschau / Abgeordnetenwatch caps and recovers after window reset.
  - Error sanitizer never leaks `apikey=...`, `Authorization`, or `X-*-Api-Key` header values.
  - Truncator keeps output ≤ `maxResponseChars` and preserves valid JSON.
  - Config parser handles CLI flags (`--packs geo,weather`, `--transport http --port 4000`, invalid flags, env var precedence) AND runtime-agnostic `resolveRequestConfig` (`X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, `X-Lobbyregister-Api-Key`, `X-Mcp-Packs`, `?packs=`).
