import { describe, expect, it } from "vitest";
import {
  MAX_DIP_ABSTRACT_CHARS,
  MAX_DIP_AUTHORS,
  MAX_DIP_INITIATORS,
  MAX_DIP_RELATED_PROCEEDINGS,
  dipDrucksacheEnvelopeSchema,
  dipVorgangEnvelopeSchema,
  normalizeDrucksacheList,
  normalizeVorgangList,
  reconcileTruncatedDipResult,
} from "../../../src/packs/keyed-optional/bundestag-dip-normalize.js";

describe("bundestag-dip-normalize", () => {
  it("coerces numeric IDs, strips and caps long HTML abstracts, and resolves vorgang URL precedence", () => {
    const longAbstract = `<p>${"Dies ist ein langer Absatz über parlamentarische Beratungen. ".repeat(20)}</p>`;
    const parsed = dipVorgangEnvelopeSchema.parse({
      numFound: 2,
      documents: [
        {
          id: 99001,
          titel: "   ",
          abstract: longAbstract,
          url: "https://dip.bundestag.de/vorgang/custom-entry/99001",
          verkuendung: [{ pdf_url: "ftp://invalid.example/bgbl.pdf" }],
          fundstelle: { datum: "2025-03-10" },
        },
        {
          id: "99002",
          titel: "Zweiter Vorgang",
          url: "javascript:void(0)",
          verkuendung: [
            { pdf_url: "data:text/plain,bad" },
            { pdf_url: "https://www.recht.bund.de/bgbl/1/2025/20/VO.pdf" },
          ],
        },
      ],
    });

    const normalized = normalizeVorgangList(parsed, 10);
    expect(normalized.totalFound).toBe(2);
    expect(normalized.count).toBe(2);
    expect(normalized.hasMore).toBe(false);
    expect(normalized.items[0]).toMatchObject({
      id: "99001",
      entity: "vorgang",
      title: "Vorgang 99001",
      date: "2025-03-10",
      url: "https://dip.bundestag.de/vorgang/custom-entry/99001",
    });
    expect(normalized.items[0]?.abstract).toBeDefined();
    expect(normalized.items[0]?.abstract?.length).toBeLessThanOrEqual(MAX_DIP_ABSTRACT_CHARS);
    expect(normalized.items[0]?.abstract?.endsWith("…")).toBe(true);
    expect(normalized.items[0]?.abstract).not.toContain("<p>");
    expect(normalized.items[1]?.url).toBe("https://www.recht.bund.de/bgbl/1/2025/20/VO.pdf");
  });

  it("deduplicates and caps vorgang initiators and clamps totalFound when numFound is lower than documents.length", () => {
    const initiators = Array.from({ length: 14 }, (_, i) => `Fraktion ${i + 1}`);
    const parsed = dipVorgangEnvelopeSchema.parse({
      numFound: 0,
      documents: [
        {
          id: "300001",
          titel: "Vorgang mit vielen Initiatoren",
          initiative: ["Fraktion 1", "   ", ...initiators],
        },
      ],
    });

    const normalized = normalizeVorgangList(parsed, 10);
    expect(normalized.totalFound).toBe(1);
    expect(normalized.hasMore).toBe(false);
    expect(normalized.items[0]?.initiators).toHaveLength(MAX_DIP_INITIATORS);
    expect(normalized.items[0]?.initiators[0]).toBe("Fraktion 1");
  });

  it("applies fundstelle fallbacks, title fallbacks, urheber bezeichnung fallback, and caps authors & relatedProceedings", () => {
    const manyUrheber = Array.from({ length: 12 }, (_, i) => ({
      titel: null,
      bezeichnung: `Gremium ${i + 1}`,
    }));
    const manyRelated = Array.from({ length: 8 }, (_, i) => ({
      id: String(500 + i),
      titel: `Vorgang ${i + 1}`,
      vorgangstyp: "Gesetzgebung",
    }));

    const parsed = dipDrucksacheEnvelopeSchema.parse({
      numFound: 2,
      documents: [
        {
          id: 88001,
          titel: null,
          fundstelle: {
            dokumentnummer: "21/404",
            herausgeber: "BT",
            datum: "2025-04-04",
          },
          urheber: [{ bezeichnung: "Gremium 1" }, ...manyUrheber],
          vorgangsbezug: [{ id: "500", titel: "Duplikat" }, ...manyRelated],
        },
        {
          id: "88002",
          titel: "   ",
        },
      ],
    });

    const normalized = normalizeDrucksacheList(parsed, 10);
    expect(normalized.hasMore).toBe(false);
    expect(normalized.items[0]).toMatchObject({
      id: "88001",
      entity: "drucksache",
      documentNumber: "21/404",
      title: "Drucksache 21/404",
      publisher: "BT",
      date: "2025-04-04",
    });
    expect(normalized.items[0]?.authors).toHaveLength(MAX_DIP_AUTHORS);
    expect(normalized.items[0]?.authors[0]).toBe("Gremium 1");
    expect(normalized.items[0]?.relatedProceedings).toHaveLength(MAX_DIP_RELATED_PROCEEDINGS);
    expect(normalized.items[0]?.relatedProceedings[0]).toEqual({
      id: "500",
      title: "Duplikat",
    });
    expect(normalized.items[1]?.title).toBe("Drucksache 88002");
  });

  it("reconciles truncated count and hasMore and ignores non-object inputs", () => {
    expect(() => reconcileTruncatedDipResult(null)).not.toThrow();
    expect(() => reconcileTruncatedDipResult("plain")).not.toThrow();

    const data = {
      entity: "vorgang",
      totalFound: 10,
      count: 10,
      hasMore: false,
      items: [{ id: "1" }, { id: "2" }],
    };
    reconcileTruncatedDipResult(data);
    expect(data.count).toBe(2);
    expect(data.hasMore).toBe(true);
  });
});
