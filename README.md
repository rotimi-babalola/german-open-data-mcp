# opende-mcp

[![OpenDE MCP – listed on Serverdex](https://serverdex.io/brand/badge.svg)](https://serverdex.io/server/io-github-rotimi-babalola-opende-mcp?utm_source=badge)

Give your AI assistant live, verified answers from **16 zero-key official German & EU public APIs**—returning compact, HTML-stripped JSON grounded with explicit `{ source, retrievedAt, cached }` attribution instead of hallucinated facts or stale web-search snippets.

Connect directly over **zero-install Cloudflare Workers Streamable HTTP** or run locally with **`npx`** (Node.js 20+). Need fuel prices, Bundestag legislative bills, or Lobbyregister disclosures too? Unlock **3 optional keyed tools** per request with your own free API key—off by default, never stored on the server.

### Who It's For

- **People living in or traveling through Germany** — check live DWD weather, NINA civil protection warnings, Autobahn closures/roadworks/EV chargers, river flood gauges, public & school holidays, air quality, food recalls, and Foreign Office travel advisories with **zero API keys**.
- **EU freelancers, founders & operations teams** — validate EU VAT IDs (`USt-IdNr.`) live via VIES, convert invoices with official ECB exchange rates, verify German postcodes (PLZ), and check federal-state holidays without tab-switching.
- **Journalists & civic-tech researchers** — query Tagesschau public news, Abgeordnetenwatch parliamentary roll-call votes and committees, and optional Bundestag DIP bills or Lobbyregister disclosures with primary-source attribution.
- **AI agent builders** — drop in a compact, read-only (`readOnlyHint: true`), `zod`-validated German open-data layer capped at `16,000` characters per response with pack-level filtering (`?packs=`, `X-Mcp-Packs`, `--packs`) so you never bloat your model's context window.

> **Kurzüberblick (Deutsch):** `opende-mcp` ist ein **MCP-Server für offene deutsche & EU-Daten** (Cloudflare Workers Remote-MCP & lokales `npx`-CLI). **16 Werkzeuge funktionieren sofort ohne API-Key**: DWD Wetter (Bright Sky), NINA-Warnungen, Autobahn-Verkehrsmeldungen, SMARD Stromnetz & erneuerbare Energien, EU-VIES USt-IdNr.-Prüfung, EZB-Wechselkurse, OpenPLZ Postleitzahlen, Photon-Geocoding, gesetzliche Feiertage & Schulferien, PEGELONLINE Wasserstände, UBA Luftqualität, Lebensmittelwarnungen, Auswärtiges-Amt-Reisehinweise, Tagesschau-Nachrichten und Abgeordnetenwatch-Abstimmungen — plus 3 optionale API-Key-Tools (Tankerkönig, Bundestag DIP, Lobbyregister). Jede Antwort liefert kompaktes JSON mit `{ source, retrievedAt, cached }` Quellenangabe.

---

## Try Asking Your AI...

Once connected, your assistant can chain multiple official data sources in a single turn. Copy and paste any prompt below:

![Multi-tool MCP execution demo showing Road-Trip Co-Pilot calling de_autobahn_status, de_weather, and de_official_warnings in parallel](https://raw.githubusercontent.com/rotimi-babalola/opende-mcp/main/docs/demo-multi-tool.svg)

1. **Road-Trip Co-Pilot** (`de_autobahn_status` + `de_weather` + `de_official_warnings` + optional `de_fuel_prices`)

   > "I'm driving from Munich to Frankfurt along the A3 this afternoon. Check Autobahn closures and roadworks, current DWD weather and alerts for Frankfurt, any active NINA warnings along the way, and if my Tankerkönig key is configured, the cheapest open E10 station near Würzburg."

2. **EU Invoice & VAT Check** (`eu_check_vat` + `eu_exchange_rates` + `de_lookup_postcode`)

   > "Verify EU VAT ID `ATU18522105`, convert a CHF 4,250 invoice into EUR using the latest official ECB exchange rate, and confirm the city and federal state for German postcode `80331`."

3. **Daily City Morning Briefing** (`de_weather` + `de_air_quality` + `de_official_warnings` + `de_public_holidays` + `de_news`)

   > "Give me a Berlin morning briefing: today's DWD weather, UBA air quality index, any active NINA civil warnings, when the next Berlin public holiday is, and the top 5 Tagesschau headlines."

4. **Energy & Grid Analysis** (`de_electricity_grid` + `de_weather` + `de_river_levels`)

   > "What is Germany's current renewable electricity share and generation mix in SMARD (`DE`), how windy and sunny is it in Hamburg and Munich right now, and are Rhine water levels at Kaub currently low, normal, or high?"

5. **Civic & Policy Research Desk** (`de_politicians_votes` + `de_news` + optional `de_bundestag_bills` / `de_lobbyregister`)

   > "Find recent Bundestag polls and roll-call votes on energy or climate policy in Abgeordnetenwatch, cross-check related Tagesschau coverage, and if my Bundestag keys are enabled, list matching DIP bills and Lobbyregister organizations."

6. **Pre-Trip Check** (`de_travel_advisory` + `de_school_holidays` + `de_public_holidays` + `eu_exchange_rates`)

   > "I'm planning a family trip from Bavaria (`BY`) to Japan next month. Check the German Foreign Office travel advisory for Japan, verify Bavarian school holidays and public holidays in that window, and convert EUR 2,000 to JPY at the current ECB rate."

---

## Quick Start: Zero-Install Remote Cloud Setup (Recommended)

Connect directly to the hosted **Cloudflare Workers** deployment over **Streamable HTTP**—no Node.js installation, no API keys, and no local background process required.

Use the hosted endpoint `https://opende.dev/mcp` directly below (or substitute your own Worker URL if you self-host).

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "opende": {
      "serverUrl": "https://opende.dev/mcp"
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "opende": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://opende.dev/mcp"]
    }
  }
}
```

> **Native remote connectors:** If your Claude Desktop version supports native remote MCP connectors in **Settings → Connectors**, add `https://opende.dev/mcp` directly without `mcp-remote`.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "opende": {
      "url": "https://opende.dev/mcp"
    }
  }
}
```

### VS Code & Windsurf

**VS Code (`.vscode/mcp.json`):**

```json
{
  "servers": {
    "opende": {
      "type": "http",
      "url": "https://opende.dev/mcp"
    }
  }
}
```

**Windsurf (`~/.codeium/windsurf/mcp_config.json`):**

```json
{
  "mcpServers": {
    "opende": {
      "serverUrl": "https://opende.dev/mcp"
    }
  }
}
```

### OpenCode (`opencode.json` / `~/.config/opencode/opencode.json`)

Add via the OpenCode CLI:

```bash
# Project-local config
opencode mcp add opende --url https://opende.dev/mcp

# Or globally across all projects
opencode mcp add opende --global --url https://opende.dev/mcp
```

Or add it manually to `opencode.json` (`opencode.jsonc`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "opende": {
        "type": "remote",
        "url": "https://opende.dev/mcp"
      }
    }
  }
}
```

> **OpenCode 1.x:** Place `"opende"` directly under `"mcp"` (without the `"servers"` wrapper).

### Filtering Packs for Lower Token Overhead

Expose only the tool packs your workflow needs to keep tool definitions lean in your model's context window. Pass a `?packs=` URL query parameter:

```json
{
  "mcpServers": {
    "opende": {
      "url": "https://opende.dev/mcp?packs=geo,weather"
    }
  }
}
```

Or send the `X-Mcp-Packs` HTTP header:

```json
{
  "mcpServers": {
    "opende": {
      "url": "https://opende.dev/mcp",
      "headers": {
        "X-Mcp-Packs": "geo,weather,mobility"
      }
    }
  }
}
```

### Unlocking Optional Keyed Tools via Request Headers

The hosted Cloudflare Worker stores **zero** third-party API keys, and all 3 keyed tools (`de_fuel_prices`, `de_bundestag_bills`, `de_lobbyregister`) are **off by default**. To unlock any of them for your own requests, pass your personal free API key(s) in `"headers"`:

```json
{
  "mcpServers": {
    "opende": {
      "url": "https://opende.dev/mcp",
      "headers": {
        "X-Tankerkoenig-Api-Key": "your-tankerkoenig-key",
        "X-Bundestag-Dip-Api-Key": "your-bundestag-dip-key",
        "X-Lobbyregister-Api-Key": "your-lobbyregister-key"
      }
    }
  }
}
```

**Privacy & cache-isolation guarantees for caller-supplied keys:**

- **Off by default, zero server secrets:** Unconfigured keyed tools stay hidden from `tools/list`; the hosted Worker holds no third-party API keys.
- **Never logged or echoed:** `Authorization`, `X-Tankerkoenig-Api-Key`, `X-Bundestag-Dip-Api-Key`, `X-Lobbyregister-Api-Key`, and `apikey`/`api_key`/`key` query parameters are automatically redacted from logs, error messages, and `de://status`.
- **Shared Edge Cache bypassed:** Keyed requests completely bypass Cloudflare's shared Edge Cache (`caches.default`), so keyed responses are never served across users.
- **Per-key SHA-256 memory isolation:** In-memory LRU cache entries for keyed requests are keyed using a non-reversible Web Crypto `SHA-256` fingerprint of the caller's API key (never the raw key).

---

## Quick Start: Local `npx` Setup (Self-Hosted Fallback, Node.js 20+)

Prefer running locally over `stdio` or hosting your own local Streamable HTTP endpoint? Run directly with `npx`:

```bash
# Default zero-key stdio transport (16 tools)
npx -y opende-mcp

# Filter to specific packs to keep context lean
npx -y opende-mcp --packs geo,weather,mobility

# Run as a local Streamable HTTP server on http://127.0.0.1:3333/mcp
npx -y opende-mcp --transport http --port 3333
```

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "opende": {
      "command": "npx",
      "args": ["-y", "opende-mcp"],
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
    "opende": {
      "command": "npx",
      "args": ["-y", "opende-mcp", "--packs", "geo,weather,mobility,business,civic"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`) — with Optional Local API Keys

```json
{
  "mcpServers": {
    "opende": {
      "command": "npx",
      "args": ["-y", "opende-mcp"],
      "env": {
        "TANKERKOENIG_API_KEY": "optional-tankerkoenig-key",
        "BUNDESTAG_DIP_API_KEY": "optional-bundestag-dip-key",
        "LOBBYREGISTER_API_KEY": "optional-lobbyregister-key"
      }
    }
  }
}
```

### OpenCode (`opencode.json`)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "opende": {
        "type": "local",
        "command": ["npx", "-y", "opende-mcp"]
      }
    }
  }
}
```

---

## Tool Packs & Complete Tool Reference

Every tool is read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`), validates inputs and upstream payloads with `zod`, strips raw HTML and heavy media arrays, caps serialized output at `16,000` characters, and returns `{ source, retrievedAt, cached }` attribution.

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

| Tool                 | Purpose & Key Inputs                                                                                                                                   | Upstream Source                                                                                                 | Cache TTL |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------- |
| `de_lookup_postcode` | Look up German postcodes (PLZ), municipalities, districts, federal states, and streets (`postalCode`, `locality`, `street`, `limit`).                  | [OpenPLZ API](https://openplzapi.org/)                                                                          | 24h       |
| `de_geocode`         | Forward (`mode: "forward"`, `query`) and reverse (`mode: "reverse"`, `lat`, `lon`) geocoding bounded to Germany (`lang`, `germanyOnly`, `limit`).      | [Photon (Komoot)](https://photon.komoot.io/)                                                                    | 1h        |
| `de_public_holidays` | Chronological national or state public holidays (`year` 2020–2035, `state` `BW`–`TH` or `"NATIONAL"`) with `isTodayHoliday` and `nextHoliday` helpers. | [Feiertage API](https://feiertage-api.de/)                                                                      | 24h       |
| `de_school_holidays` | State school vacation periods (`state` `BW`–`TH`, optional `startDate` / `endDate`, range ≤ 1095 days) with duration and active-today flags.           | [Mehr-Schulferien](https://www.mehr-schulferien.de/), fallback [OpenHolidays](https://www.openholidaysapi.org/) | 24h       |

### `weather` — Weather, Civil Protection, Environment & Safety (6 zero-key tools)

| Tool                   | Purpose & Key Inputs                                                                                                                                                                     | Upstream Source                                            | Cache TTL                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------- |
| `de_weather`           | Current weather, hourly summaries, and active DWD weather alerts by `lat`/`lon` or `city` (auto-geocoded via Photon), plus optional `date` and `includeAlerts`.                          | [Bright Sky (DWD)](https://brightsky.dev/)                 | 10m (weather) / 3m (alerts)   |
| `de_official_warnings` | Civil protection alerts across `mowas`, `dwd`, `lhp`, `police`, and `katwarn` by 12-digit district `ars`, `source`, `severity`, `query`, and `limit`.                                    | [NINA (`warnung.bund.de`)](https://warnung.bund.de/)       | 3m                            |
| `de_river_levels`      | Real-time federal waterway and river gauge water levels (`W`, cm), state (`normal`/`low`/`high`), and trend filtered by `river` (e.g. `RHEIN`, `ELBE`, `DONAU`), `station`, and `limit`. | [PEGELONLINE (WSV)](https://www.pegelonline.wsv.de/)       | 10m                           |
| `de_air_quality`       | Air quality index ratings and latest hourly pollutant measurements (`pollutant`: `PM2.5`, `PM10`, `NO2`, `O3`, or `all`) filtered by `city`, `state`, and `limit`.                       | [Umweltbundesamt (UBA)](https://www.umweltbundesamt.de/)   | 15m (1h station/ref metadata) |
| `de_food_recalls`      | Official German food, cosmetics, and consumer product recalls (`category`, `state`, `query`, `limit`) with HTML stripped to clean text.                                                  | [Lebensmittelwarnung](https://www.lebensmittelwarnung.de/) | 15m                           |
| `de_travel_advisory`   | German Foreign Office travel & safety warnings by ISO-2/ISO-3 `country` code or country name, with optional `includeDetails` plain-text sections.                                        | [Auswärtiges Amt](https://www.auswaertiges-amt.de/)        | 1h                            |

### `mobility` — Transport & Energy Grid (2 zero-key tools)

| Tool                  | Purpose & Key Inputs                                                                                                                                                                                                                                        | Upstream Source                                    | Cache TTL                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------ |
| `de_autobahn_status`  | Live Autobahn `services` (`closure`, `warning`, `roadworks`, `webcam`, `parking`, `ev_charging`) for a `roadId` (e.g. `"A3"`, `"A9"`) with optional `query` and `limitPerService`—or omit `roadId` to list all Autobahnen.                                  | [Autobahn App API](https://verkehr.autobahn.de/)   | 2m live / 5m infra / 24h roads |
| `de_electricity_grid` | German electricity demand, generation mix (solar, onshore/offshore wind, hydro, biomass, gas, lignite, hard coal), and **renewable share %** by `region` (`DE`, `DE-LU`, `50Hertz`, `Amprion`, `TenneT`, `TransnetBW`), `resolution`, and `lookbackPoints`. | [SMARD (Bundesnetzagentur)](https://www.smard.de/) | 15m                            |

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

| Tool                 | HTTP Header               | Local Env Var           | Purpose & Upstream API                                                                                                                                                                                              | Cache TTL              | Free Key Registration                                                                                                 |
| -------------------- | ------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `de_fuel_prices`     | `X-Tankerkoenig-Api-Key`  | `TANKERKOENIG_API_KEY`  | Live E10, E5, and Diesel fuel station prices by `lat`/`lon` or `city`, `radiusKm` (1–25), `fuelType`, `openOnly`, and `limit` (`creativecommons.tankerkoenig.de`).                                                  | 5m (per-key isolated)  | [Tankerkönig API Key](https://creativecommons.tankerkoenig.de/)                                                       |
| `de_bundestag_bills` | `X-Bundestag-Dip-Api-Key` | `BUNDESTAG_DIP_API_KEY` | Search Bundestag legislative proceedings (_Vorgänge_) and parliamentary papers (_Drucksachen_) by `entity`, `query`, `wahlperiode`, `startDate`, `endDate`, and `limit` (`search.dip.bundestag.de`).                | 30m (per-key isolated) | [Bundestag DIP API Docs](https://dip.bundestag.de/%C3%BCber-dip/hilfe/api)                                            |
| `de_lobbyregister`   | `X-Lobbyregister-Api-Key` | `LOBBYREGISTER_API_KEY` | Search registered Bundestag lobbyists by organization, person, or topic (`query`, `limit`) returning register number, fields of interest, staff/expenditure ranges, and profile URL (`lobbyregister.bundestag.de`). | 1h (per-key isolated)  | [Bundestag Lobbyregister Open Data](https://www.lobbyregister.bundestag.de/informationen-und-hilfe/open-data-1049716) |

---

## MCP Resources & HTTP Endpoints

### `de://status` Resource (`application/json`)

Inspect live server capabilities at any time by reading the `de://status` MCP resource. It returns:

- `name`, `version`, `activePacks`, `skippedPacks`, `toolCount`, and `registeredTools`
- Live `cache` statistics (`size`, `maxEntries`, `hits`, `misses`)
- `availableWithKey`: unconfigured optional keyed tools with `{ tool, headerName, envVar, docsUrl }`—never any secret values

### HTTP Endpoints (Cloudflare Workers & `--transport http`)

| Endpoint   | Method(s)                                         | Description                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/mcp`     | `POST`, `OPTIONS` (plus stateless `GET`/`DELETE`) | Stateless Streamable HTTP MCP endpoint. Supports `?packs=` query filtering, `X-Mcp-Packs`, and `X-*-Api-Key` headers. Rejects request bodies > `64 KB` (`413`) and enforces per-IP rate limiting (`60 req/min` → `429` with `Retry-After`) on Cloudflare Workers. |
| `/healthz` | `GET`                                             | Liveness check returning HTTP `200` JSON with server status, version, and registered tool count.                                                                                                                                                                  |
| `/`        | `GET`                                             | _(Cloudflare Workers)_ Lightweight JSON discovery document pointing browsers to `/mcp`, `/healthz`, and documentation.                                                                                                                                            |

---

## CLI Flags & Environment Variables Reference

### CLI Flags

| Flag                        | Default     | Description                                                                                         |
| --------------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `--packs <csv\|all>`        | `all`       | Comma-separated pack filter (`geo`, `weather`, `mobility`, `business`, `civic`, `keyed`, or `all`). |
| `--transport <stdio\|http>` | `stdio`     | Transport mode (`stdio` for local MCP clients; `http` for local Streamable HTTP server).            |
| `--port <number>`           | `3333`      | Port to listen on when `--transport http` is active (`0`–`65535`).                                  |
| `--host <string>`           | `127.0.0.1` | Host interface to bind when `--transport http` is active.                                           |
| `-h`, `--help`              | —           | Print usage information and exit `0`.                                                               |
| `-v`, `--version`           | —           | Print package version and exit `0`.                                                                 |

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

## Architecture, Fair-Use Caching, Rate Limits & Security

### Project Structure

```text
opende-mcp/
├── docs/
│   └── demo-multi-tool.svg  # Lightweight visual demo embedded via GitHub raw URL
├── src/
│   ├── core/                # Web-Standard HTTP client, LRU+TTL/edge cache, rate limiter,
│   │                        # response formatter/truncator, config parser, pack registry
│   ├── packs/
│   │   ├── geo-calendar/    # OpenPLZ, Photon, Feiertage, Mehr-Schulferien, OpenHolidays
│   │   ├── weather-safety/  # Bright Sky (DWD), NINA, PEGELONLINE, UBA, recalls, Foreign Office
│   │   ├── mobility-energy/ # Autobahn App API, SMARD electricity grid
│   │   ├── business-civic/  # Frankfurter (ECB), EU VIES, Tagesschau, Abgeordnetenwatch
│   │   └── keyed-optional/  # Tankerkönig, Bundestag DIP, Lobbyregister
│   ├── cli/
│   │   └── http-server.ts   # Node Streamable HTTP server (/mcp, /healthz, CORS, body limits)
│   ├── server.ts            # Shared runtime-agnostic createMcpServer() & de://status resource
│   └── cli.ts               # Node.js 20+ CLI entry point (stdio + local Streamable HTTP)
├── tests/
│   ├── fixtures/            # Recorded upstream JSON fixtures per API
│   ├── unit/                # Core & per-pack unit/contract tests
│   └── integration/         # InMemoryTransport, Node HTTP, CLI smoke, packaging & README contracts
├── CAPABILITY-MAP.md        # Module graph, build order & conventions
└── SPEC-*.md                # Detailed module & pack specifications
```

### Core Design Guarantees

- **Strict Web-Standard Runtime Boundary:** ESLint enforces zero `node:*` imports, `process`, or `Buffer` usage anywhere under `src/` except `src/cli.ts` and `src/cli/**`. Everything in `src/core/**`, `src/packs/**`, and `src/server.ts` runs identically on Cloudflare Workers and Node.js 20+, using only `@modelcontextprotocol/sdk` and `zod` at runtime.
- **Clean `stdio` Framing:** In `stdio` mode, `stdout` is strictly reserved for MCP JSON-RPC frames; all diagnostics and errors write exclusively to `stderr`.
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

| Command                  | Description                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| `npm run dev`            | Run the local `stdio` MCP server via `tsx src/cli.ts`.                                              |
| `npm run dev:http`       | Run the local Streamable HTTP MCP server on port `3333`.                                            |
| `npm run dev:worker`     | Run the Cloudflare Worker locally with `wrangler dev`.                                              |
| `npm run site:dev`       | Run the Astro bilingual (`/` EN, `/de/` DE) landing site dev server locally.                        |
| `npm run site:build`     | Build the Astro static landing site into `site/dist` for Cloudflare Workers Static Assets.          |
| `npm run site:check`     | Type-check Astro templates and site TypeScript modules with `astro check`.                          |
| `npm run build:worker`   | Build the static site assets (`site/dist`) required for Cloudflare Workers deployments.             |
| `npm run build`          | Bundle the executable CLI (`dist/cli.js` with `#!/usr/bin/env node`) via `tsup`.                    |
| `npm run typecheck`      | Type-check both Worker (`tsconfig.worker.json`) and Node (`tsconfig.node.json`) TypeScript configs. |
| `npm run lint`           | Run ESLint across the repo, including Web-Standard boundary rules.                                  |
| `npm run format`         | Format repository files in place with Prettier.                                                     |
| `npm run format:check`   | Verify formatting across the repository with Prettier without modifying files.                      |
| `npm test`               | Run the Vitest unit and integration test suites once.                                               |
| `npm run test:watch`     | Run Vitest in watch mode.                                                                           |
| `npm run test:coverage`  | Run tests with V8 coverage (≥ 85% line coverage gate across `src/core/**` and `src/packs/**`).      |
| `npm run inspect`        | Launch `@modelcontextprotocol/inspector` against `dist/cli.js`.                                     |
| `npm run cf-typegen`     | Regenerate Cloudflare Worker binding types (`src/types/worker-configuration.d.ts`) via Wrangler.    |
| `npm run deploy:worker`  | Deploy the Worker to Cloudflare with `wrangler deploy`.                                             |
| `npm run smoke:worker`   | Run the post-deploy live smoke verifier (`scripts/smoke-worker.ts`) against a deployed Worker URL.  |
| `npm run prepublishOnly` | Run typecheck, lint, tests, and CLI build automatically before `npm publish`.                       |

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

Before contributing, read [AGENTS.md](./AGENTS.md) for cross-cutting invariants and [CAPABILITY-MAP.md](./CAPABILITY-MAP.md) for the module dependency graph and links to each `SPEC-*.md`. Every pull request should pass `npm run format:check`, `npm run typecheck`, `npm run lint`, `npm run test:coverage`, and `npm run build`.

---

## Data Attribution & License

All data returned by `opende-mcp` is retrieved live (or briefly cached per TTL) from the respective German federal, state, European Union, and community open-data providers listed above. Every tool response includes explicit `{ source, retrievedAt, cached }` attribution. Please respect each upstream provider's license and fair-use terms when reusing returned data.

Licensed under the [MIT License](./LICENSE).
