# Spec: `pack-geo-calendar`

**Module ID:** `pack-geo-calendar` (pack key: `geo`, depends on: `mcp-core`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Provide zero-key German geographic lookup (postcodes, streets, localities, geocoding, Bundesland mapping) and calendar tools (state-specific public holidays & school vacations).

## Upstream APIs (All Zero-Key)
1. **OpenPLZ:** `https://openplzapi.org/de/Localities`, `/de/Streets`, `/de/FederalStates`
2. **Photon (Komoot):** `https://photon.komoot.io/api/` & `/reverse` (bounded to Germany `bbox=5.86,47.27,15.04,55.06`)
3. **Feiertage API:** `https://feiertage-api.de/api/?jahr={year}&nur_land={state}`
4. **Mehr-Schulferien:** `https://www.mehr-schulferien.de/api/v2.1/federal-states/{slug}/periods`
5. **OpenHolidays (school-holiday fallback):** `https://openholidaysapi.org/SchoolHolidays?countryIsoCode=DE&subdivisionCode=DE-{state}`

## Tools Exposed (4)

### 1. `de_lookup_postcode`
- **Input:** `{ postalCode?: string, locality?: string, street?: string, limit?: number (1–50, default 15) }` — requires at least one of `postalCode`, `locality`, or `street`.
- **Behavior:** Queries OpenPLZ `/de/Streets` when `street` is provided, else `/de/Localities`. Returns normalized `{ postalCode, locality, municipality, district, federalState: { code, name }, street? }[]`.
- **Cache TTL:** 24h.

### 2. `de_geocode`
- **Input:** Either `{ mode: "forward", query: string, lang?: "de" | "en", limit?: number (default 5) }` OR `{ mode: "reverse", lat: number, lon: number, lang?: "de" | "en" }`.
- **Behavior:** Calls Photon bounded to Germany (optional `germanyOnly: boolean = true`). Returns normalized `{ label, name, street?, postcode?, city?, state?, country, lat, lon }[]`.
- **Cache TTL:** 1h.

### 3. `de_public_holidays`
- **Input:** `{ year: number (2020–2035), state?: BundeslandCode | "NATIONAL" }`
- **Behavior:** Calls `feiertage-api.de`, normalizes into chronological `{ name, date, note?, state }[]`, and computes `isTodayHoliday` + `nextHoliday` helper fields when querying the current year.
- **Cache TTL:** 24h.

### 4. `de_school_holidays`
- **Input:** `{ state: BundeslandCode, startDate?: string (YYYY-MM-DD), endDate?: string (YYYY-MM-DD) }`
- **Date window:** Resolve one explicit inclusive window and send it to every source: start defaults to today (Europe/Berlin), end to start + 1 year; when only a past `endDate` is given, start is `endDate` − 1 year. Windows longer than 1095 days (OpenHolidays' limit) are rejected as `INVALID_INPUT` before any request. Only periods overlapping the window are returned.
- **Behavior:** Maps `BundeslandCode` (e.g., `BY` → `bayern`, `NW` → `nordrhein-westfalen`) to `mehr-schulferien.de` slug, fetches `type=vacation` periods with `start_date`/`end_date`, and returns `{ name, startDate, endDate, durationDays, isActiveToday }[]`.
- **Fallback:** If mehr-schulferien.de fails with a 5xx/52x, 429, timeout, network, local rate-limit, or schema error (but not other 4xx/auth errors), query OpenHolidays instead with the same output shape, `source: "openholidaysapi.org"`, and `data.fallback: { primarySource, reason }` (`reason` is `HTTP <status>` or a structured error code such as `UPSTREAM_TIMEOUT`, `UPSTREAM_SCHEMA_ERROR`, `NETWORK_ERROR`). If the fallback also fails, surface the original mehr-schulferien.de error. Motivation: in December 2026 mehr-schulferien.de rejected TLS handshakes from Cloudflare's network (every Worker subrequest returned HTTP 525) until the maintainer fixed it; the fallback stays as insurance against a repeat or any other outage.
- **Cooldown:** After a fallback-worthy primary failure, skip mehr-schulferien.de for 10 minutes (per process / Worker isolate) and go straight to OpenHolidays, keeping the remembered `reason`. If OpenHolidays fails during the cooldown, retry mehr-schulferien.de as a last resort; any primary success clears the cooldown.
- **Cache TTL:** 24h.

## Testing & Success Criteria
- Unit tests verify all 16 Bundesland code ↔ slug mappings (`BW`..`TH`), OpenPLZ street vs. locality endpoint routing, Photon forward & reverse normalization, and holiday chronological sorting.
- Invalid inputs (e.g., `de_lookup_postcode` with no filter fields, or invalid `state` code) fail cleanly with a clear validation message before hitting the network.
