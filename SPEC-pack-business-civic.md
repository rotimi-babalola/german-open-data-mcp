# Spec: `pack-business-civic`

**Module ID:** `pack-business-civic` (pack keys: `business` and `civic`, depends on: `mcp-core`)
**Map:** [CAPABILITY-MAP.md](./CAPABILITY-MAP.md)

## Objective
Provide zero-key European/German business utilities (ECB exchange rates, EU VAT validation) plus German public news and parliamentary accountability data.

## Upstream APIs (All Zero-Key)
1. **Frankfurter (ECB FX):** `https://api.frankfurter.dev/v1/latest`, `/v1/{YYYY-MM-DD}`, `/v1/currencies`
2. **EU VIES REST API:** `https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number`
3. **Tagesschau API:** `https://www.tagesschau.de/api2u/homepage/`, `/news/`, `/search/` (rate-limited ≤ 50 req/hr in `mcp-core`)
4. **Abgeordnetenwatch API v2:** `https://www.abgeordnetenwatch.de/api/v2/politicians`, `/polls`, `/votes`, `/committees` (rate-limited ≤ 25 req/min in `mcp-core`)

## Tools Exposed (4)

### 1. `eu_exchange_rates` *(pack: `business`)*
- **Input:** `{ base?: string (default "EUR"), symbols?: string[], amount?: number (default 1), date?: string (YYYY-MM-DD, optional historical date) }`
- **Behavior:** Queries `api.frankfurter.dev/v1/...`, validates ISO-4217 currency codes, and returns rates + converted amounts for the requested `amount`.
- **Cache TTL:** 1h (latest), 24h (historical).

### 2. `eu_check_vat` *(pack: `business`)*
- **Input:** `{ vatId: string }` (accepts full string like `"DE123456789"` or `"AT U18522105"` — strips spaces/dashes and extracts 2-letter EU country prefix + number)
- **Behavior:** Calls EU VIES `POST /check-vat-number`. Returns `{ countryCode, vatNumber, valid, requestDate, requestIdentifier, traderName?, traderAddress?, note? }` (explicitly notes when a Member State like `DE` omits company name/address for privacy even when `valid: true`).
- **Cache TTL:** 15 min.

### 3. `de_news` *(pack: `civic`)*
- **Input:** `{ mode?: "homepage" | "news" | "search", query?: string, ressort?: "inland" | "ausland" | "wirtschaft" | "wissen" | "sport", regionId?: number (1–16 Bundesland), limit?: number (default 10, max 25) }`
- **Behavior:** Queries Tagesschau `api2u`, returns compact `{ title, topline?, firstSentence?, date, ressort, tags, shareUrl }[]` (dropping heavy image arrays and nested media blocks).
- **Cache TTL:** 10 min (protects 60 req/hr fair-use limit).

### 4. `de_politicians_votes` *(pack: `civic`)*
- **Input:** `{ resource: "politicians" | "polls" | "committees", query?: string, politicianId?: number, pollId?: number, limit?: number (default 10, max 25) }`
- **Behavior:** Queries `abgeordnetenwatch.de/api/v2`, returning concise summaries (e.g., politician name, party, parliament mandate, question/answer counts, or poll title, date, yes/no/abstain tallies, and individual politician vote when both `politicianId` and `pollId` are provided).
- **Cache TTL:** 30 min.

## Testing & Success Criteria
- Unit tests verify VAT ID parsing (`"DE 123 456 789"` → `{ countryCode: "DE", vatNumber: "123456789" }`, rejecting non-EU prefixes), currency conversion math, Tagesschau response compaction, and Abgeordnetenwatch resource routing.
- Rate limiter integration verified for both `tagesschau.de` and `abgeordnetenwatch.de`.
