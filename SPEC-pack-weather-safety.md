# Spec: `pack-weather-safety`

**Module ID:** `pack-weather-safety` (pack key: `weather`, depends on: `mcp-core`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Provide zero-key German weather, civil protection warnings, river flood gauges, air quality measurements, consumer product/food recalls, and Foreign Office travel advisories.

## Upstream APIs (All Zero-Key)
1. **Bright Sky (DWD):** `https://api.brightsky.dev/current_weather`, `/weather`, `/alerts`
2. **NINA (`warnung.bund.de`):** `https://warnung.bund.de/api31/{mowas|dwd|lhp|police|katwarn}/mapData.json`, `/dashboard/{ars}.json`, `/warnings/{id}.json`
3. **PEGELONLINE:** `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json`
4. **Umweltbundesamt Air Data:** `https://luftdaten.umweltbundesamt.de/api/air-data/v4/...`
5. **Lebensmittelwarnung:** Official `lebensmittelwarnung.de` RSS 2.0 XML feeds (`rssnewsfeed_Alle_DE.xml?type=...`)
6. **Auswärtiges Amt:** `https://www.auswaertiges-amt.de/opendata/travelwarning` & `/travelwarning/{contentId}`

## Tools Exposed (6)

### 1. `de_weather`
- **Input:** `{ lat?: number, lon?: number, city?: string, date?: string (YYYY-MM-DD), includeAlerts?: boolean (default true) }`
- **Behavior:** If `city` is supplied without `lat`/`lon`, resolves coordinates via Photon first. Returns current conditions or hourly summary (temp, precipitation, wind, visibility, icon) + active DWD alerts for that location.
- **Cache TTL:** 10 min (weather), 3 min (alerts).

### 2. `de_official_warnings`
- **Input:** `{ source?: "all" | "mowas" | "dwd" | "lhp" | "police" | "katwarn", ars?: string (12-digit district ARS), query?: string, limit?: number (default 20) }`
- **Behavior:** Fetches `/dashboard/{ars}.json` if `ars` is given, else merges requested `mapData.json` feeds, filters by optional keyword/severity, and returns compact `{ id, source, severity, headline, sentIso, expiresIso }[]`.
- **Cache TTL:** 3 min.

### 3. `de_river_levels`
- **Input:** `{ river?: string (e.g. "RHEIN", "ELBE", "DONAU"), station?: string, limit?: number (default 15) }`
- **Behavior:** Queries PEGELONLINE `stations.json?includeTimeseries=true&includeCurrentMeasurement=true`, filters by river or station name, and returns current water level (`W`, cm), state (`normal` / `low` / `high`), trend, and timestamp.
- **Cache TTL:** 10 min.

### 4. `de_air_quality`
- **Input:** `{ city?: string, state?: BundeslandCode, pollutant?: "PM2.5" | "PM10" | "NO2" | "O3" | "all", limit?: number (default 10) }`
- **Behavior:** Queries UBA air-data stations + latest air quality index / hourly readings, returning station name, city, overall air quality rating, and latest pollutant values (µg/m³).
- **Cache TTL:** 15 min.

### 5. `de_food_recalls`
- **Input:** `{ category?: "food" | "cosmetics" | "consumer_products" | "all", state?: BundeslandCode, query?: string, limit?: number (default 15) }`
- **Behavior:** Fetches latest official recalls from `lebensmittelwarnung.de`, strips raw HTML to clean text, filters by category/state/query, and returns `{ title, publishedDate, affectedStates, reason, manufacturer, url }[]`.
- **Cache TTL:** 15 min.

### 6. `de_travel_advisory`
- **Input:** `{ country: string (ISO-2 code e.g. "JP" or country name e.g. "Japan"), includeDetails?: boolean (default false) }`
- **Behavior:** Looks up the country in `auswaertiges-amt.de/opendata/travelwarning` (cached 1h), returns `warning` / `partialWarning` / `situationWarning` flags, last-modified timestamp, and when `includeDetails: true`, fetches `/travelwarning/{contentId}` and returns clean plain-text section summaries (HTML stripped and truncated safely).
- **Cache TTL:** 1h.

## Testing & Success Criteria
- Unit tests verify HTML-stripping on recalls & travel advisories, city-to-coordinate resolution in `de_weather`, NINA `ars` vs. `mapData` routing, PEGELONLINE river filtering, and graceful handling of empty results.
- Every tool response stays compact and strictly within `mcp-core` truncation limits even when querying broad filters.
