import {
  decodeHtmlEntities,
  stripHtmlToText,
  stripNonVisibleHtml,
  stripSanitizedHtmlToText,
  truncatePlainText,
  type StripHtmlOptions,
  type TruncateTextResult,
} from "../../core/text.js";

export {
  decodeHtmlEntities,
  stripHtmlToText,
  truncatePlainText,
  type StripHtmlOptions,
  type TruncateTextResult,
};

export interface HtmlSection {
  heading: string;
  summary: string;
}

export interface ExtractHtmlSectionsOptions {
  maxSections?: number;
  maxSectionChars?: number;
  maxTotalChars?: number;
  fallbackHeading?: string;
}

export interface ExtractHtmlSectionsResult {
  sections: HtmlSection[];
  truncated: boolean;
}

export function extractHtmlSections(
  html: string | null | undefined,
  options: ExtractHtmlSectionsOptions = {},
): ExtractHtmlSectionsResult {
  if (html === null || html === undefined || html.trim().length === 0) {
    return { sections: [], truncated: false };
  }

  const maxSections = options.maxSections ?? 8;
  const maxSectionChars = options.maxSectionChars ?? 1600;
  const maxTotalChars = options.maxTotalChars ?? 9000;
  const fallbackHeading = options.fallbackHeading ?? "Summary";

  const sanitized = stripNonVisibleHtml(html);

  const headingRegex = /<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/gi;
  const matches = [...sanitized.matchAll(headingRegex)];
  const rawSections: Array<{ heading: string; bodyText: string }> = [];

  const pushSection = (heading: string, bodyHtml: string): void => {
    const bodyText = stripSanitizedHtmlToText(bodyHtml);
    if (bodyText !== undefined) {
      rawSections.push({ heading, bodyText });
    }
  };

  if (matches.length === 0) {
    pushSection(fallbackHeading, sanitized);
  } else {
    const firstIndex = matches[0]?.index ?? 0;
    pushSection(fallbackHeading, sanitized.slice(0, firstIndex));

    for (let i = 0; i < matches.length; i += 1) {
      const current = matches[i];
      if (!current || current.index === undefined) {
        continue;
      }
      const heading =
        stripSanitizedHtmlToText(current[1] ?? "", { singleLine: true }) ?? fallbackHeading;
      const bodyStart = current.index + current[0].length;
      const bodyEnd = matches[i + 1]?.index ?? sanitized.length;
      pushSection(heading, sanitized.slice(bodyStart, bodyEnd));
    }
  }

  const sections: HtmlSection[] = [];
  let totalChars = 0;
  let truncated = false;

  for (const raw of rawSections) {
    if (sections.length >= maxSections) {
      truncated = true;
      break;
    }
    const remainingForSummary = maxTotalChars - totalChars - raw.heading.length;
    if (
      remainingForSummary <= 0 ||
      (raw.bodyText.length > remainingForSummary && remainingForSummary < 40)
    ) {
      truncated = true;
      break;
    }

    const bounded = truncatePlainText(raw.bodyText, Math.min(maxSectionChars, remainingForSummary));
    if (bounded.truncated) {
      truncated = true;
    }
    sections.push({ heading: raw.heading, summary: bounded.text });
    totalChars += raw.heading.length + bounded.text.length;
  }

  return { sections, truncated };
}
