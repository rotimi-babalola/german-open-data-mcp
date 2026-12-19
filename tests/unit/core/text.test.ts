import { describe, expect, it } from "vitest";
import { normalizeHttpUrl } from "../../../src/core/text.js";

describe("normalizeHttpUrl", () => {
  it("accepts and canonicalizes http and https URLs after trimming", () => {
    expect(normalizeHttpUrl("  https://example.org/path?a=1  ")).toBe(
      "https://example.org/path?a=1",
    );
    expect(normalizeHttpUrl("http://example.org")).toBe("http://example.org/");
  });

  it("rejects non-http protocols, malformed URLs, and blank/nullish values", () => {
    expect(normalizeHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(normalizeHttpUrl("ftp://example.org/file")).toBeUndefined();
    expect(normalizeHttpUrl("mailto:user@example.org")).toBeUndefined();
    expect(normalizeHttpUrl("not a url")).toBeUndefined();
    expect(normalizeHttpUrl("   ")).toBeUndefined();
    expect(normalizeHttpUrl(null)).toBeUndefined();
    expect(normalizeHttpUrl(undefined)).toBeUndefined();
  });
});
