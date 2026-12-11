# Spec: `pack-keyed-optional`

**Module ID:** `pack-keyed-optional` (pack key: `keyed`, depends on: `mcp-core`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Automatically unlock high-value German APIs that require a free personal or documented public API key whenever the caller supplies a key via HTTP request headers (on the hosted Cloudflare Worker / HTTP server) or via local environment variables—while staying **off by default** so zero-key installations and unauthenticated cloud callers stay clean and clutter-free.

## Auto-Registration Rule
- Each tool in this pack declares its required env var (`requiresKeyEnv`), HTTP request header (`requiresKeyHeader`), and official free registration URL (`docsUrl`).
- **Hosted Cloud (Cloudflare Workers — off by default):** Zero API keys are configured on the server. Unauthenticated callers receive 0 keyed tools; callers unlock individual tools per-request by sending their own `X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, and/or `X-Lobbyregister-Api-Key` headers in their MCP client config.
- **Local CLI (`stdio` / self-hosted HTTP):** A keyed tool registers **only** if the `keyed` pack is enabled **and** either its env var or per-request HTTP header is non-empty.
- Unconfigured keyed tools are **not** registered in `tools/list`, and instead appear under `availableWithKey` in the `de://status` resource (showing `headerName`, `envVar`, and registration `docsUrl`—never any secret value).

## Tools Exposed (3, conditionally registered)

### 1. `de_fuel_prices` *(env: `TANKERKOENIG_API_KEY` | header: `X-Tankerkoenig-Api-Key`)*
- **Upstream:** `https://creativecommons.tankerkoenig.de/json/list.php`
- **Input:** `{ lat?: number, lon?: number, city?: string, radiusKm?: number (1–25, default 5), fuelType?: "e10" | "e5" | "diesel" | "all" (default "e10"), openOnly?: boolean (default true), limit?: number (default 10) }`
- **Behavior:** Resolves `city` via Photon if coords omitted, queries Tankerkönig sorted by price, filters closed stations if `openOnly`, returns station name, brand, address, distance km, price(s), and open status.
- **Cache TTL:** 5 min (rounded lat/lon to 2 decimals per Tankerkönig guidelines, isolated per SHA-256 key fingerprint; never written to shared edge cache).

### 2. `de_bundestag_bills` *(env: `BUNDESTAG_DIP_API_KEY` | header: `X-Bundestag-Dip-Api-Key`)*
- **Upstream:** `https://search.dip.bundestag.de/api/v1/vorgang` & `/drucksache` (auth via `Authorization: ApiKey <key>` header)
- **Input:** `{ entity?: "vorgang" | "drucksache", query?: string, wahlperiode?: number, startDate?: string, endDate?: string, limit?: number (default 10, max 25) }`
- **Behavior:** Searches German Bundestag legislative proceedings (*Vorgänge*) or parliamentary papers (*Drucksachen*), returning title, type, status/beratungsstand, date, abstract, and official PDF/document URL.
- **Cache TTL:** 30 min (isolated per SHA-256 key fingerprint; never written to shared edge cache).

### 3. `de_lobbyregister` *(env: `LOBBYREGISTER_API_KEY` | header: `X-Lobbyregister-Api-Key`)*
- **Upstream:** `https://www.lobbyregister.bundestag.de/api/v2/register-entries` (auth header per official Swagger spec)
- **Input:** `{ query: string, limit?: number (default 10, max 25) }`
- **Behavior:** Searches registered Bundestag lobbyists by organization/person name or topic, returning register number, organization name, fields of interest, employee headcount range, financial expenditure range, and public profile URL.
- **Cache TTL:** 1h (isolated per SHA-256 key fingerprint; never written to shared edge cache).

## Security & Testing Criteria
- Unit tests verify:
  - With zero env keys and zero `X-*-Api-Key` headers, 0 tools from `pack-keyed-optional` register, and `de://status` lists all 3 under `availableWithKey` with `headerName`, `envVar`, and setup hints.
  - With only `TANKERKOENIG_API_KEY` (env) OR only `X-Tankerkoenig-Api-Key` (header) set, only `de_fuel_prices` registers.
  - Cross-user cache isolation: cached keyed responses for `key-A` are never returned to a caller passing `key-B` or no key.
  - If Tankerkönig/DIP/Lobbyregister returns HTTP 401/403 or network error, the returned error text and logs **never** contain the API key or header value.
