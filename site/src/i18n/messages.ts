export type Locale = "en" | "de";

export const SITE_ORIGIN = "https://opende.dev";
export const MCP_ENDPOINT_URL = `${SITE_ORIGIN}/mcp`;
export const FILTERED_MCP_URL = `${MCP_ENDPOINT_URL}?packs=geo,weather`;
export const SERVER_NAME = "opende-mcp";
export const SERVER_VERSION = "0.1.0";
export const DEFAULT_TOOL_COUNT = 16;
export const PROJECT_REPO_URL = "https://github.com/rotimi-babalola/opende-mcp";
export const PACKS_HEADER = "X-Mcp-Packs";
export const KEY_HEADERS = {
  tankerkoenig: "X-Tankerkoenig-Api-Key",
  bundestagDip: "X-Bundestag-Dip-Api-Key",
  lobbyregister: "X-Lobbyregister-Api-Key",
} as const;

export const SUPPORTED_PACKS = [
  "geo",
  "weather",
  "mobility",
  "business",
  "civic",
  "keyed",
  "all",
] as const;

export interface PackSummary {
  name: string;
  description: string;
}

export interface KeyedToolRow {
  tool: string;
  header: string;
  source: string;
}

export interface SamplePrompt {
  quote: string;
  pack: string;
}

export interface LocaleContent {
  locale: Locale;
  htmlLang: string;
  ogLocale: string;
  ogLocaleAlternate: string;
  canonicalPath: string;
  alternatePath: string;
  alternateLocaleLabel: string;
  ogImagePath: string;
  ogImageAlt: string;
  seo: {
    title: string;
    description: string;
    keywords: string;
    schemaDescription: string;
    featureList: readonly string[];
  };
  a11y: {
    skipToContent: string;
    homeLabel: string;
    navSections: string;
    languageSwitcher: string;
    serverEndpoints: string;
    defaultToolPacks: string;
    supportedPackValues: string;
    copyEndpoint: string;
    copySnippet: string;
    copiedStatus: string;
  };
  nav: {
    clients: string;
    packs: string;
    keyed: string;
    prompts: string;
    health: string;
    github: string;
  };
  ui: {
    copy: string;
    copied: string;
  };
  hero: {
    title: string;
    lead: string;
    primaryCta: string;
    secondaryCta: string;
    panelMeta: string;
    endpointLabel: string;
    specToolsCaption: string;
    specPacksValue: string;
    specPacksCaption: string;
    specRuntimeValue: string;
    specRuntimeCaption: string;
    healthLink: string;
    mcpLink: string;
    directoryTitle: string;
    directoryTag: string;
    packs: readonly PackSummary[];
  };
  clients: {
    heading: string;
    lead: string;
    claudeConnectorPrefix: string;
    claudeConnectorSuffix: string;
    openCodeCliLabel: string;
    openCodeV1Prefix: string;
    openCodeV1Between: string;
    openCodeV1Suffix: string;
  };
  filtering: {
    heading: string;
    leadParts: {
      beforeQuery: string;
      betweenQueryAndHeader: string;
      betweenHeaderAndPrecedence: string;
      afterPrecedence: string;
    };
    viaQueryHeading: string;
    viaHeaderHeading: string;
  };
  keyed: {
    heading: string;
    lead: string;
    colTool: string;
    colHeader: string;
    colApi: string;
    rows: readonly KeyedToolRow[];
    statusNotePrefix: string;
    statusNoteSuffix: string;
    snippetHeading: string;
  };
  prompts: {
    heading: string;
    lead: string;
    items: readonly SamplePrompt[];
  };
  footer: {
    summary: string;
    endpointsHeading: string;
    resourcesHeading: string;
    healthLink: string;
    mcpLink: string;
    githubLink: string;
    statusResourceLabel: string;
    switchLocaleLink: string;
    runtimeLabel: string;
  };
}

export const MESSAGES: Record<Locale, LocaleContent> = {
  en: {
    locale: "en",
    htmlLang: "en",
    ogLocale: "en_US",
    ogLocaleAlternate: "de_DE",
    canonicalPath: "/",
    alternatePath: "/de/",
    alternateLocaleLabel: "Deutsch",
    ogImagePath: "/og-en.png",
    ogImageAlt:
      "opende-mcp — Open German & EU public data for MCP clients. 16 zero-key tools on Cloudflare Workers at https://opende.dev/mcp.",
    seo: {
      title: "opende-mcp | Open German & EU Data Remote MCP Server",
      description:
        "Zero-install remote Streamable HTTP MCP server wrapping 16 zero-key tools across 5 default German and EU public data packs on Cloudflare Workers.",
      keywords:
        "MCP server, Model Context Protocol, German open data, bund.dev, DWD weather, NINA warnings, Autobahn API, SMARD electricity, OpenPLZ, EU VIES VAT, Cloudflare Workers, opende-mcp",
      schemaDescription:
        "Zero-install stateless remote Streamable HTTP Model Context Protocol (MCP) server exposing 16 zero-key tools and 3 optional keyed tools for German and EU public datasets.",
      featureList: [
        "16 zero-key tools across 5 default packs (geo, weather, mobility, business, civic)",
        "3 opt-in keyed tools unlocked per request via caller headers (Tankerkönig, Bundestag DIP, Lobbyregister)",
        "Zero-install Streamable HTTP MCP endpoint on Cloudflare Workers at https://opende.dev/mcp",
        "Pack filtering via ?packs= query parameter or X-Mcp-Packs header",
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
      lead: `Zero-install remote Streamable HTTP MCP server wrapping ${DEFAULT_TOOL_COUNT} zero-key tools across 5 default German and EU public data packs.`,
      primaryCta: "Connect your client",
      secondaryCta: "GitHub documentation",
      panelMeta: "Streamable HTTP endpoint",
      endpointLabel: "MCP endpoint",
      specToolsCaption: "Zero-key tools",
      specPacksValue: "5",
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
      claudeConnectorPrefix: "Or add",
      claudeConnectorSuffix: "directly in Settings → Connectors if supported.",
      openCodeCliLabel: "Or add via OpenCode CLI:",
      openCodeV1Prefix: "OpenCode 1.x: place",
      openCodeV1Between: "directly under",
      openCodeV1Suffix: "without the servers wrapper.",
    },
    filtering: {
      heading: "Filter tool packs",
      leadParts: {
        beforeQuery: "Keep your LLM context lean by selecting only the packs you need via the",
        betweenQueryAndHeader: "query parameter or the",
        betweenHeaderAndPrecedence: "header (",
        afterPrecedence: "takes precedence).",
      },
      viaQueryHeading: "Via query parameter",
      viaHeaderHeading: "Via request header",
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
      statusNotePrefix: "Read the",
      statusNoteSuffix: "MCP resource at any time for registration links and active tool counts.",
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
          quote:
            "“When is the next public holiday and next school holiday period in Bavaria (BY)?”",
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
  },
  de: {
    locale: "de",
    htmlLang: "de",
    ogLocale: "de_DE",
    ogLocaleAlternate: "en_US",
    canonicalPath: "/de/",
    alternatePath: "/",
    alternateLocaleLabel: "English",
    ogImagePath: "/og-de.png",
    ogImageAlt:
      "opende-mcp — Offene deutsche & europäische Daten für MCP-Clients. 16 Tools ohne API-Key auf Cloudflare Workers unter https://opende.dev/mcp.",
    seo: {
      title: "opende-mcp | Remote-MCP-Server für offene Daten aus Deutschland & der EU",
      description:
        "Installationsfreier Remote-MCP-Server (Streamable HTTP) mit 16 schlüsselfreien Tools in 5 Standard-Paketen für deutsche und europäische offene Daten auf Cloudflare Workers.",
      keywords:
        "MCP-Server, Model Context Protocol, Open Data Deutschland, bund.dev, DWD Wetter, NINA Warnungen, Autobahn API, SMARD Stromnetz, OpenPLZ, EU VIES USt-IdNr, Cloudflare Workers, opende-mcp",
      schemaDescription:
        "Installationsfreier, zustandsloser Remote-MCP-Server (Streamable HTTP) mit 16 Tools ohne API-Schlüssel und 3 optionalen Keyed-Tools für offene deutsche und europäische Datensätze.",
      featureList: [
        "16 Tools ohne API-Schlüssel in 5 Standard-Paketen (geo, weather, mobility, business, civic)",
        "3 optionale Keyed-Tools pro Anfrage über eigene Header freischaltbar (Tankerkönig, Bundestag DIP, Lobbyregister)",
        "Installationsfreier Streamable-HTTP-MCP-Endpunkt auf Cloudflare Workers unter https://opende.dev/mcp",
        "Paketfilterung per Query-Parameter ?packs= oder Header X-Mcp-Packs",
        "Zweisprachige Dokumentation (Deutsch & Englisch) sowie Open-Source-TypeScript-CLI (npx opende-mcp)",
      ],
    },
    a11y: {
      skipToContent: "Zum Inhalt springen",
      homeLabel: `${SERVER_NAME} Startseite`,
      navSections: "Seitenabschnitte",
      languageSwitcher: "Sprachauswahl",
      serverEndpoints: "Server-Endpunkte",
      defaultToolPacks: "Standard-Datenpakete",
      supportedPackValues: "Unterstützte Paketnamen",
      copyEndpoint: "MCP-Endpunkt-URL kopieren",
      copySnippet: "JSON-Konfigurationssnippet kopieren",
      copiedStatus: "In die Zwischenablage kopiert",
    },
    nav: {
      clients: "Clients",
      packs: "Tool-Pakete",
      keyed: "Keyed-Tools",
      prompts: "Beispiel-Prompts",
      health: "Health",
      github: "GitHub",
    },
    ui: {
      copy: "Kopieren",
      copied: "Kopiert",
    },
    hero: {
      title: "Offene deutsche Daten für MCP-Clients.",
      lead: `Installationsfreier Remote-MCP-Server (Streamable HTTP) mit ${DEFAULT_TOOL_COUNT} Tools ohne API-Schlüssel in 5 Standard-Paketen für deutsche und europäische offene Daten.`,
      primaryCta: "Client verbinden",
      secondaryCta: "GitHub-Dokumentation",
      panelMeta: "Streamable-HTTP-Endpunkt",
      endpointLabel: "MCP-Endpunkt",
      specToolsCaption: "Tools ohne API-Key",
      specPacksValue: "5",
      specPacksCaption: "Standard-Pakete",
      specRuntimeValue: "Stateless",
      specRuntimeCaption: "Cloudflare Workers",
      healthLink: "Health-Check (/healthz)",
      mcpLink: "MCP-Endpunkt (/mcp)",
      directoryTitle: "Standard-Datenpakete",
      directoryTag: "Kein API-Key nötig",
      packs: [
        {
          name: "geo",
          description: "OpenPLZ-Postleitzahlen, Photon-Geocoding, Feiertage und Schulferien",
        },
        {
          name: "weather",
          description:
            "DWD-Wetter, NINA-Warnungen, Pegelstände, Luftqualität, Rückrufe, Reisehinweise",
        },
        {
          name: "mobility",
          description: "Autobahn-Verkehrsmeldungen und SMARD-Stromnetzdaten",
        },
        {
          name: "business",
          description: "EZB-Wechselkurse und EU-VIES-USt-IdNr.-Prüfung",
        },
        {
          name: "civic",
          description: "Tagesschau-Schlagzeilen und Abgeordnetenwatch-Abstimmungen",
        },
      ],
    },
    clients: {
      heading: "MCP-Client verbinden",
      lead: "Kopiere das passende Snippet, um dich direkt ohne Node.js-Installation mit diesem Deployment zu verbinden.",
      claudeConnectorPrefix: "Oder füge",
      claudeConnectorSuffix: "direkt unter Einstellungen → Connectors hinzu, sofern unterstützt.",
      openCodeCliLabel: "Oder direkt per OpenCode-CLI hinzufügen:",
      openCodeV1Prefix: "OpenCode 1.x: Platziere",
      openCodeV1Between: "direkt unter",
      openCodeV1Suffix: "ohne den servers-Wrapper.",
    },
    filtering: {
      heading: "Tool-Pakete filtern",
      leadParts: {
        beforeQuery:
          "Halte den LLM-Kontext schlank, indem du nur benötigte Pakete über den Query-Parameter",
        betweenQueryAndHeader: "oder den Header",
        betweenHeaderAndPrecedence: "auswählst (",
        afterPrecedence: "hat Vorrang).",
      },
      viaQueryHeading: "Über Query-Parameter",
      viaHeaderHeading: "Über Request-Header",
    },
    keyed: {
      heading: "Optionale Keyed-Tools",
      lead: "Dieser Worker speichert keinerlei Drittanbieter-API-Schlüssel. Alle 3 optionalen Keyed-Tools sind standardmäßig deaktiviert und werden streng pro Anfrage über deinen persönlichen Key-Header freigeschaltet.",
      colTool: "Tool",
      colHeader: "Request-Header",
      colApi: "Upstream-API",
      rows: [
        {
          tool: "de_fuel_prices",
          header: KEY_HEADERS.tankerkoenig,
          source: "Tankerkönig-Kraftstoffpreise",
        },
        {
          tool: "de_bundestag_bills",
          header: KEY_HEADERS.bundestagDip,
          source: "Bundestag-DIP-Gesetzgebung",
        },
        {
          tool: "de_lobbyregister",
          header: KEY_HEADERS.lobbyregister,
          source: "Bundestag-Lobbyregister",
        },
      ],
      statusNotePrefix: "Lies jederzeit die MCP-Ressource",
      statusNoteSuffix: "für Registrierungslinks und aktive Tool-Zahlen.",
      snippetHeading: "Beispiel für Header-Konfiguration",
    },
    prompts: {
      heading: "Beispiel-Prompts",
      lead: "Frage deinen verbundenen Assistenten nach aktuellen Daten aus Verwaltung, Infrastruktur, Wetter und Wirtschaft in Deutschland.",
      items: [
        {
          quote:
            "„Prüfe das aktuelle Wetter, aktive NINA-Warnungen und die Luftqualität für München.“",
          pack: "weather",
        },
        {
          quote:
            "„Zeige aktuelle Sperrungen oder Baustellen auf der A3 und den heutigen Anteil erneuerbarer Energien im deutschen Stromnetz.“",
          pack: "mobility",
        },
        {
          quote:
            "„Wann sind der nächste gesetzliche Feiertag und die nächsten Schulferien in Bayern (BY)?“",
          pack: "geo",
        },
        {
          quote: "„Rechne 250 EUR zu EZB-Kursen in CHF um und prüfe die EU-USt-IdNr. DE123456789.“",
          pack: "business",
        },
        {
          quote:
            "„Fasse die neuesten Tagesschau-Schlagzeilen und aktuelle Bundestagsabstimmungen zur Energiepolitik zusammen.“",
          pack: "civic",
        },
      ],
    },
    footer: {
      summary:
        "Installationsfreier Remote-MCP-Server (Streamable HTTP) für offene deutsche und europäische Datensätze.",
      endpointsHeading: "Endpunkte",
      resourcesHeading: "Ressourcen",
      healthLink: "Health-Check (/healthz)",
      mcpLink: "MCP-Endpunkt (/mcp)",
      githubLink: "GitHub-Dokumentation",
      statusResourceLabel: "Status-Ressource:",
      switchLocaleLink: "English version (/)",
      runtimeLabel: "Stateless Cloudflare Workers Runtime",
    },
  },
};

export const CLIENT_SNIPPETS = {
  antigravity: JSON.stringify({ mcpServers: { opende: { serverUrl: MCP_ENDPOINT_URL } } }, null, 2),
  claudeDesktop: JSON.stringify(
    { mcpServers: { opende: { command: "npx", args: ["-y", "mcp-remote", MCP_ENDPOINT_URL] } } },
    null,
    2,
  ),
  cursor: JSON.stringify({ mcpServers: { opende: { url: MCP_ENDPOINT_URL } } }, null, 2),
  vsCode: JSON.stringify({ servers: { opende: { type: "http", url: MCP_ENDPOINT_URL } } }, null, 2),
  openCode: JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      mcp: {
        servers: {
          opende: {
            type: "remote",
            url: MCP_ENDPOINT_URL,
          },
        },
      },
    },
    null,
    2,
  ),
  openCodeCli: `opencode mcp add opende --url ${MCP_ENDPOINT_URL}`,
  packsUrl: JSON.stringify({ mcpServers: { opende: { url: FILTERED_MCP_URL } } }, null, 2),
  packsHeader: JSON.stringify(
    {
      mcpServers: {
        opende: { url: MCP_ENDPOINT_URL, headers: { [PACKS_HEADER]: "geo,weather,mobility" } },
      },
    },
    null,
    2,
  ),
  keyedHeaders: JSON.stringify(
    {
      mcpServers: {
        opende: {
          url: MCP_ENDPOINT_URL,
          headers: {
            [KEY_HEADERS.tankerkoenig]: "your-tankerkoenig-key",
            [KEY_HEADERS.bundestagDip]: "your-bundestag-dip-key",
            [KEY_HEADERS.lobbyregister]: "your-lobbyregister-key",
          },
        },
      },
    },
    null,
    2,
  ),
} as const;
