import {
  DEFAULT_PACK_COUNT,
  DEFAULT_TOOL_COUNT,
  KEY_HEADERS,
  MCP_ENDPOINT_URL,
  PACKS_HEADER,
  SERVER_NAME,
  STATUS_RESOURCE_URI,
} from "../data/site-meta";
import type { LocaleContent } from "./types";

export const EN_CONTENT: LocaleContent = {
  locale: "en",
  htmlLang: "en",
  ogLocale: "en_US",
  ogLocaleAlternate: "de_DE",
  canonicalPath: "/",
  alternatePath: "/de/",
  ogImagePath: "/og-en.png",
  ogImageAlt: `${SERVER_NAME} — Open German & EU public data for MCP clients. ${DEFAULT_TOOL_COUNT} zero-key tools on Cloudflare Workers at ${MCP_ENDPOINT_URL}.`,
  seo: {
    title: `${SERVER_NAME} | Open German & EU Data Remote MCP Server`,
    description: `Zero-install remote Streamable HTTP MCP server wrapping ${DEFAULT_TOOL_COUNT} zero-key tools across ${DEFAULT_PACK_COUNT} default German and EU public data packs on Cloudflare Workers.`,
    keywords:
      "MCP server, Model Context Protocol, German open data, bund.dev, DWD weather, NINA warnings, Autobahn API, SMARD electricity, OpenPLZ, EU VIES VAT, Cloudflare Workers, opende-mcp",
    schemaDescription: `Zero-install stateless remote Streamable HTTP Model Context Protocol (MCP) server exposing ${DEFAULT_TOOL_COUNT} zero-key tools and 3 optional keyed tools for German and EU public datasets.`,
    featureList: [
      `${DEFAULT_TOOL_COUNT} zero-key tools across ${DEFAULT_PACK_COUNT} default packs (geo, weather, mobility, business, civic)`,
      "3 opt-in keyed tools unlocked per request via caller headers (Tankerkönig, Bundestag DIP, Lobbyregister)",
      `Zero-install Streamable HTTP MCP endpoint on Cloudflare Workers at ${MCP_ENDPOINT_URL}`,
      `Pack filtering via ?packs= query parameter or ${PACKS_HEADER} header`,
      "Bilingual English and German documentation and open-source TypeScript CLI (npx opende-mcp)",
    ],
  },
  a11y: {
    skipToContent: "Skip to content",
    homeLabel: `${SERVER_NAME} home`,
    navSections: "Page sections",
    languageSwitcher: "Language selection",
    serverEndpoints: "Server endpoints",
    defaultToolPacks: "Default tool packs",
    supportedPackValues: "Supported pack values",
    copyEndpoint: "Copy MCP endpoint URL",
    copySnippet: "Copy JSON configuration snippet",
    copyCommand: "Copy CLI command",
    copiedStatus: "Copied to clipboard",
  },
  nav: {
    clients: "Clients",
    packs: "Tool packs",
    keyed: "Keyed tools",
    prompts: "Sample prompts",
    health: "Health",
    github: "GitHub",
  },
  ui: {
    copy: "Copy",
    copied: "Copied",
  },
  hero: {
    title: "Open German data for MCP clients.",
    lead: `Zero-install remote Streamable HTTP MCP server wrapping ${DEFAULT_TOOL_COUNT} zero-key tools across ${DEFAULT_PACK_COUNT} default German and EU public data packs.`,
    primaryCta: "Connect your client",
    secondaryCta: "GitHub documentation",
    panelMeta: "Streamable HTTP endpoint",
    endpointLabel: "MCP endpoint",
    specToolsCaption: "Zero-key tools",
    specPacksCaption: "Default packs",
    specRuntimeValue: "Stateless",
    specRuntimeCaption: "Cloudflare Workers",
    healthLink: "Health Check (/healthz)",
    mcpLink: "MCP Endpoint (/mcp)",
    directoryTitle: "Default open-data packs",
    directoryTag: "No API key required",
    packs: [
      {
        name: "geo",
        description: "OpenPLZ postcodes, Photon geocoding, public and school holidays",
      },
      {
        name: "weather",
        description: "DWD weather, NINA warnings, river levels, air quality, recalls, travel",
      },
      {
        name: "mobility",
        description: "Autobahn traffic alerts and SMARD electricity grid data",
      },
      {
        name: "business",
        description: "ECB exchange rates and EU VIES VAT validation",
      },
      {
        name: "civic",
        description: "Tagesschau headlines and Abgeordnetenwatch parliamentary votes",
      },
    ],
  },
  clients: {
    heading: "Connect your MCP client",
    lead: "Copy a snippet below to connect directly to this deployment without installing Node.js.",
    claudeConnectorNote: `Or add \`${MCP_ENDPOINT_URL}\` directly in Settings → Connectors if supported.`,
    openCodeCliLabel: "Or add via OpenCode CLI:",
    openCodeV1Note:
      'OpenCode 1.x: place `"opende"` directly under `"mcp"` without the servers wrapper.',
  },
  filtering: {
    heading: "Filter tool packs",
    lead: `Keep your LLM context lean by selecting only the packs you need via the \`?packs=\` query parameter or the \`${PACKS_HEADER}\` header (\`?packs=\` takes precedence).`,
    viaQueryHeading: "Via query parameter (`?packs=`)",
    viaHeaderHeading: `Via request header (\`${PACKS_HEADER}\`)`,
  },
  keyed: {
    heading: "Optional keyed tools",
    lead: "This Worker stores zero third-party API keys. All 3 optional keyed tools are off by default and unlock strictly per request when you supply your own personal key header.",
    colTool: "Tool",
    colHeader: "Request header",
    colApi: "Upstream API",
    rows: [
      {
        tool: "de_fuel_prices",
        header: KEY_HEADERS.tankerkoenig,
        source: "Tankerkönig fuel prices",
      },
      {
        tool: "de_bundestag_bills",
        header: KEY_HEADERS.bundestagDip,
        source: "Bundestag DIP legislation",
      },
      {
        tool: "de_lobbyregister",
        header: KEY_HEADERS.lobbyregister,
        source: "Bundestag Lobbyregister",
      },
    ],
    statusNote: `Read the \`${STATUS_RESOURCE_URI}\` MCP resource at any time for registration links and active tool counts.`,
    snippetHeading: "Header configuration example",
  },
  prompts: {
    heading: "Sample prompts",
    lead: "Ask your connected assistant across live German civic, infrastructure, weather, and business data.",
    items: [
      {
        quote: "“Check current weather, active NINA civil warnings, and air quality for Munich.”",
        pack: "weather",
      },
      {
        quote:
          "“Show live Autobahn A3 closures or roadworks and today’s German renewable electricity share.”",
        pack: "mobility",
      },
      {
        quote: "“When is the next public holiday and next school holiday period in Bavaria (BY)?”",
        pack: "geo",
      },
      {
        quote: "“Convert 250 EUR to CHF using ECB rates and validate EU VAT ID DE123456789.”",
        pack: "business",
      },
      {
        quote:
          "“Summarize the latest Tagesschau headlines and recent Bundestag votes on energy policy.”",
        pack: "civic",
      },
    ],
  },
  footer: {
    summary:
      "Zero-install remote Streamable HTTP MCP server wrapping open German and EU public datasets.",
    endpointsHeading: "Endpoints",
    resourcesHeading: "Resources",
    healthLink: "Health Check (/healthz)",
    mcpLink: "MCP Endpoint (/mcp)",
    githubLink: "GitHub Documentation",
    statusResourceLabel: "Status resource:",
    switchLocaleLink: "Deutsche Version (/de/)",
    runtimeLabel: "Stateless Cloudflare Workers runtime",
  },
};
