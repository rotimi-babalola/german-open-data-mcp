export interface StripHtmlOptions {
  singleLine?: boolean;
}

export interface TruncateTextResult {
  text: string;
  truncated: boolean;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  euro: "€",
  sect: "§",
  bull: "•",
  hellip: "…",
  bdquo: "„",
  ldquo: "“",
  rdquo: "”",
  sbquo: "‚",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  plusmn: "±",
  micro: "µ",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  eacute: "é",
  egrave: "è",
  aacute: "á",
  agrave: "à",
  shy: "",
});

const HTML_ENTITY_REGEX = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g;

function decodeHtmlEntity(match: string, token: string): string {
  if (token.startsWith("#x") || token.startsWith("#X")) {
    const codePoint = Number.parseInt(token.slice(2), 16);
    if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        return match;
      }
      return String.fromCodePoint(codePoint);
    }
    return match;
  }

  if (token.startsWith("#")) {
    const codePoint = Number.parseInt(token.slice(1), 10);
    if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        return match;
      }
      return String.fromCodePoint(codePoint);
    }
    return match;
  }

  return NAMED_HTML_ENTITIES[token] ?? match;
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(HTML_ENTITY_REGEX, decodeHtmlEntity);
}

export function stripHtmlToText(
  html: string | null | undefined,
  options: StripHtmlOptions = {},
): string | undefined {
  if (html === null || html === undefined || html.trim().length === 0) {
    return undefined;
  }

  let text = html;

  // Remove non-visible embedded blocks and HTML comments before tag stripping
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  text = text.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");

  // Convert structural boundaries to newlines / list prefixes so adjacent text never collides
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n\n");
  text = text.replace(/<li\b[^>]*>/gi, "\n- ");
  text = text.replace(/<\/li\s*>/gi, "\n");
  text = text.replace(
    /<\/?(?:p|div|h[1-6]|ul|ol|tr|section|article|blockquote|header|footer|aside|table|thead|tbody|dl|dt|dd)\b[^>]*>/gi,
    "\n\n",
  );
  text = text.replace(/<\/?(?:td|th)\b[^>]*>/gi, " ");

  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, "");

  // Decode named and numeric entities in a single pass (prevents double-unescaping)
  text = decodeHtmlEntities(text);

  // Normalize non-breaking spaces and line endings
  text = text.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n");

  if (options.singleLine) {
    const collapsed = text.replace(/\s+/g, " ").trim();
    return collapsed.length > 0 ? collapsed : undefined;
  }

  const lines = text.split("\n").map((line) => line.replace(/[ \t\f\v]+/g, " ").trim());

  const normalized = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return normalized.length > 0 ? normalized : undefined;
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
  // Avoid splitting a UTF-16 surrogate pair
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

  const budget = maxChars - 1; // Reserve 1 char for "…"
  const rawSlice = safeSliceCodeUnits(normalized, budget);

  // Prefer breaking at the last sentence boundary if it keeps at least 60% of the budget
  const minSentencePos = Math.floor(budget * 0.6);
  const sentenceMatches = [...rawSlice.matchAll(/[.!?](?:\s|$)/g)];
  const lastSentence = sentenceMatches[sentenceMatches.length - 1];
  if (lastSentence?.index !== undefined && lastSentence.index >= minSentencePos) {
    const sentenceEnd = rawSlice.slice(0, lastSentence.index + 1).trimEnd();
    return { text: `${sentenceEnd}…`, truncated: true };
  }

  // Otherwise break cleanly at the last word boundary if it keeps at least 50% of the budget
  const lastSpace = rawSlice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(budget * 0.5) ? rawSlice.slice(0, lastSpace) : rawSlice;
  return { text: `${cut.trimEnd()}…`, truncated: true };
}
