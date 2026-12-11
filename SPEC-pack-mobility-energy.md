# Spec: `pack-mobility-energy`

**Module ID:** `pack-mobility-energy` (pack key: `mobility`, depends on: `mcp-core`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Provide zero-key live German motorway status (`verkehr.autobahn.de`) and electricity grid generation/demand analytics (`smard.de`).

## Upstream APIs (All Zero-Key)
1. **Autobahn App API:** `https://verkehr.autobahn.de/o/autobahn/{roadId}/services/{roadworks|closure|warning|webcam|parking_lorry|electric_charging_station}`
2. **SMARD (Bundesnetzagentur):** `https://www.smard.de/app/chart_data/{filter}/{region}/index_{resolution}.json` & `{filter}_{region}_{resolution}_{timestamp}.json`

## Tools Exposed (2)

### 1. `de_autobahn_status`
- **Input:**
  ```ts
  {
    roadId?: string; // e.g. "A3", "A9" (omit to list all available Autobahn IDs)
    services?: ("roadworks" | "closure" | "warning" | "webcam" | "parking" | "ev_charging")[]; // default ["closure", "warning", "roadworks"]
    query?: string;  // optional substring filter on title/subtitle/description (e.g. "Frankfurt")
    limitPerService?: number; // default 15, max 50
  }
  ```
- **Behavior:**
  - Normalizes `roadId` (`"a 3"` → `"A3"`).
  - If `roadId` is omitted, returns the list of valid Autobahn IDs from `GET /`.
  - Queries selected services in parallel (`Promise.allSettled`), converts string coordinates (`lat`/`long`) to numbers, applies optional text filter, and returns compact summaries + counts (`totalCount`, `returnedCount`, `items[]`, `degradedServices[]`).
- **Cache TTL:** 2 min (`closure`, `warning`, `webcam`), 5 min (`roadworks`, `parking`, `ev_charging`), 24h (road list).

### 2. `de_electricity_grid`
- **Input:**
  ```ts
  {
    region?: "DE" | "DE-LU" | "50Hertz" | "Amprion" | "TenneT" | "TransnetBW"; // default "DE"
    resolution?: "hour" | "day" | "week"; // default "hour"
    lookbackPoints?: number; // default 24 (last 24 hours/days), max 168
  }
  ```
- **Behavior:**
  - Fetches latest index timestamp + data chunks for total grid consumption (`410`) and key generation sources (solar `4068`, onshore wind `4067`, offshore wind `1225`, hydro `1226`, biomass `4066`, gas `4071`, lignite `1223`, hard coal `4069`).
  - Computes latest snapshot + period summary: total demand (MW), total generation (MW), **renewable share %**, breakdown by source, and recent trend points.
- **Cache TTL:** 15 min.

## Testing & Success Criteria
- Unit tests verify:
  - `roadId` normalization (`"a3"`, `"A 9"` → `"A3"`, `"A9"`) and partial-failure resilience when one Autobahn service fails.
  - SMARD two-step index → latest chunk fetch, handling null trailing values in the latest incomplete SMARD block, and accurate renewable share % calculation.
