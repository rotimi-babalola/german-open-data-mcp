# german-open-data-mcp

Zero-install **Cloudflare Workers** remote MCP server and `npx`-ready **Node.js 20+** CLI wrapping open German & EU government and public APIs.

Give AI assistants (Antigravity, Claude Desktop, Cursor, or any MCP client) direct, structured access to German postcodes, geocoding, holidays, weather, NINA civil warnings, river flood gauges, air quality, food recalls, Foreign Office travel advisories, Autobahn traffic, electricity grid data, ECB exchange rates, EU VAT validation, Tagesschau news, and parliamentary data—with **no API keys required** for the core 16 tools.

## Key Highlights

- **16 zero-key tools out of the box** across 5 default packs (`geo`, `weather`, `mobility`, `business`, `civic`)—no signup, no credentials, ready immediately.
- **3 opt-in keyed tools** (`keyed` pack: live fuel prices, Bundestag legislative proceedings, and Bundestag Lobbyregister)—**off by default**, unlocked per request via `X-*-Api-Key` HTTP headers on the hosted Worker or local environment variables via CLI.
- **Dual-runtime Web-Standard core**: the exact same TypeScript core and tool packs (`src/core/**`, `src/packs/**`, `src/server.ts`) run on both **Cloudflare Workers** (stateless Streamable HTTP) and **Node.js 20+** (`stdio` and local Streamable HTTP), using only `@modelcontextprotocol/sdk` and `zod` at runtime.
- **LLM-friendly & upstream-polite**: compact, HTML-stripped JSON responses (capped at `16,000` characters) with `{ source, retrievedAt, cached }` attribution on every result, TTL + Cloudflare Edge caching, and per-host fair-use token-bucket rate limiting.
- **Context-window friendly**: filter enabled packs via `?packs=geo,weather` (remote URL), `X-Mcp-Packs` (HTTP header), or `--packs geo,weather` (CLI) to expose only the tools you need.

> **Project status & specs:** This repository is actively being built module-by-module following the architecture in [CAPABILITY-MAP.md](./CAPABILITY-MAP.md) and the individual `SPEC-*.md` files. See [Architecture & Contributing](#architecture-security--upstream-politeness) for the complete module map and build order.

---

## Quick Start: Zero-Install Remote Cloud Setup (Recommended)

Connect directly to a hosted Cloudflare Workers deployment over **Streamable HTTP**—no Node.js installation or background process required.

Replace `<your-subdomain>` below with your deployed Cloudflare Workers subdomain (for example, `https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp`).

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "german-open-data": {
      "serverUrl": "https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp"
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "german-open-data": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp"]
    }
  }
}
```

> If your Claude Desktop version supports native remote MCP connectors in **Settings → Connectors**, add `https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp` directly without `mcp-remote`.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "german-open-data": {
      "url": "https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp"
    }
  }
}
```

### Filtering Packs for Lower Token Overhead

Load only the tool packs you need by passing a `?packs=` query parameter in the URL or an `X-Mcp-Packs` HTTP header:

```json
{
  "mcpServers": {
    "german-open-data": {
      "url": "https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp?packs=geo,weather"
    }
  }
}
```

Or with the header:

```json
{
  "mcpServers": {
    "german-open-data": {
      "url": "https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "X-Mcp-Packs": "geo,weather,mobility"
      }
    }
  }
}
```

### Unlocking Optional Keyed Tools via Request Headers

The hosted Cloudflare Worker stores **zero** third-party API keys. By default, remote callers see only the 16 zero-key tools. To unlock any of the 3 optional keyed tools for your own requests, supply your personal key(s) in `headers`:

```json
{
  "mcpServers": {
    "german-open-data": {
      "url": "https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "X-Tankerkoenig-Api-Key": "your-tankerkoenig-key",
        "X-Bundestag-Dip-Api-Key": "your-bundestag-dip-key",
        "X-Lobbyregister-Api-Key": "your-lobbyregister-key"
      }
    }
  }
}
```

Each header unlocks only its corresponding tool for that request. Keys are never logged or echoed, in-memory cache keys use a non-reversible SHA-256 key fingerprint, and keyed requests completely bypass Cloudflare's shared Edge Cache.

---

## Quick Start: Local `npx` Setup (Node.js 20+)

Prefer running locally over `stdio` or hosting your own local Streamable HTTP endpoint? Run directly with `npx`:

```bash
# Default zero-key stdio transport (16 tools)
npx -y german-open-data-mcp

# Filter to specific packs to keep context lean
npx -y german-open-data-mcp --packs geo,weather,mobility

# Run as a local Streamable HTTP server on http://127.0.0.1:3333/mcp
npx -y german-open-data-mcp --transport http --port 3333
```

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "german-open-data": {
      "command": "npx",
      "args": ["-y", "german-open-data-mcp"],
      "env": {
        "DE_MCP_PACKS": "all"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "german-open-data": {
      "command": "npx",
      "args": ["-y", "german-open-data-mcp", "--packs", "geo,weather,mobility,business,civic"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "german-open-data": {
      "command": "npx",
      "args": ["-y", "german-open-data-mcp"],
      "env": {
        "TANKERKOENIG_API_KEY": "optional-personal-key"
      }
    }
  }
}
```

---

## Tool Packs & Complete Tool Reference

Every tool is read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`), validates inputs and upstream payloads with `zod`, and returns compact JSON with `{ source, retrievedAt, cached }` metadata.

### Pack Overview

| Pack       | Default State           | Tools | Coverage                                                                          |
| ---------- | ----------------------- | ----- | --------------------------------------------------------------------------------- |
| `geo`      | Enabled (zero-key)      | 4     | Postcodes (PLZ), geocoding, public & school holidays                              |
| `weather`  | Enabled (zero-key)      | 6     | DWD weather, NINA warnings, river gauges, air quality, recalls, travel advisories |
| `mobility` | Enabled (zero-key)      | 2     | Autobahn live status & SMARD electricity grid mix                                 |
| `business` | Enabled (zero-key)      | 2     | ECB exchange rates & EU VIES VAT validation                                       |
| `civic`    | Enabled (zero-key)      | 2     | Tagesschau public news & Abgeordnetenwatch parliamentary data                     |
| `keyed`    | Off unless key supplied | 3     | Tankerkönig fuel prices, Bundestag DIP bills, Bundestag Lobbyregister             |

### `geo` — Geography & Holidays (4 zero-key tools)

| Tool                 | Purpose & Key Inputs                                                                                                                                   | Upstream Source                                      | Cache TTL |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | --------- |
| `de_lookup_postcode` | Look up German postcodes (PLZ), municipalities, districts, federal states, and streets (`postalCode`, `locality`, `street`, `limit`).                  | [OpenPLZ API](https://openplzapi.org/)               | 24h       |
| `de_geocode`         | Forward (`mode: "forward"`, `query`) and reverse (`mode: "reverse"`, `lat`, `lon`) geocoding bounded to Germany (`lang`, `germanyOnly`, `limit`).      | [Photon (Komoot)](https://photon.komoot.io/)         | 1h        |
| `de_public_holidays` | Chronological national or state public holidays (`year` 2020–2035, `state` `BW`–`TH` or `"NATIONAL"`) with `isTodayHoliday` and `nextHoliday` helpers. | [Feiertage API](https://feiertage-api.de/)           | 24h       |
| `de_school_holidays` | State school vacation periods (`state` `BW`–`TH`, optional `startDate` / `endDate`) with duration and active-today flags.                              | [Mehr-Schulferien](https://www.mehr-schulferien.de/) | 24h       |

### `weather` — Weather, Civil Protection, Environment & Safety (6 zero-key tools)

| Tool                   | Purpose & Key Inputs                                                                                                                                                          | Upstream Source                                            | Cache TTL                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------- |
| `de_weather`           | Current weather, hourly summaries, and active DWD weather alerts by `lat`/`lon` or `city` (auto-geocoded via Photon), plus optional `date` and `includeAlerts`.               | [Bright Sky (DWD)](https://brightsky.dev/)                 | 10m (weather) / 3m (alerts) |
| `de_official_warnings` | Civil protection alerts across `mowas`, `dwd`, `lhp`, `police`, and `katwarn` by 12-digit district `ars`, `source`, `query`, and `limit`.                                     | [NINA (`warnung.bund.de`)](https://warnung.bund.de/)       | 3m                          |
| `de_river_levels`      | Real-time federal waterway and river gauge water levels (`W`, cm), state (`normal`/`low`/`high`), and trend filtered by `river` (e.g. `RHEIN`, `ELBE`, `DONAU`) or `station`. | [PEGELONLINE (WSV)](https://www.pegelonline.wsv.de/)       | 10m                         |
| `de_air_quality`       | Air quality index ratings and latest hourly pollutant measurements (`PM2.5`, `PM10`, `NO2`, `O3`, or `all`) filtered by `city` or `state`.                                    | [Umweltbundesamt (UBA)](https://www.umweltbundesamt.de/)   | 15m                         |
| `de_food_recalls`      | Official German food, cosmetics, and consumer product recalls (`category`, `state`, `query`, `limit`) with HTML stripped to clean text.                                       | [Lebensmittelwarnung](https://www.lebensmittelwarnung.de/) | 15m                         |
| `de_travel_advisory`   | German Foreign Office travel & safety warnings by ISO-2 `country` code or country name, with optional `includeDetails` plain-text sections.                                   | [Auswärtiges Amt](https://www.auswaertiges-amt.de/)        | 1h                          |

### `mobility` — Transport & Energy Grid (2 zero-key tools)

| Tool                  | Purpose & Key Inputs                                                                                                                                                                                                                                        | Upstream Source                                    | Cache TTL             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------- |
| `de_autobahn_status`  | Live Autobahn `closure`, `warning`, `roadworks`, `webcam`, `parking`, and `ev_charging` status for a `roadId` (e.g. `"A3"`, `"A9"`) with optional `query` filter—or omit `roadId` to list all Autobahnen.                                                   | [Autobahn App API](https://verkehr.autobahn.de/)   | 2m–5m (24h road list) |
| `de_electricity_grid` | German electricity demand, generation mix (solar, onshore/offshore wind, hydro, biomass, gas, lignite, hard coal), and **renewable share %** by `region` (`DE`, `DE-LU`, `50Hertz`, `Amprion`, `TenneT`, `TransnetBW`), `resolution`, and `lookbackPoints`. | [SMARD (Bundesnetzagentur)](https://www.smard.de/) | 15m                   |

### `business` — European Finance & Tax (2 zero-key tools)

| Tool                | Purpose & Key Inputs                                                                                                                                        | Upstream Source                                                 | Cache TTL                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------ |
| `eu_exchange_rates` | Latest or historical ECB reference FX rates and amount conversion (`base`, `symbols`, `amount`, `date`).                                                    | [Frankfurter (ECB)](https://frankfurter.dev/)                   | 1h (latest) / 24h (historical) |
| `eu_check_vat`      | Live EU cross-border VAT number validation (`vatId`, e.g. `"DE123456789"` or `"AT U18522105"`) with automatic normalization and Member State privacy notes. | [EU VIES REST API](https://ec.europa.eu/taxation_customs/vies/) | 15m                            |

### `civic` — Public News & Parliamentary Accountability (2 zero-key tools)

| Tool                   | Purpose & Key Inputs                                                                                                                                                                   | Upstream Source                                               | Cache TTL & Rate Limit     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------- |
| `de_news`              | Compact German public-service headlines, regional news, and search (`mode`: `homepage`/`news`/`search`, `query`, `ressort`, `regionId` 1–16, `limit`) with heavy media blocks removed. | [Tagesschau API (`api2u`)](https://www.tagesschau.de/)        | 10m TTL; ≤ 50 req / 60 min |
| `de_politicians_votes` | Search politicians, parliamentary committees, polls, and individual roll-call votes (`resource`: `politicians`/`polls`/`committees`, `query`, `politicianId`, `pollId`, `limit`).      | [Abgeordnetenwatch API v2](https://www.abgeordnetenwatch.de/) | 30m TTL; ≤ 25 req / 1 min  |

### `keyed` — Opt-In Keyed Tools (3 tools, off by default)

Each tool registers **only** when the `keyed` pack is enabled **and** the caller provides the matching HTTP header (remote/HTTP mode) or environment variable (local CLI mode). Unconfigured tools stay hidden from `tools/list` and are listed under `availableWithKey` in `de://status`.

| Tool                 | HTTP Header               | Local Env Var           | Purpose & Upstream API                                                                                                                                                                                              | Cache TTL              | Free Key Registration                                                                                                |
| -------------------- | ------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `de_fuel_prices`     | `X-Tankerkoenig-Api-Key`  | `TANKERKOENIG_API_KEY`  | Live E10, E5, and Diesel fuel station prices by `lat`/`lon` or `city`, `radiusKm` (1–25), `fuelType`, and `openOnly` (`creativecommons.tankerkoenig.de`).                                                           | 5m (per-key isolated)  | [Tankerkönig API Key](https://creativecommons.tankerkoenig.de/)                                                      |
| `de_bundestag_bills` | `X-Bundestag-Dip-Api-Key` | `BUNDESTAG_DIP_API_KEY` | Search Bundestag legislative proceedings (_Vorgänge_) and parliamentary papers (_Drucksachen_) by `entity`, `query`, `wahlperiode`, and date range (`search.dip.bundestag.de`).                                     | 30m (per-key isolated) | [Bundestag DIP API Docs](https://dip.bundestag.de/%C3%BCber-dip/hilfe/api)                                           |
| `de_lobbyregister`   | `X-Lobbyregister-Api-Key` | `LOBBYREGISTER_API_KEY` | Search registered Bundestag lobbyists by organization, person, or topic (`query`, `limit`) returning register number, fields of interest, staff/expenditure ranges, and profile URL (`lobbyregister.bundestag.de`). | 1h (per-key isolated)  | [Bundestag Lobbyregister API Docs](https://www.lobbyregister.bundestag.de/informationen-und-hilfe/api-dokumentation) |

---

## MCP Resources & HTTP Endpoints

### `de://status` Resource (`application/json`)

Inspect live server capabilities at any time by reading the `de://status` MCP resource. It returns:

- Server version, active packs, and currently registered tool names
- Cache statistics
- `availableWithKey`: unconfigured optional keyed tools with `{ tool, headerName, envVar, docsUrl }`—never any secret values

### HTTP Endpoints (Cloudflare Workers & `--transport http`)

| Endpoint   | Method(s)                                         | Description                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/mcp`     | `POST`, `OPTIONS` (plus stateless `GET`/`DELETE`) | Stateless Streamable HTTP MCP endpoint. Supports `?packs=` query filtering, `X-Mcp-Packs`, and `X-*-Api-Key` headers. Rejects request bodies > `64 KB` (`413`) and enforces per-IP rate limiting (`60 req/min` → `429` with `Retry-After`) on Cloudflare Workers. |
| `/healthz` | `GET`                                             | Liveness check returning HTTP `200` JSON with server status, runtime/version, and tool count.                                                                                                                                                                     |
| `/`        | `GET`                                             | _(Cloudflare Workers)_ Lightweight JSON discovery document pointing browsers to `/mcp`, `/healthz`, and documentation.                                                                                                                                            |

---

## CLI Flags & Environment Variables Reference

### CLI Flags

| Flag                        | Default     | Description                                                                                         |
| --------------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `--packs <csv\|all>`        | `all`       | Comma-separated pack filter (`geo`, `weather`, `mobility`, `business`, `civic`, `keyed`, or `all`). |
| `--transport <stdio\|http>` | `stdio`     | Transport mode (`stdio` for local MCP clients; `http` for local Streamable HTTP server).            |
| `--port <number>`           | `3333`      | Port to listen on when `--transport http` is active.                                                |
| `--host <string>`           | `127.0.0.1` | Host interface to bind when `--transport http` is active.                                           |
| `--help`                    | —           | Print usage information and exit `0`.                                                               |
| `--version`                 | —           | Print package version and exit `0`.                                                                 |

### Environment Variables

| Variable                | Default   | Description                                                            |
| ----------------------- | --------- | ---------------------------------------------------------------------- |
| `DE_MCP_PACKS`          | `all`     | Fallback pack filter when `--packs` is not passed.                     |
| `DE_MCP_TRANSPORT`      | `stdio`   | Fallback transport when `--transport` is not passed.                   |
| `DE_MCP_PORT`           | `3333`    | Fallback HTTP port when `--port` is not passed.                        |
| `TANKERKOENIG_API_KEY`  | _(unset)_ | Unlocks `de_fuel_prices` locally when the `keyed` pack is enabled.     |
| `BUNDESTAG_DIP_API_KEY` | _(unset)_ | Unlocks `de_bundestag_bills` locally when the `keyed` pack is enabled. |
| `LOBBYREGISTER_API_KEY` | _(unset)_ | Unlocks `de_lobbyregister` locally when the `keyed` pack is enabled.   |

---

## Architecture, Security & Upstream Politeness

### Project Structure

```text
german-open-data-mcp/
├── src/
│   ├── core/                # Web-Standard HTTP client, LRU+TTL/edge cache, rate limiter,
│   │                        # response formatter/truncator, config parser, pack registry
│   ├── packs/
│   │   ├── geo-calendar/    # OpenPLZ, Photon, Feiertage, Mehr-Schulferien
│   │   ├── weather-safety/  # Bright Sky (DWD), NINA, PEGELONLINE, UBA, recalls, Foreign Office
│   │   ├── mobility-energy/ # Autobahn App API, SMARD electricity grid
│   │   ├── business-civic/  # Frankfurter (ECB), EU VIES, Tagesschau, Abgeordnetenwatch
│   │   └── keyed-optional/  # Tankerkönig, Bundestag DIP, Lobbyregister
│   ├── server.ts            # Shared runtime-agnostic createMcpServer() & de://status resource
│   ├── worker.ts            # Cloudflare Workers fetch handler (/mcp, /healthz, CORS, IP limits)
│   └── cli.ts               # Node.js 20+ CLI entry point (stdio + local Streamable HTTP)
├── tests/
│   ├── fixtures/            # Recorded upstream JSON fixtures per API
│   ├── unit/                # Core & per-pack unit/contract tests
│   └── integration/         # InMemoryTransport, Node HTTP, and Cloudflare Worker tests
├── wrangler.jsonc           # Cloudflare Workers config (zero server-side keyed secrets)
├── CAPABILITY-MAP.md        # Module graph, build order & conventions
└── SPEC-*.md                # Detailed module & pack specifications
```

### Core Design Guarantees

- **Strict Web-Standard Runtime Boundary:** ESLint enforces zero `node:*` imports, `process`, or `Buffer` usage anywhere under `src/` except `src/cli.ts`. Everything in `src/core/**`, `src/packs/**`, and `src/server.ts` runs identically on V8 Cloudflare Workers and Node.js 20+.
- **Clean `stdio` Framing:** In `stdio` mode, `stdout` is strictly reserved for MCP JSON-RPC messages; all diagnostics and errors write exclusively to `stderr`.
- **Keyed Cache & Secret Isolation:**
  - Keyed tool requests compute a Web Crypto `SHA-256` fingerprint of the caller's key for in-memory LRU cache isolation (never storing raw keys in cache keys) and completely bypass Cloudflare's shared `caches.default`.
  - Query parameters (`apikey`, `api_key`, `key`) and auth headers (`Authorization`, `X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, `X-Lobbyregister-Api-Key`) are automatically redacted from errors, logs, and status outputs.
- **Upstream Fairness & Protection:**
  - Default `8,000 ms` request timeout (`AbortSignal.timeout`) and descriptive `User-Agent`.
  - Per-host token buckets protecting public API ceilings (`www.tagesschau.de` ≤ 50 req / 60 min, `www.abgeordnetenwatch.de` ≤ 25 req / 1 min, default 60 req / 1 min), plus per-client-IP rate limiting (`60 req / 1 min` via `CF-Connecting-IP`) on Cloudflare Workers.
  - Two-tier caching for public zero-key `GET` requests (in-isolate LRU+TTL + Cloudflare Edge `caches.default`) shields upstream public APIs across cold starts.
  - Structured `isError: true` MCP tool responses with actionable hints on upstream HTTP errors, timeouts, rate limits, or schema mismatches.

---

## Development, Verification & Self-Hosting

### Prerequisites

- **Node.js `>= 20.0.0`** and **npm**
- _(Optional, for cloud deployment)_ A Cloudflare account authenticated with `npx wrangler login`

### Scripts

```bash
npm install
```

| Command                 | Description                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `npm run dev`           | Run the local `stdio` MCP server via `tsx src/cli.ts`.                              |
| `npm run dev:http`      | Run the local Streamable HTTP MCP server on port `3333`.                            |
| `npm run dev:worker`    | Run the Cloudflare Worker locally with `wrangler dev`.                              |
| `npm run build`         | Bundle the executable CLI (`dist/cli.js` with `#!/usr/bin/env node`) via `tsup`.    |
| `npm run typecheck`     | Type-check both Node (`tsconfig.json`) and Worker (`tsconfig.worker.json`) configs. |
| `npm run lint`          | Run ESLint across the repo, including Web-Standard boundary rules.                  |
| `npm test`              | Run the Vitest unit and integration test suite once.                                |
| `npm run test:watch`    | Run Vitest in watch mode.                                                           |
| `npm run test:coverage` | Run tests with V8 coverage (target ≥ 85% across `src/core/**` and `src/packs/**`).  |
| `npm run inspect`       | Launch `@modelcontextprotocol/inspector` against `dist/cli.js`.                     |
| `npm run deploy:worker` | Deploy the Worker to Cloudflare with `wrangler deploy`.                             |

### Self-Hosting on Cloudflare Workers

1. Authenticate Wrangler with your Cloudflare account:
   ```bash
   npx wrangler login
   ```
2. Verify the Worker bundle has zero Node-polyfill issues:
   ```bash
   npx wrangler deploy --dry-run
   ```
3. Deploy:
   ```bash
   npm run deploy:worker
   ```

No API key secrets need to be configured on Cloudflare—the deployed Worker exposes all 16 zero-key tools immediately, and callers can optionally pass their own `X-*-Api-Key` headers per request.

For automated GitHub Actions CI/CD, least-privilege Cloudflare API token setup, custom domains, live smoke verification, and production rollback procedures, see [DEPLOYMENT.md](./DEPLOYMENT.md).

### Contributing

Before contributing, read [AGENTS.md](./AGENTS.md) for cross-cutting invariants and [CAPABILITY-MAP.md](./CAPABILITY-MAP.md) for the module dependency graph and links to each `SPEC-*.md`. Every pull request should pass `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`.

---

## Data Attribution & License

All data returned by `german-open-data-mcp` is retrieved live (or briefly cached per TTL) from the respective German federal, state, European Union, and community open-data providers listed above. Every tool response includes explicit `{ source, retrievedAt, cached }` attribution. Please respect each upstream provider's license and fair-use terms when reusing returned data.

Licensed under the [MIT License](./LICENSE).
