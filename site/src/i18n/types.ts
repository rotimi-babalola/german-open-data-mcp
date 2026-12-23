export type Locale = "en" | "de";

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
    copyCommand: string;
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
    claudeConnectorNote: string;
    openCodeCliLabel: string;
    openCodeV1Note: string;
  };
  filtering: {
    heading: string;
    lead: string;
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
    statusNote: string;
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
