# Spec: `pack-keyed-optional`

**Module ID:** `pack-keyed-optional` (pack key: `keyed`, depends on: `mcp-core`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Automatically unlock high-value German APIs that require a free personal or documented public API key whenever the corresponding environment variable is present—without breaking or cluttering zero-key installations.

## Auto-Registration Rule
- Each tool in this pack declares its required env var (`requiresKeyEnv`).
- At startup, `server-cli` registers a keyed tool **only** if `keyed` pack is enabled **and** its env var is non-empty.
- Unconfigured keyed tools are **not** registered in `tools/list`, but are listed under `availableWithKey` in the `de://status` resource (showing the env var name and registration URL, never any secret value).

## Tools Exposed (3, conditionally registered)

### 1. `de_fuel_prices` *(requires `TANKERKOENIG_API_KEY`)*
- **Upstream:** `https://creativecommons.tankerkoenig.de/json/list.php`
- **Input:** `{ lat?: number, lon?: number, city?: string, radiusKm?: number (1–25, default 5), fuelType?: "e10" | "e5" | "diesel" | "all" (default "e10"), openOnly?: boolean (default true), limit?: number (default 10) }`
- **Behavior:** Resolves `city` via Photon if coords omitted, queries Tankerkönig sorted by price, filters closed stations if `openOnly`, returns station name, brand, address, distance km, price(s), and open status.
- **Cache TTL:** 5 min (rounded lat/lon to 2 decimals per Tankerkönig guidelines).

### 2. `de_bundestag_bills` *(requires `BUNDESTAG_DIP_API_KEY`)*
- **Upstream:** `https://search.dip.bundestag.de/api/v1/vorgang` & `/drucksache` (auth via `Authorization: ApiKey <key>` header)
- **Input:** `{ entity?: "vorgang" | "drucksache", query?: string, wahlperiode?: number, startDate?: string, endDate?: string, limit?: number (default 10, max 25) }`
- **Behavior:** Searches German Bundestag legislative proceedings (*Vorgänge*) or parliamentary papers (*Drucksachen*), returning title, type, status/beratungsstand, date, abstract, and official PDF/document URL.
- **Cache TTL:** 30 min.

### 3. `de_lobbyregister` *(requires `LOBBYREGISTER_API_KEY`)*
- **Upstream:** `https://www.lobbyregister.bundestag.de/api/v2/register-entries` (auth header per official Swagger spec)
- **Input:** `{ query: string, limit?: number (default 10, max 25) }`
- **Behavior:** Searches registered Bundestag lobbyists by organization/person name or topic, returning register number, organization name, fields of interest, employee headcount range, financial expenditure range, and public profile URL.
- **Cache TTL:** 1h.

## Security & Testing Criteria
- Unit tests verify:
  - With zero env keys set, 0 tools from `pack-keyed-optional` register, and `de://status` lists all 3 under `availableWithKey` with setup hints.
  - With only `TANKERKOENIG_API_KEY` set, only `de_fuel_prices` registers.
  - If Tankerkönig/DIP/Lobbyregister returns HTTP 401/403 or network error, the returned error text **never** contains the API key string.
