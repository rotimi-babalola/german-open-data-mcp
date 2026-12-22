import { DEFAULT_VERSION, PROJECT_REPO_URL } from "./core/http.js";
import { SERVER_NAME } from "./server.js";
import {
  renderLandingPageHtml,
  resolveSafeHttpUrl,
  type LandingPageOptions,
} from "./worker-landing-page.js";

export { renderLandingPageHtml, type LandingPageOptions };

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
