import { KEY_HEADERS, PACKS_HEADER } from "./core/config.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "./core/http.js";
import { SERVER_NAME } from "./server.js";

export interface DiscoveryDocument {
  name: string;
  version: string;
  mcpEndpoint: string;
  healthEndpoint: string;
  docsUrl: string;
}

export interface DiscoveryDocumentOptions {
  version?: string;
  docsUrl?: string;
}

export interface LandingPageOptions {
  origin: string;
  version?: string;
  docsUrl?: string;
  defaultTools?: number;
}

// RFC 9110 Section 12.4.2: qvalue = ( "0" [ "." 0*3DIGIT ] ) / ( "1" [ "." 0*3("0") ] )
const Q_VALUE_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

function resolveSafeHttpUrl(rawUrl: string | undefined, fallback: string): string {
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

function parseMediaRangeQuality(rawEntry: string): { mediaType: string; q: number } | null {
  const parts = rawEntry.split(";");
  const mediaType = parts[0]?.trim().toLowerCase() ?? "";
  if (mediaType.length === 0) {
    return null;
  }

  let q = 1;
  for (let i = 1; i < parts.length; i += 1) {
    const param = parts[i]?.trim();
    if (!param) {
      continue;
    }
    const eqIndex = param.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    if (param.slice(0, eqIndex).trim().toLowerCase() !== "q") {
      continue;
    }
    const rawValue = param.slice(eqIndex + 1).trim();
    if (!Q_VALUE_PATTERN.test(rawValue)) {
      return null;
    }
    q = Number(rawValue);
    break;
  }

  return { mediaType, q };
}

function updateMaxQuality(current: number | undefined, next: number): number {
  return current === undefined ? next : Math.max(current, next);
}

export function shouldServeHtml(acceptHeader: string | null): boolean {
  if (acceptHeader === null || acceptHeader.trim().length === 0) {
    return false;
  }

  let htmlQuality: number | undefined;
  let explicitJsonQuality: number | undefined;
  let applicationWildcardQuality: number | undefined;
  let anyWildcardQuality: number | undefined;

  for (const rawEntry of acceptHeader.split(",")) {
    const parsed = parseMediaRangeQuality(rawEntry);
    if (parsed === null) {
      continue;
    }
    if (parsed.mediaType === "text/html") {
      htmlQuality = updateMaxQuality(htmlQuality, parsed.q);
    } else if (parsed.mediaType === "application/json") {
      explicitJsonQuality = updateMaxQuality(explicitJsonQuality, parsed.q);
    } else if (parsed.mediaType === "application/*") {
      applicationWildcardQuality = updateMaxQuality(applicationWildcardQuality, parsed.q);
    } else if (parsed.mediaType === "*/*") {
      anyWildcardQuality = updateMaxQuality(anyWildcardQuality, parsed.q);
    }
  }

  if (htmlQuality === undefined || htmlQuality <= 0) {
    return false;
  }

  const effectiveJsonQuality =
    explicitJsonQuality ?? applicationWildcardQuality ?? anyWildcardQuality ?? 0;

  return htmlQuality >= effectiveJsonQuality;
}

export function buildDiscoveryDocument(options: DiscoveryDocumentOptions = {}): DiscoveryDocument {
  return {
    name: SERVER_NAME,
    version: options.version ?? DEFAULT_VERSION,
    mcpEndpoint: "/mcp",
    healthEndpoint: "/healthz",
    docsUrl: resolveSafeHttpUrl(options.docsUrl, PROJECT_REPO_URL),
  };
}

function formatJsonCodeBlock(payload: unknown): string {
  return `<pre><code>${escapeHtml(JSON.stringify(payload, null, 2))}</code></pre>`;
}

const LANDING_PAGE_CSS = [
  ":root{color-scheme:light dark;--bg:#f7f8fa;--surface:#fff;--code:#f0f2f6;--border:#d8dee9;--text:#18202c;--muted:#4b5563;--accent:#0f52ba;--badge-bg:#e7f0ff;--badge-text:#0b3d91}",
  "@media(prefers-color-scheme:dark){:root{--bg:#0f141c;--surface:#171e29;--code:#11161f;--border:#2a3444;--text:#e8edf5;--muted:#9aa7b8;--accent:#6ea8fe;--badge-bg:#1b2c47;--badge-text:#9ec5fe}}",
  "*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.55;background:var(--bg);color:var(--text)}",
  "main{max-width:960px;margin:0 auto;padding:2rem 1.25rem 3rem}header{margin-bottom:2rem;border-bottom:1px solid var(--border);padding-bottom:1.25rem}",
  ".title-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:.75rem}h1{margin:0;font-size:1.9rem;letter-spacing:-.02em}h2{margin:2rem 0 .75rem;font-size:1.25rem}h3{margin:0 0 .5rem;font-size:1rem}",
  "p{margin:.5rem 0 .9rem;color:var(--muted)}.badge{display:inline-block;padding:.15rem .6rem;border-radius:999px;font-size:.8rem;font-weight:600;background:var(--badge-bg);color:var(--badge-text)}",
  ".endpoint-bar{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;margin-top:1rem;padding:.85rem 1rem;background:var(--surface);border:1px solid var(--border);border-radius:10px}",
  ".nav-links{display:flex;flex-wrap:wrap;gap:1rem;margin-top:.85rem;font-size:.92rem}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}",
  ".grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:1rem}.card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:1rem 1.1rem}",
  "code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:.88em}pre{margin:.5rem 0 0;padding:.85rem;overflow-x:auto;background:var(--code);border:1px solid var(--border);border-radius:8px;line-height:1.45}",
  "pre code{font-size:.82rem}ul{margin:.5rem 0 0;padding-left:1.25rem;color:var(--muted)}li{margin:.35rem 0}.note{font-size:.88rem;margin-top:.65rem}",
].join("");

export function renderLandingPageHtml(options: LandingPageOptions): string {
  const version = options.version ?? DEFAULT_VERSION;
  const defaultTools = options.defaultTools ?? 16;
  const safeDocsHref = resolveSafeHttpUrl(options.docsUrl, PROJECT_REPO_URL);
  const normalizedOrigin = options.origin.replace(/\/+$/, "");
  const mcpUrl = `${normalizedOrigin}/mcp`;
  const filteredMcpUrl = `${mcpUrl}?packs=geo,weather`;

  const antigravitySnippet = formatJsonCodeBlock({
    mcpServers: { "german-open-data": { serverUrl: mcpUrl } },
  });
  const claudeDesktopSnippet = formatJsonCodeBlock({
    mcpServers: { "german-open-data": { command: "npx", args: ["-y", "mcp-remote", mcpUrl] } },
  });
  const cursorSnippet = formatJsonCodeBlock({
    mcpServers: { "german-open-data": { url: mcpUrl } },
  });
  const vsCodeSnippet = formatJsonCodeBlock({
    servers: { "german-open-data": { type: "http", url: mcpUrl } },
  });
  const packsUrlSnippet = formatJsonCodeBlock({
    mcpServers: { "german-open-data": { url: filteredMcpUrl } },
  });
  const packsHeaderSnippet = formatJsonCodeBlock({
    mcpServers: {
      "german-open-data": { url: mcpUrl, headers: { [PACKS_HEADER]: "geo,weather,mobility" } },
    },
  });
  const keyedHeadersSnippet = formatJsonCodeBlock({
    mcpServers: {
      "german-open-data": {
        url: mcpUrl,
        headers: {
          [KEY_HEADERS.tankerkoenig]: "your-tankerkoenig-key",
          [KEY_HEADERS.bundestagDip]: "your-bundestag-dip-key",
          [KEY_HEADERS.lobbyregister]: "your-lobbyregister-key",
        },
      },
    },
  });

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(SERVER_NAME)} — Remote MCP Server</title>
  <style>${LANDING_PAGE_CSS}</style>
</head>
<body>
  <main>
    <header>
      <div class="title-row">
        <h1>${escapeHtml(SERVER_NAME)}</h1>
        <span class="badge">v${escapeHtml(version)}</span>
        <span class="badge">${escapeHtml(String(defaultTools))} zero-key tools</span>
      </div>
      <p>Zero-install remote Streamable HTTP MCP server wrapping open German &amp; EU government and public datasets across 5 default packs (<code>geo</code>, <code>weather</code>, <code>mobility</code>, <code>business</code>, <code>civic</code>).</p>
      <div class="endpoint-bar">
        <strong>MCP Endpoint:</strong>
        <code>${escapeHtml(mcpUrl)}</code>
      </div>
      <nav class="nav-links" aria-label="Server links">
        <a href="/healthz">Health Check (/healthz)</a>
        <a href="/mcp">MCP Endpoint (/mcp)</a>
        <a href="${escapeHtml(safeDocsHref)}" rel="noopener noreferrer">GitHub Documentation</a>
      </nav>
    </header>

    <section aria-labelledby="client-setup">
      <h2 id="client-setup">Connect Your MCP Client</h2>
      <p>Copy a snippet below to connect directly to this deployment without installing Node.js.</p>
      <div class="grid">
        <article class="card">
          <h3>Antigravity (<code>mcp_config.json</code>)</h3>
          ${antigravitySnippet}
        </article>
        <article class="card">
          <h3>Claude Desktop (<code>claude_desktop_config.json</code>)</h3>
          ${claudeDesktopSnippet}
          <p class="note">Or add <code>${escapeHtml(mcpUrl)}</code> directly in Settings &rarr; Connectors if supported.</p>
        </article>
        <article class="card">
          <h3>Cursor (<code>.cursor/mcp.json</code>)</h3>
          ${cursorSnippet}
        </article>
        <article class="card">
          <h3>VS Code (<code>.vscode/mcp.json</code>)</h3>
          ${vsCodeSnippet}
        </article>
      </div>
    </section>

    <section aria-labelledby="pack-filtering">
      <h2 id="pack-filtering">Filter Tool Packs</h2>
      <p>Keep your LLM context lean by selecting only the packs you need (<code>geo</code>, <code>weather</code>, <code>mobility</code>, <code>business</code>, <code>civic</code>, <code>keyed</code>, or <code>all</code>) via the <code>?packs=</code> query parameter or the <code>${escapeHtml(PACKS_HEADER)}</code> header (<code>?packs=</code> takes precedence).</p>
      <div class="grid">
        <article class="card">
          <h3>Via Query Parameter (<code>?packs=</code>)</h3>
          ${packsUrlSnippet}
        </article>
        <article class="card">
          <h3>Via Request Header (<code>${escapeHtml(PACKS_HEADER)}</code>)</h3>
          ${packsHeaderSnippet}
        </article>
      </div>
    </section>

    <section aria-labelledby="keyed-tools">
      <h2 id="keyed-tools">Optional Keyed Tools (Off by Default)</h2>
      <p>This Worker stores zero third-party API keys. All 3 optional keyed tools are <strong>off by default</strong> and are unlocked strictly per request when you supply your own personal key header:</p>
      <ul>
        <li><code>${escapeHtml(KEY_HEADERS.tankerkoenig)}</code> &rarr; <code>de_fuel_prices</code> (Tankerk&ouml;nig fuel prices)</li>
        <li><code>${escapeHtml(KEY_HEADERS.bundestagDip)}</code> &rarr; <code>de_bundestag_bills</code> (Bundestag DIP legislation)</li>
        <li><code>${escapeHtml(KEY_HEADERS.lobbyregister)}</code> &rarr; <code>de_lobbyregister</code> (Bundestag Lobbyregister)</li>
      </ul>
      <div class="card" style="margin-top: 0.75rem;">
        <h3>Header Configuration Example</h3>
        ${keyedHeadersSnippet}
        <p class="note">Read the <code>de://status</code> MCP resource at any time for registration links and active tool counts.</p>
      </div>
    </section>

    <section aria-labelledby="sample-prompts">
      <h2 id="sample-prompts">Sample Prompts</h2>
      <div class="card">
        <ul>
          <li>&ldquo;Check current weather, active NINA civil warnings, and air quality for Munich.&rdquo;</li>
          <li>&ldquo;Show live Autobahn A3 closures or roadworks and today&rsquo;s German renewable electricity share.&rdquo;</li>
          <li>&ldquo;When is the next public holiday and next school holiday period in Bavaria (BY)?&rdquo;</li>
          <li>&ldquo;Convert 250 EUR to CHF using ECB rates and validate EU VAT ID DE123456789.&rdquo;</li>
          <li>&ldquo;Summarize the latest Tagesschau headlines and recent Bundestag votes on energy policy.&rdquo;</li>
        </ul>
      </div>
    </section>
  </main>
</body>
</html>`;
}
