# Design System — Cohere Editorial Enterprise (`DESIGN.md`)

Adapted from the Cohere `DESIGN.md` profile in `VoltAgent/awesome-design-md` for the `opende-mcp` bilingual (`/` EN, `/de/` DE) Astro static site (`site/`) served by Cloudflare Workers Static Assets (`wrangler.jsonc` `assets`).

## 1. Visual Theme & Atmosphere

Calm, authoritative enterprise-AI editorial aesthetic built on crisp contrast and surface alternation:

- Stark white editorial canvas (`#ffffff`) broken by full-bleed **Deep Enterprise Green** (`#003c33`), **Warm Mineral Oat** (`#f0eee9`), and **Near-Black** (`#17171c`) structural bands.
- Mostly flat elevation: hierarchy comes from typography scale, generous whitespace, surface alternation, 22px rounded containers, and thin `1px` rules (`#d9d6cf`, `#e5e7eb`, subtle dark translucent hairlines) rather than drop shadows.
- **Coral (`#ff7759`)** is reserved strictly as a restrained editorial accent and warm visual marker, never as a sprawling background fill or loud CTA color.

## 2. Color Palette & Roles

| Role                  | Token                     | Hex                   | Usage                                                                |
| --------------------- | ------------------------- | --------------------- | -------------------------------------------------------------------- |
| Primary Ink           | `--color-ink`             | `#17171c`             | Display headings, primary pill CTAs, dark footer & code wells        |
| Body Ink              | `--color-body`            | `#212121`             | Primary body text on light surfaces                                  |
| Muted Ink             | `--color-muted`           | `#595960`             | Secondary descriptions & captions on light surfaces (≥ 7:1 on white) |
| Canvas (Light)        | `--color-canvas`          | `#ffffff`             | Default editorial background                                         |
| Warm Mineral          | `--color-mineral`         | `#f0eee9`             | Secondary editorial surface and hero pack panel                      |
| Deep Enterprise Green | `--color-forest`          | `#003c33`             | Hero command panel and full-bleed pack-filtering band                |
| Deep Green Well       | `--color-forest-deep`     | `#072a24`             | Recessed code surface on deep green band                             |
| Dark Surface          | `--color-dark-surface`    | `#232329`             | Recessed code/tile surface on dark near-black band                   |
| Text on Dark          | `--color-on-dark`         | `#ffffff`             | Headings and primary copy on dark green / near-black bands           |
| Muted on Dark         | `--color-on-dark-muted`   | `#d0ddd8` / `#b4b4bf` | Secondary copy on deep green / near-black surfaces (≥ 7:1)           |
| Coral Accent          | `--color-coral`           | `#ff7759`             | Editorial markers, focus rings on dark, subtle accent indicators     |
| Coral Accessible Ink  | `--color-coral-ink`       | `#a8341c`             | High-contrast coral-family inline marker on light surfaces (≥ 5.4:1) |
| Hairline Border       | `--color-hairline`        | `#d9d6cf`             | Structural 1px dividers on light surfaces                            |
| Subtle Border         | `--color-border-subtle`   | `#e5e7eb`             | Hairline rules in navigation and lists                               |
| Dark Hairline         | `--color-hairline-dark`   | `#2e3138`             | Structural 1px dividers on dark near-black surfaces                  |
| Forest Hairline       | `--color-hairline-forest` | `#1e5b50`             | Structural 1px dividers on deep enterprise green surfaces            |

## 3. Typography Rules

Zero external third-party font requests are made on the landing site (self-hosted local assets only). The system preserves Cohere's font stack with high-legibility system fallbacks:

- **Display:** `--font-display: "CohereText", "Suisse Intl", "Helvetica Neue", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  - Weight `400`–`500`, tight tracking (`-0.025em` to `-0.03em`), balanced wrapping (`text-wrap: balance`), `line-height: 1.05`–`1.14`.
- **Body / UI:** `--font-sans: "Unica77 Cohere Web", "Suisse Intl", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  - Body `16px` (`1rem`), `line-height: 1.6`, measure `65ch`, `text-wrap: pretty`.
  - Labels, nav links, and table headers stay sentence case, untracked (no tracked uppercase eyebrows).
- **Code / Technical Data:** `--font-mono: "CohereMono", "SF Mono", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`
  - Reserved strictly for JSON snippets, MCP endpoints, HTTP headers, query parameters, and tool identifiers (`13px`–`14px`, `line-height: 1.55`).

## 4. Component & Layout Principles

- **Container:** Capped at `1320px` (`--container`) with responsive side gutters (`20px` mobile → `48px` tablet → `64px` desktop).
- **Spacing Scale:** Tokenized `8px`-anchored scale (`--space-2xs` 4px to `--space-4xl` 112px); generous vertical separation between bands.
- **Navigation:** Three-zone Cohere header (wordmark left, section anchors centered, quiet `/healthz`, GitHub, and `EN`/`DE` locale switcher right).
- **Hero:** Editorial copy above a signature **two-card composition** (`22px` radius): wide Deep Enterprise Green (`#003c33`) live MCP endpoint & quick-connect panel beside a Warm Mineral Oat (`#f0eee9`) 5-pack data directory.
- **Buttons:** Primary CTA is a full pill (`999px` radius), min-height `44px`, near-black `#17171c` with `#ffffff` text on light surfaces; secondary actions are clean underlined links; progressive-enhancement copy buttons sit inside the endpoint well and code blocks.
- **Depth:** Flat surfaces, `22px` major container radii, `14px` inner code block radii, zero nested bordered cards, zero drop-shadow clutter.
- **Accessibility, SEO & Unfurling:** Semantic HTML5 + Astro static build, `:focus-visible` instant high-contrast outlines, skip-to-content link, `overflow-x: clip`, `prefers-reduced-motion: reduce` fallback, WCAG AA/AAA contrast across every band, localized Open Graph / Twitter Card `1200×630` PNG previews (`/og-en.png`, `/og-de.png`), `canonical` + `hreflang` alternates, JSON-LD structured data, `robots.txt`, and `sitemap-index.xml`.
