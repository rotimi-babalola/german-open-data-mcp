import { KEY_HEADERS, PACKS_HEADER } from "./core/config.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "./core/http.js";
import { SERVER_NAME } from "./server.js";

export interface LandingPageOptions {
  origin: string;
  version?: string;
  docsUrl?: string;
  defaultTools?: number;
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

export function resolveSafeHttpUrl(rawUrl: string | undefined, fallback: string): string {
  if (rawUrl === undefined) {
    return fallback;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return trimmed;
    }
  } catch {
    // Fall back when the configured URL is not a valid HTTP(S) URL.
  }
  return fallback;
}

function formatJsonCodeBlock(payload: unknown): string {
  return `<pre><code>${escapeHtml(JSON.stringify(payload, null, 2))}</code></pre>`;
}

const BRAND_MARK_SVG = [
  '<svg class="brand-mark" width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">',
  '<rect x="1.5" y="3.5" width="11" height="7" rx="3.5" fill="currentColor"/>',
  '<rect x="9.5" y="11.5" width="11" height="7" rx="3.5" fill="var(--color-coral)"/>',
  '<circle cx="17" cy="7" r="3" fill="var(--color-forest)"/>',
  "</svg>",
].join("");

const BRAND_MARK_DARK_SVG = [
  '<svg class="brand-mark" width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">',
  '<rect x="1.5" y="3.5" width="11" height="7" rx="3.5" fill="currentColor"/>',
  '<rect x="9.5" y="11.5" width="11" height="7" rx="3.5" fill="var(--color-coral)"/>',
  '<circle cx="17" cy="7" r="3" fill="var(--color-forest-soft)"/>',
  "</svg>",
].join("");

const LANDING_PAGE_CSS = `/* Hallmark · theme: Cohere DESIGN.md (by request) · genre: modern-minimal · posture: full-palette · hero: Stage · nav: three-zone · footer: mast · redesign: full */
/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · cut: removed pill clutter, card-in-card borders, and 3-column orphan layout in favor of Cohere surface bands */
/* Hallmark · waive 1 · worker-discovery contract forbids external link tags · local Cohere font stack follows DESIGN.md with zero external requests */
/* Hallmark · waive 7b · surface: absolute pinned by Cohere DESIGN.md · white editorial canvas anchors the requested Cohere design system */
:root {
  color-scheme: light;
  --color-canvas: #ffffff;
  --color-mineral: #f0eee9;
  --color-mineral-deep: #e6e2d9;
  --color-ink: #17171c;
  --color-ink-hover: #2c2c34;
  --color-body: #212121;
  --color-muted: #595960;
  --color-muted-mineral: #4a4a50;
  --color-forest: #003c33;
  --color-forest-deep: #072a24;
  --color-forest-soft: #6baf7a;
  --color-on-dark: #ffffff;
  --color-on-dark-muted: #d0ddd8;
  --color-on-ink-muted: #b4b4bf;
  --color-code-ink: #f4f4f6;
  --color-code-forest: #eef5f2;
  --color-coral: #ff7759;
  --color-coral-soft: #ffad9b;
  --color-coral-ink: #a8341c;
  --color-hairline: #d9d6cf;
  --color-border-subtle: #e5e7eb;
  --color-hairline-forest: #1e5b50;
  --color-hairline-dark: #2e3138;
  --color-focus-light: #003c33;
  --color-focus-dark: #ff7759;
  --color-selection-bg: #003c33;
  --color-selection-ink: #ffffff;
  --font-display: "CohereText", "Suisse Intl", "Helvetica Neue", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-sans: "Unica77 Cohere Web", "Suisse Intl", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "CohereMono", "SF Mono", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --space-3xs: 2px;
  --space-2xs: 4px;
  --space-xs: 8px;
  --space-sm: 12px;
  --space-md: 16px;
  --space-lg: 24px;
  --space-xl: 36px;
  --space-2xl: 56px;
  --space-3xl: 80px;
  --space-4xl: 112px;
  --container: 1320px;
  --gutter: clamp(20px, 4vw, 56px);
  --radius-card: 22px;
  --radius-code: 14px;
  --radius-sm: 8px;
  --radius-pill: 999px;
  --dur-micro: 120ms;
  --dur-short: 200ms;
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --z-base: 1;
  --z-sticky-nav: 300;
}
*, *::before, *::after { box-sizing: border-box; }
html {
  overflow-x: clip;
  scroll-behavior: smooth;
  scroll-padding-top: var(--space-3xl);
  scrollbar-color: var(--color-hairline) var(--color-canvas);
}
body {
  margin: 0;
  overflow-x: clip;
  background-color: var(--color-canvas);
  color: var(--color-body);
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
::selection {
  background-color: var(--color-selection-bg);
  color: var(--color-selection-ink);
}
.skip-link {
  position: absolute;
  left: var(--space-md);
  top: var(--space-sm);
  z-index: var(--z-sticky-nav);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-pill);
  background-color: var(--color-ink);
  color: var(--color-on-dark);
  text-decoration: none;
  font-size: 0.9375rem;
  font-weight: 500;
  transform: translateY(-220%);
}
.skip-link:focus-visible {
  transform: translateY(0);
  outline: 2px solid var(--color-focus-dark);
  outline-offset: 2px;
}
.container {
  width: 100%;
  max-width: var(--container);
  margin-inline: auto;
  padding-inline: var(--gutter);
}
a {
  color: var(--color-ink);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.22em;
  transition: color var(--dur-micro) var(--ease-out), opacity var(--dur-micro) var(--ease-out);
}
a:focus-visible {
  outline: 2px solid var(--color-focus-light);
  outline-offset: 3px;
  border-radius: var(--space-2xs);
}
code {
  font-family: var(--font-mono);
  font-size: 0.875em;
  font-variant-numeric: tabular-nums;
}
h1, h2, h3 {
  margin: 0;
  font-family: var(--font-display);
  font-weight: 400;
  color: var(--color-ink);
  overflow-wrap: break-word;
  min-width: 0;
  text-wrap: balance;
}
p {
  margin: 0;
  text-wrap: pretty;
}
.site-header {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky-nav);
  background-color: var(--color-canvas);
  border-bottom: 1px solid var(--color-border-subtle);
}
.nav-inner {
  min-height: 72px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-lg);
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: 44px;
  text-decoration: none;
  font-family: var(--font-display);
  font-size: 1.125rem;
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--color-ink);
  white-space: nowrap;
}
.brand-mark { flex-shrink: 0; display: block; }
.nav-links {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: var(--space-xl);
  min-width: 0;
  overflow-x: auto;
}
.nav-links a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.9375rem;
  color: var(--color-muted);
  text-decoration: none;
  white-space: nowrap;
}
.nav-links a:hover { color: var(--color-ink); }
.nav-actions {
  display: flex;
  align-items: center;
  gap: var(--space-lg);
}
.nav-quiet-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.9375rem;
  color: var(--color-ink);
  text-decoration: none;
  white-space: nowrap;
}
.nav-quiet-link:hover { text-decoration: underline; }
.hero {
  padding-block: var(--space-xl) var(--space-3xl);
  background-color: var(--color-canvas);
}
.hero-head {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  align-items: end;
  gap: var(--space-xl) var(--space-2xl);
}
.hero-title {
  font-size: clamp(2.5rem, 4.4vw, 3.85rem);
  line-height: 1.05;
  letter-spacing: -0.03em;
  max-width: 18ch;
}
.hero-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-lg);
  padding-bottom: var(--space-2xs);
}
.hero-lead {
  font-size: 1.0625rem;
  line-height: 1.55;
  color: var(--color-muted);
  max-width: 46ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-lg);
}
.btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  padding: var(--space-sm) var(--space-lg);
  border-radius: var(--radius-pill);
  background-color: var(--color-ink);
  color: var(--color-on-dark);
  font-size: 0.9375rem;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color var(--dur-micro) var(--ease-out), transform var(--dur-micro) var(--ease-out);
}
.btn-primary:hover {
  background-color: var(--color-ink-hover);
  transform: translateY(-1px);
}
.btn-primary:active { transform: translateY(0); }
.link-secondary {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.9375rem;
  font-weight: 500;
  color: var(--color-ink);
  text-decoration: underline;
  white-space: nowrap;
}
.link-secondary:hover { color: var(--color-forest); }
.hero-stage {
  margin-top: var(--space-xl);
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: var(--space-lg);
  align-items: stretch;
}
.panel-forest {
  background-color: var(--color-forest);
  color: var(--color-on-dark);
  border-radius: var(--radius-card);
  padding: var(--space-lg) var(--space-xl);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--space-md);
  min-width: 0;
}
.panel-forest a {
  color: var(--color-on-dark);
  text-decoration: underline;
}
.panel-forest a:hover { color: var(--color-coral-soft); }
.panel-forest a:focus-visible { outline-color: var(--color-focus-dark); }
.panel-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-sm);
  padding-bottom: var(--space-md);
  border-bottom: 1px solid var(--color-hairline-forest);
  font-size: 0.9375rem;
  color: var(--color-on-dark-muted);
}
.panel-version {
  font-family: var(--font-mono);
  font-size: 0.875rem;
  color: var(--color-coral-soft);
  font-variant-numeric: tabular-nums;
}
.endpoint-well {
  background-color: var(--color-forest-deep);
  border: 1px solid var(--color-hairline-forest);
  border-radius: var(--radius-code);
  padding: var(--space-lg);
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.endpoint-label {
  font-size: 0.875rem;
  color: var(--color-on-dark-muted);
}
.endpoint-url {
  font-size: 1.0625rem;
  color: var(--color-on-dark);
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.spec-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-md);
  padding-top: var(--space-lg);
  border-top: 1px solid var(--color-hairline-forest);
}
.spec-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
  min-width: 0;
}
.spec-value {
  font-family: var(--font-display);
  font-size: 1.625rem;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--color-on-dark);
  font-variant-numeric: tabular-nums;
}
.spec-caption {
  font-size: 0.875rem;
  color: var(--color-on-dark-muted);
}
.panel-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  padding-top: var(--space-xs);
  font-size: 0.9375rem;
}
.panel-links a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
}
.panel-mineral {
  background-color: var(--color-mineral);
  color: var(--color-ink);
  border-radius: var(--radius-card);
  padding: var(--space-lg) var(--space-xl);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--space-md);
  min-width: 0;
}
.panel-mineral-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-sm);
  padding-bottom: var(--space-md);
  border-bottom: 1px solid var(--color-hairline);
}
.panel-mineral-title {
  font-family: var(--font-display);
  font-size: 1.25rem;
  line-height: 1.25;
  color: var(--color-ink);
}
.panel-mineral-tag {
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--color-coral-ink);
  white-space: nowrap;
}
.pack-directory {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.pack-directory li {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-sm);
  border-bottom: 1px solid var(--color-hairline);
}
.pack-directory li:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.pack-name {
  font-family: var(--font-mono);
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--color-ink);
}
.pack-desc {
  font-size: 0.9375rem;
  line-height: 1.45;
  color: var(--color-muted-mineral);
}
.band {
  padding-block: var(--space-4xl);
}
.band-canvas {
  background-color: var(--color-canvas);
  border-top: 1px solid var(--color-border-subtle);
}
.band-forest {
  background-color: var(--color-forest);
  color: var(--color-on-dark);
}
.band-mineral {
  background-color: var(--color-mineral);
  color: var(--color-ink);
}
.section-head {
  display: grid;
  grid-template-columns: minmax(0, 6fr) minmax(0, 6fr);
  align-items: end;
  gap: var(--space-lg) var(--space-2xl);
  margin-bottom: var(--space-2xl);
}
.section-title {
  font-size: clamp(2rem, 3.2vw, 2.875rem);
  line-height: 1.1;
  letter-spacing: -0.025em;
  max-width: 18ch;
}
.section-lead {
  font-size: 1.0625rem;
  line-height: 1.55;
  color: var(--color-muted);
  max-width: 56ch;
}
.band-forest .section-title,
.band-forest h3 {
  color: var(--color-on-dark);
}
.band-forest .section-lead {
  color: var(--color-on-dark-muted);
}
.band-forest code {
  color: var(--color-on-dark);
}
.clients-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2xl) var(--space-xl);
}
.client-item {
  border-top: 1px solid var(--color-hairline);
  padding-top: var(--space-lg);
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  min-width: 0;
}
.client-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-sm);
}
.client-head h3 {
  font-size: 1.375rem;
  line-height: 1.25;
  letter-spacing: -0.015em;
}
.client-file {
  font-size: 0.875rem;
  color: var(--color-muted);
}
.code-dark pre {
  margin: 0;
  padding: var(--space-lg);
  background-color: var(--color-ink);
  color: var(--color-code-ink);
  border-radius: var(--radius-code);
  overflow-x: auto;
  line-height: 1.55;
}
.code-dark pre code {
  font-size: 0.84rem;
  color: var(--color-code-ink);
}
.code-forest pre {
  margin: 0;
  padding: var(--space-lg);
  background-color: var(--color-forest-deep);
  color: var(--color-code-forest);
  border: 1px solid var(--color-hairline-forest);
  border-radius: var(--radius-code);
  overflow-x: auto;
  line-height: 1.55;
}
.code-forest pre code {
  font-size: 0.84rem;
  color: var(--color-code-forest);
}
.inline-note {
  font-size: 0.9375rem;
  line-height: 1.55;
  color: var(--color-muted);
  max-width: 62ch;
}
.inline-note code {
  color: var(--color-ink);
}
.split-band {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-2xl);
  align-items: start;
}
.split-copy {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}
.pack-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  list-style: none;
  margin: 0;
  padding: 0;
}
.pack-chips li {
  padding: var(--space-xs) var(--space-md);
  border: 1px solid var(--color-hairline-forest);
  border-radius: var(--radius-pill);
  font-family: var(--font-mono);
  font-size: 0.875rem;
  color: var(--color-on-dark);
}
.snippet-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-xl);
  min-width: 0;
}
.snippet-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  min-width: 0;
}
.snippet-block h3 {
  font-size: 1.25rem;
  line-height: 1.3;
  letter-spacing: -0.01em;
}
.keyed-layout {
  display: grid;
  grid-template-columns: minmax(0, 6fr) minmax(0, 6fr);
  gap: var(--space-2xl);
  align-items: start;
}
.keyed-layout > *,
.split-band > *,
.prompts-layout > *,
.footer-grid > * {
  min-width: 0;
}
.keyed-table {
  width: 100%;
  border-collapse: collapse;
}
.keyed-table th,
.keyed-table td {
  text-align: left;
  padding-block: var(--space-md);
  padding-inline: 0 var(--space-md);
  border-bottom: 1px solid var(--color-hairline);
  vertical-align: top;
}
.keyed-table th {
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--color-muted);
  white-space: nowrap;
}
.keyed-table td:last-child,
.keyed-table th:last-child {
  padding-right: 0;
}
.keyed-tool {
  font-weight: 500;
  color: var(--color-ink);
  white-space: nowrap;
}
.keyed-header {
  color: var(--color-coral-ink);
  overflow-wrap: anywhere;
}
.keyed-source {
  color: var(--color-muted);
  font-size: 0.9375rem;
}
.keyed-note {
  margin-top: var(--space-lg);
}
.prompts-layout {
  display: grid;
  grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
  gap: var(--space-2xl);
  align-items: start;
}
.prompts-intro {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}
.prompts-intro .section-lead {
  color: var(--color-muted-mineral);
}
.prompt-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--color-hairline);
}
.prompt-list li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--space-lg);
  padding-block: var(--space-lg);
  border-bottom: 1px solid var(--color-hairline);
}
.prompt-quote {
  font-family: var(--font-display);
  font-size: 1.25rem;
  line-height: 1.4;
  letter-spacing: -0.01em;
  color: var(--color-ink);
}
.prompt-pack {
  font-family: var(--font-mono);
  font-size: 0.875rem;
  color: var(--color-coral-ink);
  white-space: nowrap;
}
.site-footer {
  background-color: var(--color-ink);
  color: var(--color-on-dark);
  padding-block: var(--space-3xl) var(--space-2xl);
}
.site-footer a {
  color: var(--color-on-ink-muted);
  text-decoration: none;
}
.site-footer a:hover {
  color: var(--color-on-dark);
  text-decoration: underline;
}
.site-footer a:focus-visible {
  outline-color: var(--color-focus-dark);
}
.footer-grid {
  display: grid;
  grid-template-columns: minmax(0, 6fr) minmax(0, 3fr) minmax(0, 3fr);
  gap: var(--space-2xl);
  padding-bottom: var(--space-2xl);
  border-bottom: 1px solid var(--color-hairline-dark);
}
.footer-brand {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}
.footer-wordmark {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--color-on-dark);
}
.footer-summary {
  font-size: 0.9375rem;
  line-height: 1.6;
  color: var(--color-on-ink-muted);
  max-width: 44ch;
}
.footer-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.footer-heading {
  font-size: 0.9375rem;
  font-weight: 500;
  color: var(--color-on-dark);
  margin-bottom: var(--space-xs);
}
.footer-col a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.9375rem;
}
.footer-meta-text {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.9375rem;
  color: var(--color-on-ink-muted);
}
.footer-meta-text code {
  color: var(--color-coral-soft);
}
.footer-bottom {
  padding-top: var(--space-lg);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--space-md);
  font-size: 0.875rem;
  color: var(--color-on-ink-muted);
}
@media (max-width: 1024px) {
  .hero-head,
  .hero-stage,
  .section-head,
  .split-band,
  .keyed-layout,
  .prompts-layout,
  .footer-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .hero {
    padding-block: var(--space-xl) var(--space-2xl);
  }
  .band {
    padding-block: var(--space-3xl);
  }
}
@media (max-width: 860px) {
  .nav-inner {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--space-xs) var(--space-md);
    padding-block: var(--space-xs);
  }
  .nav-links {
    grid-column: 1 / -1;
    order: 3;
    justify-content: flex-start;
    gap: var(--space-md);
    padding-top: var(--space-xs);
    border-top: 1px solid var(--color-border-subtle);
  }
  .clients-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 640px) {
  .nav-links a {
    font-size: 0.875rem;
  }
  .nav-actions {
    gap: var(--space-md);
  }
  .spec-value {
    font-size: 1.375rem;
  }
  .pack-directory li {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-2xs);
  }
  .keyed-table thead {
    display: none;
  }
  .keyed-table,
  .keyed-table tbody,
  .keyed-table tr,
  .keyed-table td {
    display: block;
    width: 100%;
  }
  .keyed-table tr {
    padding-block: var(--space-md);
    border-bottom: 1px solid var(--color-hairline);
  }
  .keyed-table td {
    border-bottom: 0;
    padding: var(--space-2xs) 0;
  }
  .prompt-list li {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xs);
  }
  .panel-forest,
  .panel-mineral {
    padding: var(--space-lg);
  }
}
@media (max-width: 360px) {
  .spec-strip {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  *, *::before, *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}`;

export function renderLandingPageHtml(options: LandingPageOptions): string {
  const version = options.version ?? DEFAULT_VERSION;
  const defaultTools = options.defaultTools ?? 16;
  const safeDocsHref = resolveSafeHttpUrl(options.docsUrl, PROJECT_REPO_URL);
  const normalizedOrigin = options.origin.replace(/\/+$/, "");
  const mcpUrl = `${normalizedOrigin}/mcp`;
  const filteredMcpUrl = `${mcpUrl}?packs=geo,weather`;

  const antigravitySnippet = formatJsonCodeBlock({
    mcpServers: { opende: { serverUrl: mcpUrl } },
  });
  const claudeDesktopSnippet = formatJsonCodeBlock({
    mcpServers: { opende: { command: "npx", args: ["-y", "mcp-remote", mcpUrl] } },
  });
  const cursorSnippet = formatJsonCodeBlock({
    mcpServers: { opende: { url: mcpUrl } },
  });
  const vsCodeSnippet = formatJsonCodeBlock({
    servers: { opende: { type: "http", url: mcpUrl } },
  });
  const packsUrlSnippet = formatJsonCodeBlock({
    mcpServers: { opende: { url: filteredMcpUrl } },
  });
  const packsHeaderSnippet = formatJsonCodeBlock({
    mcpServers: {
      opende: { url: mcpUrl, headers: { [PACKS_HEADER]: "geo,weather,mobility" } },
    },
  });
  const keyedHeadersSnippet = formatJsonCodeBlock({
    mcpServers: {
      opende: {
        url: mcpUrl,
        headers: {
          [KEY_HEADERS.tankerkoenig]: "your-tankerkoenig-key",
          [KEY_HEADERS.bundestagDip]: "your-bundestag-dip-key",
          [KEY_HEADERS.lobbyregister]: "your-lobbyregister-key",
        },
      },
    },
  });

  const escapedName = escapeHtml(SERVER_NAME);
  const escapedVersion = escapeHtml(version);
  const escapedTools = escapeHtml(String(defaultTools));
  const escapedMcpUrl = escapeHtml(mcpUrl);
  const escapedDocsHref = escapeHtml(safeDocsHref);
  const escapedPacksHeader = escapeHtml(PACKS_HEADER);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Zero-install remote Streamable HTTP MCP server wrapping open German and EU public datasets across 5 default packs.">
  <title>${escapedName} | Remote MCP Server</title>
  <style>${LANDING_PAGE_CSS}</style>
</head>
<body id="top">
  <a class="skip-link" href="#main-content">Skip to content</a>

  <header class="site-header">
    <div class="container nav-inner">
      <a class="brand" href="#top" aria-label="${escapedName} home">
        ${BRAND_MARK_SVG}
        <span>${escapedName}</span>
      </a>
      <nav class="nav-links" aria-label="Page sections">
        <a href="#client-setup">Clients</a>
        <a href="#pack-filtering">Tool packs</a>
        <a href="#keyed-tools">Keyed tools</a>
        <a href="#sample-prompts">Sample prompts</a>
      </nav>
      <div class="nav-actions">
        <a class="nav-quiet-link" href="/healthz">Health</a>
        <a class="nav-quiet-link" href="${escapedDocsHref}" rel="noopener noreferrer">GitHub</a>
      </div>
    </div>
  </header>

  <main id="main-content">
    <section class="hero" aria-labelledby="hero-heading">
      <div class="container">
        <div class="hero-head">
          <h1 class="hero-title" id="hero-heading">Open German data for MCP clients.</h1>
          <div class="hero-copy">
            <p class="hero-lead">Zero-install remote Streamable HTTP MCP server wrapping ${escapedTools} zero-key tools across 5 default German and EU public data packs.</p>
            <div class="hero-actions">
              <a class="btn-primary" href="#client-setup">Connect your client</a>
              <a class="link-secondary" href="${escapedDocsHref}" rel="noopener noreferrer">GitHub documentation</a>
            </div>
          </div>
        </div>

        <div class="hero-stage">
          <div class="panel-forest">
            <div class="panel-meta">
              <span>Streamable HTTP endpoint</span>
              <span class="panel-version">v${escapedVersion}</span>
            </div>

            <div class="endpoint-well">
              <span class="endpoint-label">MCP endpoint</span>
              <code class="endpoint-url">${escapedMcpUrl}</code>
            </div>

            <div class="spec-strip">
              <div class="spec-item">
                <span class="spec-value">${escapedTools}</span>
                <span class="spec-caption">Zero-key tools</span>
              </div>
              <div class="spec-item">
                <span class="spec-value">5</span>
                <span class="spec-caption">Default packs</span>
              </div>
              <div class="spec-item">
                <span class="spec-value">Stateless</span>
                <span class="spec-caption">Cloudflare Workers</span>
              </div>
            </div>

            <nav class="panel-links" aria-label="Server endpoints">
              <a href="/healthz">Health Check (/healthz)</a>
              <a href="/mcp">MCP Endpoint (/mcp)</a>
            </nav>
          </div>

          <aside class="panel-mineral" aria-label="Default tool packs">
            <div class="panel-mineral-head">
              <p class="panel-mineral-title">Default open-data packs</p>
              <span class="panel-mineral-tag">No API key required</span>
            </div>
            <ul class="pack-directory">
              <li>
                <span class="pack-name">geo</span>
                <span class="pack-desc">OpenPLZ postcodes, Photon geocoding, public and school holidays</span>
              </li>
              <li>
                <span class="pack-name">weather</span>
                <span class="pack-desc">DWD weather, NINA warnings, river levels, air quality, recalls, travel</span>
              </li>
              <li>
                <span class="pack-name">mobility</span>
                <span class="pack-desc">Autobahn traffic alerts and SMARD electricity grid data</span>
              </li>
              <li>
                <span class="pack-name">business</span>
                <span class="pack-desc">ECB exchange rates and EU VIES VAT validation</span>
              </li>
              <li>
                <span class="pack-name">civic</span>
                <span class="pack-desc">Tagesschau headlines and Abgeordnetenwatch parliamentary votes</span>
              </li>
            </ul>
          </aside>
        </div>
      </div>
    </section>

    <section class="band band-canvas" aria-labelledby="client-setup">
      <div class="container">
        <div class="section-head">
          <h2 class="section-title" id="client-setup">Connect your MCP client</h2>
          <p class="section-lead">Copy a snippet below to connect directly to this deployment without installing Node.js.</p>
        </div>

        <div class="clients-grid">
          <article class="client-item">
            <div class="client-head">
              <h3>Antigravity</h3>
              <code class="client-file">mcp_config.json</code>
            </div>
            <div class="code-dark">${antigravitySnippet}</div>
          </article>

          <article class="client-item">
            <div class="client-head">
              <h3>Claude Desktop</h3>
              <code class="client-file">claude_desktop_config.json</code>
            </div>
            <div class="code-dark">${claudeDesktopSnippet}</div>
            <p class="inline-note">Or add <code>${escapedMcpUrl}</code> directly in Settings &rarr; Connectors if supported.</p>
          </article>

          <article class="client-item">
            <div class="client-head">
              <h3>Cursor</h3>
              <code class="client-file">.cursor/mcp.json</code>
            </div>
            <div class="code-dark">${cursorSnippet}</div>
          </article>

          <article class="client-item">
            <div class="client-head">
              <h3>VS Code</h3>
              <code class="client-file">.vscode/mcp.json</code>
            </div>
            <div class="code-dark">${vsCodeSnippet}</div>
          </article>
        </div>
      </div>
    </section>

    <section class="band band-forest" aria-labelledby="pack-filtering">
      <div class="container split-band">
        <div class="split-copy">
          <h2 class="section-title" id="pack-filtering">Filter tool packs</h2>
          <p class="section-lead">Keep your LLM context lean by selecting only the packs you need via the <code>?packs=</code> query parameter or the <code>${escapedPacksHeader}</code> header (<code>?packs=</code> takes precedence).</p>
          <ul class="pack-chips" aria-label="Supported pack values">
            <li>geo</li>
            <li>weather</li>
            <li>mobility</li>
            <li>business</li>
            <li>civic</li>
            <li>keyed</li>
            <li>all</li>
          </ul>
        </div>

        <div class="snippet-stack">
          <article class="snippet-block">
            <h3>Via query parameter (<code>?packs=</code>)</h3>
            <div class="code-forest">${packsUrlSnippet}</div>
          </article>

          <article class="snippet-block">
            <h3>Via request header (<code>${escapedPacksHeader}</code>)</h3>
            <div class="code-forest">${packsHeaderSnippet}</div>
          </article>
        </div>
      </div>
    </section>

    <section class="band band-canvas" aria-labelledby="keyed-tools">
      <div class="container">
        <div class="section-head">
          <h2 class="section-title" id="keyed-tools">Optional keyed tools</h2>
          <p class="section-lead">This Worker stores zero third-party API keys. All 3 optional keyed tools are off by default and unlock strictly per request when you supply your own personal key header.</p>
        </div>

        <div class="keyed-layout">
          <div>
            <table class="keyed-table">
              <thead>
                <tr>
                  <th scope="col">Tool</th>
                  <th scope="col">Request header</th>
                  <th scope="col">Upstream API</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td class="keyed-tool"><code>de_fuel_prices</code></td>
                  <td class="keyed-header"><code>${escapeHtml(KEY_HEADERS.tankerkoenig)}</code></td>
                  <td class="keyed-source">Tankerk&ouml;nig fuel prices</td>
                </tr>
                <tr>
                  <td class="keyed-tool"><code>de_bundestag_bills</code></td>
                  <td class="keyed-header"><code>${escapeHtml(KEY_HEADERS.bundestagDip)}</code></td>
                  <td class="keyed-source">Bundestag DIP legislation</td>
                </tr>
                <tr>
                  <td class="keyed-tool"><code>de_lobbyregister</code></td>
                  <td class="keyed-header"><code>${escapeHtml(KEY_HEADERS.lobbyregister)}</code></td>
                  <td class="keyed-source">Bundestag Lobbyregister</td>
                </tr>
              </tbody>
            </table>
            <p class="inline-note keyed-note">Read the <code>de://status</code> MCP resource at any time for registration links and active tool counts.</p>
          </div>

          <div class="snippet-block">
            <h3>Header configuration example</h3>
            <div class="code-dark">${keyedHeadersSnippet}</div>
          </div>
        </div>
      </div>
    </section>

    <section class="band band-mineral" aria-labelledby="sample-prompts">
      <div class="container prompts-layout">
        <div class="prompts-intro">
          <h2 class="section-title" id="sample-prompts">Sample prompts</h2>
          <p class="section-lead">Ask your connected assistant across live German civic, infrastructure, weather, and business data.</p>
        </div>

        <ul class="prompt-list">
          <li>
            <span class="prompt-quote">&ldquo;Check current weather, active NINA civil warnings, and air quality for Munich.&rdquo;</span>
            <span class="prompt-pack">weather</span>
          </li>
          <li>
            <span class="prompt-quote">&ldquo;Show live Autobahn A3 closures or roadworks and today&rsquo;s German renewable electricity share.&rdquo;</span>
            <span class="prompt-pack">mobility</span>
          </li>
          <li>
            <span class="prompt-quote">&ldquo;When is the next public holiday and next school holiday period in Bavaria (BY)?&rdquo;</span>
            <span class="prompt-pack">geo</span>
          </li>
          <li>
            <span class="prompt-quote">&ldquo;Convert 250 EUR to CHF using ECB rates and validate EU VAT ID DE123456789.&rdquo;</span>
            <span class="prompt-pack">business</span>
          </li>
          <li>
            <span class="prompt-quote">&ldquo;Summarize the latest Tagesschau headlines and recent Bundestag votes on energy policy.&rdquo;</span>
            <span class="prompt-pack">civic</span>
          </li>
        </ul>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-grid">
        <div class="footer-brand">
          <div class="footer-wordmark">
            ${BRAND_MARK_DARK_SVG}
            <span>${escapedName}</span>
          </div>
          <p class="footer-summary">Zero-install remote Streamable HTTP MCP server wrapping open German and EU public datasets.</p>
        </div>

        <div class="footer-col">
          <p class="footer-heading">Endpoints</p>
          <a href="/healthz">Health Check (/healthz)</a>
          <a href="/mcp">MCP Endpoint (/mcp)</a>
        </div>

        <div class="footer-col">
          <p class="footer-heading">Resources</p>
          <a href="${escapedDocsHref}" rel="noopener noreferrer">GitHub Documentation</a>
          <span class="footer-meta-text">Status resource:&nbsp;<code>de://status</code></span>
        </div>
      </div>

      <div class="footer-bottom">
        <span>${escapedName} v${escapedVersion}</span>
        <span>Stateless Cloudflare Workers runtime</span>
      </div>
    </div>
  </footer>
</body>
</html>`;
}
