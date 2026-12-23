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

// RFC 9110 Section 12.4.2: qvalue = ( "0" [ "." 0*3DIGIT ] ) / ( "1" [ "." 0*3("0") ] )
const Q_VALUE_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

// Link unfurlers and search crawlers that often send Accept: */* or omit Accept.
const LINK_PREVIEW_OR_CRAWLER_UA_PATTERN =
  /\b(?:Twitterbot|Slackbot|Discordbot|LinkedInBot|WhatsApp|facebookexternalhit|Facebot|TelegramBot|Applebot|Googlebot|bingbot|DuckDuckBot|Bluesky|Mastodon|SkypeUriPreview|Embedly|Iframely|Pinterest|vkShare|ChatGPT-User|OAI-SearchBot|ClaudeBot|PerplexityBot|Serverdex(?:Bot)?)\b/i;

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

export function isLinkPreviewOrCrawlerUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) {
    return false;
  }
  return LINK_PREVIEW_OR_CRAWLER_UA_PATTERN.test(userAgent);
}

export function shouldServeHtml(acceptHeader: string | null, userAgent?: string | null): boolean {
  if (acceptHeader === null || acceptHeader.trim().length === 0) {
    return isLinkPreviewOrCrawlerUserAgent(userAgent);
  }

  let htmlQuality: number | undefined;
  let textWildcardQuality: number | undefined;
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
    } else if (parsed.mediaType === "text/*") {
      textWildcardQuality = updateMaxQuality(textWildcardQuality, parsed.q);
    } else if (parsed.mediaType === "application/json") {
      explicitJsonQuality = updateMaxQuality(explicitJsonQuality, parsed.q);
    } else if (parsed.mediaType === "application/*") {
      applicationWildcardQuality = updateMaxQuality(applicationWildcardQuality, parsed.q);
    } else if (parsed.mediaType === "*/*") {
      anyWildcardQuality = updateMaxQuality(anyWildcardQuality, parsed.q);
    }
  }

  if (htmlQuality !== undefined) {
    if (htmlQuality <= 0) {
      return false;
    }
    const effectiveJsonQuality =
      explicitJsonQuality ?? applicationWildcardQuality ?? anyWildcardQuality ?? 0;
    return htmlQuality >= effectiveJsonQuality;
  }

  if (
    (explicitJsonQuality !== undefined && explicitJsonQuality > 0) ||
    (applicationWildcardQuality !== undefined && applicationWildcardQuality > 0)
  ) {
    return false;
  }

  const acceptsHtmlWildcard =
    (textWildcardQuality !== undefined && textWildcardQuality > 0) ||
    (anyWildcardQuality !== undefined && anyWildcardQuality > 0);

  return acceptsHtmlWildcard && isLinkPreviewOrCrawlerUserAgent(userAgent);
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
