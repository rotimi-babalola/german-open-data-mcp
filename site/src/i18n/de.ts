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

export const DE_CONTENT: LocaleContent = {
  locale: "de",
  htmlLang: "de",
  ogLocale: "de_DE",
  ogLocaleAlternate: "en_US",
  canonicalPath: "/de/",
  alternatePath: "/",
  ogImagePath: "/og-de.png",
  ogImageAlt: `${SERVER_NAME} — Offene deutsche & europäische Daten für MCP-Clients. ${DEFAULT_TOOL_COUNT} Tools ohne API-Key auf Cloudflare Workers unter ${MCP_ENDPOINT_URL}.`,
  seo: {
    title: `${SERVER_NAME} | Remote-MCP-Server für offene Daten aus Deutschland & der EU`,
    description: `Installationsfreier Remote-MCP-Server (Streamable HTTP) mit ${DEFAULT_TOOL_COUNT} schlüsselfreien Tools in ${DEFAULT_PACK_COUNT} Standard-Paketen für deutsche und europäische offene Daten auf Cloudflare Workers.`,
    keywords:
      "MCP-Server, Model Context Protocol, Open Data Deutschland, bund.dev, DWD Wetter, NINA Warnungen, Autobahn API, SMARD Stromnetz, OpenPLZ, EU VIES USt-IdNr, Cloudflare Workers, opende-mcp",
    schemaDescription: `Installationsfreier, zustandsloser Remote-MCP-Server (Streamable HTTP) mit ${DEFAULT_TOOL_COUNT} Tools ohne API-Schlüssel und 3 optionalen Keyed-Tools für offene deutsche und europäische Datensätze.`,
    featureList: [
      `${DEFAULT_TOOL_COUNT} Tools ohne API-Schlüssel in ${DEFAULT_PACK_COUNT} Standard-Paketen (geo, weather, mobility, business, civic)`,
      "3 optionale Keyed-Tools pro Anfrage über eigene Header freischaltbar (Tankerkönig, Bundestag DIP, Lobbyregister)",
      `Installationsfreier Streamable-HTTP-MCP-Endpunkt auf Cloudflare Workers unter ${MCP_ENDPOINT_URL}`,
      `Paketfilterung per Query-Parameter ?packs= oder Header ${PACKS_HEADER}`,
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
    copyCommand: "CLI-Befehl kopieren",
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
    lead: `Installationsfreier Remote-MCP-Server (Streamable HTTP) mit ${DEFAULT_TOOL_COUNT} Tools ohne API-Schlüssel in ${DEFAULT_PACK_COUNT} Standard-Paketen für deutsche und europäische offene Daten.`,
    primaryCta: "Client verbinden",
    secondaryCta: "GitHub-Dokumentation",
    panelMeta: "Streamable-HTTP-Endpunkt",
    endpointLabel: "MCP-Endpunkt",
    specToolsCaption: "Tools ohne API-Key",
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
    claudeConnectorNote: `Oder füge \`${MCP_ENDPOINT_URL}\` direkt unter Einstellungen → Connectors hinzu, sofern unterstützt.`,
    openCodeCliLabel: "Oder direkt per OpenCode-CLI hinzufügen:",
    openCodeV1Note:
      'OpenCode 1.x: Platziere `"opende"` direkt unter `"mcp"` ohne den servers-Wrapper.',
  },
  filtering: {
    heading: "Tool-Pakete filtern",
    lead: `Halte den LLM-Kontext schlank, indem du nur benötigte Pakete über den Query-Parameter \`?packs=\` oder den Header \`${PACKS_HEADER}\` auswählst (\`?packs=\` hat Vorrang).`,
    viaQueryHeading: "Über Query-Parameter (`?packs=`)",
    viaHeaderHeading: `Über Request-Header (\`${PACKS_HEADER}\`)`,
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
    statusNote: `Lies jederzeit die MCP-Ressource \`${STATUS_RESOURCE_URI}\` für Registrierungslinks und aktive Tool-Zahlen.`,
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
};
