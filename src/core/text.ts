export interface StripHtmlOptions {
  singleLine?: boolean;
}

export interface TruncateTextResult {
  text: string;
  truncated: boolean;
}

const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map<string, string>([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ndash", "–"],
  ["mdash", "—"],
  ["euro", "€"],
  ["sect", "§"],
  ["bull", "•"],
  ["hellip", "…"],
  ["bdquo", "„"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["sbquo", "‚"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
  ["deg", "°"],
  ["plusmn", "±"],
  ["micro", "µ"],
  ["auml", "ä"],
  ["ouml", "ö"],
  ["uuml", "ü"],
  ["Auml", "Ä"],
  ["Ouml", "Ö"],
  ["Uuml", "Ü"],
  ["szlig", "ß"],
  ["eacute", "é"],
  ["egrave", "è"],
  ["aacute", "á"],
  ["agrave", "à"],
  ["shy", ""],
]);

const HTML_ENTITY_REGEX = /&(#(?:[xX][0-9a-fA-F]+|[0-9]+)|[a-zA-Z][a-zA-Z0-9]+);/g;

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizeText(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : undefined;
}

export function normalizeHttpUrl(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export function latestIsoTimestamp(...timestamps: Array<string | undefined>): string {
  let latest = "";
  for (const ts of timestamps) {
    if (ts !== undefined && ts > latest) {
      latest = ts;
    }
  }
  return latest;
}

function decodeNumericEntity(digits: string, radix: 10 | 16, fallback: string): string {
  const codePoint = Number.parseInt(digits, radix);
  if (
    !Number.isInteger(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return fallback;
  }
  return String.fromCodePoint(codePoint);
}

function decodeHtmlEntity(match: string, token: string): string {
  if (token.startsWith("#x") || token.startsWith("#X")) {
    return decodeNumericEntity(token.slice(2), 16, match);
  }
  if (token.startsWith("#")) {
    return decodeNumericEntity(token.slice(1), 10, match);
  }
  return NAMED_HTML_ENTITIES.get(token) ?? match;
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(HTML_ENTITY_REGEX, decodeHtmlEntity);
}

export function stripNonVisibleHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
}

export function stripSanitizedHtmlToText(
  sanitizedHtml: string,
  options: StripHtmlOptions = {},
): string | undefined {
  let text = sanitizedHtml;

  // Convert structural boundaries to newlines / list prefixes so adjacent text never collides
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n\n");
  text = text.replace(/<li\b[^>]*>/gi, "\n- ");
  text = text.replace(/<\/li\s*>/gi, "");
  text = text.replace(
    /<\/?(?:p|div|h[1-6]|ul|ol|tr|section|article|blockquote|header|footer|aside|table|thead|tbody|dl|dt|dd)\b[^>]*>/gi,
    "\n\n",
  );
  text = text.replace(/<\/?(?:td|th)\b[^>]*>/gi, " ");

  // Strip remaining HTML tags/declarations without deleting plain-text comparisons like "< 4 °C ... > 0 °C"
  text = text.replace(/<\/?[a-zA-Z!?][^>]*>/g, "");

  // Decode named and numeric entities in a single pass (prevents double-unescaping)
  text = decodeHtmlEntities(text);

  // Normalize non-breaking spaces and line endings
  text = text.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n");

  if (options.singleLine) {
    const collapsed = text.replace(/\s+/g, " ").trim();
    return collapsed.length > 0 ? collapsed : undefined;
  }

  const normalized = text
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return normalized.length > 0 ? normalized : undefined;
}

export function stripHtmlToText(
  html: string | null | undefined,
  options: StripHtmlOptions = {},
): string | undefined {
  if (html === null || html === undefined || html.trim().length === 0) {
    return undefined;
  }
  return stripSanitizedHtmlToText(stripNonVisibleHtml(html), options);
}

function safeSliceCodeUnits(text: string, maxLength: number): string {
  if (maxLength <= 0) {
    return "";
  }
  if (text.length <= maxLength) {
    return text;
  }
  let end = maxLength;
  const lastCodeUnit = text.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

export function truncatePlainText(text: string, maxChars: number): TruncateTextResult {
  const normalized = text.trim();
  if (normalized.length <= maxChars) {
    return { text: normalized, truncated: false };
  }
  if (maxChars <= 1) {
    return { text: "…".slice(0, Math.max(0, maxChars)), truncated: true };
  }

  const budget = maxChars - 1;
  const rawSlice = safeSliceCodeUnits(normalized, budget);

  const minSentencePos = Math.floor(budget * 0.6);
  const sentenceMatches = [...rawSlice.matchAll(/[.!?](?:\s|$)/g)];
  const lastSentence = sentenceMatches[sentenceMatches.length - 1];
  if (lastSentence?.index !== undefined && lastSentence.index >= minSentencePos) {
    return { text: `${rawSlice.slice(0, lastSentence.index + 1).trimEnd()}…`, truncated: true };
  }

  const lastSpace = rawSlice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(budget * 0.5) ? rawSlice.slice(0, lastSpace) : rawSlice;
  return { text: `${cut.trimEnd()}…`, truncated: true };
}
