import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  extractHtmlSections,
  stripHtmlToText,
  truncatePlainText,
} from "../../../src/packs/weather-safety/html.js";

describe("weather-safety HTML utilities", () => {
  it("decodes named, decimal, lowercase hex, and uppercase hex HTML entities in a single pass", () => {
    expect(
      decodeHtmlEntities("K&auml;se &#246;l &#x00fc;ber &#X00DF; &amp;lt;b&amp;gt; &euro;"),
    ).toBe("Käse öl über ß &lt;b&gt; €");
  });

  it("leaves prototype property entity names and invalid numeric codepoints untouched", () => {
    expect(
      decodeHtmlEntities("&constructor; &toString; &#0; &#xD800; &#x110000; &unknownEntity;"),
    ).toBe("&constructor; &toString; &#0; &#xD800; &#x110000; &unknownEntity;");
  });

  it("strips non-visible tags and HTML markup while preserving plain-text < and > comparisons", () => {
    const html =
      "<p>Lagerung < 4 °C und > 0 °C</p><script>evil()</script><style>.a{}</style><noscript>nojs</noscript><!-- note -->";
    expect(stripHtmlToText(html, { singleLine: true })).toBe("Lagerung < 4 °C und > 0 °C");
  });

  it("returns undefined for null, undefined, blank, or comment-only HTML", () => {
    expect(stripHtmlToText(null)).toBeUndefined();
    expect(stripHtmlToText(undefined)).toBeUndefined();
    expect(stripHtmlToText("   <!-- empty -->  ")).toBeUndefined();
  });

  it("truncates text at sentence, word, or hard boundaries without splitting UTF-16 surrogate pairs", () => {
    expect(truncatePlainText("Kurz.", 20)).toEqual({ text: "Kurz.", truncated: false });
    expect(truncatePlainText("Hallo Welt", 1)).toEqual({ text: "…", truncated: true });
    expect(truncatePlainText("Erster Satz. Zweiter sehr langer Satz danach.", 18)).toEqual({
      text: "Erster Satz.…",
      truncated: true,
    });
    expect(truncatePlainText("Warnung vor schwerem Gewitter im Nordwesten", 25)).toEqual({
      text: "Warnung vor schwerem…",
      truncated: true,
    });

    // Surrogate pair emoji at budget cut boundary must not emit a lone high surrogate
    const emojiText = `AAAA😀BBBB`;
    const sliced = truncatePlainText(emojiText, 6);
    expect(sliced.truncated).toBe(true);
    expect(sliced.text).toBe("AAAA…");
    expect(sliced.text.length).toBeLessThanOrEqual(6);
  });

  it("uses fallbackHeading when no <h2> tags exist and skips empty sections", () => {
    expect(extractHtmlSections(null)).toEqual({ sections: [], truncated: false });
    expect(
      extractHtmlSections("<p>Allgemeiner Hinweis.</p>", { fallbackHeading: "Overview" }),
    ).toEqual({
      sections: [{ heading: "Overview", summary: "Allgemeiner Hinweis." }],
      truncated: false,
    });
    expect(
      extractHtmlSections("<h2>Leer</h2><p>   </p><h2>Aktiv</h2><p>Gültiger Text.</p>"),
    ).toEqual({
      sections: [{ heading: "Aktiv", summary: "Gültiger Text." }],
      truncated: false,
    });
  });

  it("keeps short sections that fit in remaining budget even when remaining budget is under 40 chars", () => {
    const html = "<h2>A</h2><p>Erster Inhalt mit zwanzig.</p><h2>B</h2><p>Kurz.</p>";
    const result = extractHtmlSections(html, { maxTotalChars: 40 });
    expect(result).toEqual({
      sections: [
        { heading: "A", summary: "Erster Inhalt mit zwanzig." },
        { heading: "B", summary: "Kurz." },
      ],
      truncated: false,
    });
  });

  it("drops an oversized trailing section when remaining budget is below the 40-char snippet floor", () => {
    const html = `<h2>A</h2><p>${"X".repeat(30)}</p><h2>B</h2><p>${"Langer Text ".repeat(10)}</p>`;
    const result = extractHtmlSections(html, { maxTotalChars: 55 });
    expect(result.sections).toEqual([{ heading: "A", summary: "X".repeat(30) }]);
    expect(result.truncated).toBe(true);
  });
});
