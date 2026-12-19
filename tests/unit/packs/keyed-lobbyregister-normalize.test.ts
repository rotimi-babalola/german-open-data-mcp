import { describe, expect, it } from "vitest";
import {
  MAX_LOBBYREGISTER_FIELDS_OF_INTEREST,
  MAX_LOBBYREGISTER_FIELD_LABEL_CHARS,
  lobbyregisterEnvelopeSchema,
  normalizeLobbyregisterSearch,
} from "../../../src/packs/keyed-optional/lobbyregister-normalize.js";

describe("lobbyregister-normalize", () => {
  it("normalizes ORGANIZATION and NATURAL entries including GL2022 commonFirstName, artistName, and companyName fallbacks", () => {
    const parsed = lobbyregisterEnvelopeSchema.parse({
      totalResultCount: 4,
      resultCount: 4,
      results: [
        {
          registerNumber: " R001001 ",
          lobbyistIdentity: {
            identity: "ORGANIZATION",
            name: "  Verband   für  Digitalisierung  ",
            legalForm: {
              code: "LF_OTHER_UNDEFINED",
              de: "Netzwerk oder Plattform",
              legalFormText: "Plattform",
            },
          },
          activitiesAndInterests: { fieldsOfInterest: [] },
        },
        {
          registerNumber: "R001002",
          lobbyistIdentity: {
            identity: "NATURAL",
            commonFirstName: "Erika",
            lastName: "Muster",
          },
        },
        {
          registerNumber: "R001003",
          lobbyistIdentity: {
            identity: "NATURAL",
            artistName: "Muster-Beratung",
          },
        },
        {
          registerNumber: "R001004",
          lobbyistIdentity: {
            identity: "ORGANIZATION",
            name: "   ",
            companyName: "Fallback GmbH",
          },
        },
      ],
    });

    const normalized = normalizeLobbyregisterSearch(parsed, "Digital", 10);
    expect(normalized.query).toBe("Digital");
    expect(normalized.totalFound).toBe(4);
    expect(normalized.count).toBe(4);
    expect(normalized.entries).toEqual([
      {
        registerNumber: "R001001",
        name: "Verband für Digitalisierung",
        identityType: "ORGANIZATION",
        legalForm: "Netzwerk oder Plattform (Plattform)",
        fieldsOfInterest: [],
        profileUrl: "https://www.lobbyregister.bundestag.de/suche/R001001",
      },
      {
        registerNumber: "R001002",
        name: "Erika Muster",
        identityType: "NATURAL",
        fieldsOfInterest: [],
        profileUrl: "https://www.lobbyregister.bundestag.de/suche/R001002",
      },
      {
        registerNumber: "R001003",
        name: "Muster-Beratung",
        identityType: "NATURAL",
        fieldsOfInterest: [],
        profileUrl: "https://www.lobbyregister.bundestag.de/suche/R001003",
      },
      {
        registerNumber: "R001004",
        name: "Fallback GmbH",
        identityType: "ORGANIZATION",
        fieldsOfInterest: [],
        profileUrl: "https://www.lobbyregister.bundestag.de/suche/R001004",
      },
    ]);
  });

  it("deduplicates and caps fieldsOfInterest labels and truncates long FOI_OTHER free-text", () => {
    const manyFields = Array.from({ length: 14 }, (_, index) => ({
      code: `FOI_${index}`,
      de: `Interessenbereich ${index + 1}`,
    }));
    const longFreeText = "A".repeat(200);

    const parsed = lobbyregisterEnvelopeSchema.parse({
      resultCount: 1,
      results: [
        {
          registerNumber: "R002000",
          lobbyistIdentity: {
            identity: "ORGANIZATION",
            name: "Testverband",
          },
          activitiesAndInterests: {
            fieldsOfInterest: [
              {
                code: "FOI_OTHER",
                de: "Sonstige Interessenbereiche",
                fieldOfInterestText: longFreeText,
              },
              { code: "FOI_0", de: "Interessenbereich 1" },
              { code: "   ", de: "   ", en: null },
              { code: "FOI_CODE_ONLY", de: "   ", en: null },
              ...manyFields,
            ],
          },
        },
      ],
    });

    const normalized = normalizeLobbyregisterSearch(parsed, "Test", 10);
    const fields = normalized.entries[0]?.fieldsOfInterest ?? [];
    expect(fields).toHaveLength(MAX_LOBBYREGISTER_FIELDS_OF_INTEREST);
    expect(fields[0]?.length).toBeLessThanOrEqual(MAX_LOBBYREGISTER_FIELD_LABEL_CHARS);
    expect(fields[0]?.startsWith("Sonstige Interessenbereiche:")).toBe(true);
    expect(fields[0]?.endsWith("…")).toBe(true);
    expect(fields[1]).toBe("Interessenbereich 1");
    expect(fields[2]).toBe("FOI_CODE_ONLY");
    expect(fields[3]).toBe("Interessenbereich 2");
  });

  it("normalizes employeeCountRange and financialExpenditureRange across GL2024, GL2022, refused disclosure, and omitted cases", () => {
    const parsed = lobbyregisterEnvelopeSchema.parse({
      totalResultCount: 1,
      results: [
        {
          registerNumber: "R003001",
          lobbyistIdentity: { identity: "ORGANIZATION", name: "Org Full" },
          employeesInvolvedInLobbying: {
            relatedFiscalYearStart: "2025-01-01",
            relatedFiscalYearEnd: "2025-12-31",
            employeesCount: { from: 1, to: 10 },
            employeeFTE: 3.5,
          },
          financialExpenses: {
            refuseFinancialExpensesInformation: false,
            relatedFiscalYearStart: "2025-01-01",
            relatedFiscalYearEnd: "2025-12-31",
            financialExpensesEuro: { from: 50001, to: 60000 },
          },
        },
        {
          registerNumber: "R003002",
          lobbyistIdentity: { identity: "ORGANIZATION", name: "Org Refused" },
          employeesInvolvedInLobbying: {
            relatedFiscalYearFinished: false,
          },
          financialExpenses: {
            refuseFinancialExpensesInformation: true,
            fiscalYearStart: "2023-07",
            fiscalYearEnd: "2024-06",
          },
        },
        {
          registerNumber: "R003003",
          lobbyistIdentity: { identity: "NATURAL", firstName: "Max", lastName: "Beispiel" },
          employeesInvolvedInLobbying: { employeeFTE: 0 },
          financialExpenses: { relatedFiscalYearFinished: false },
        },
      ],
    });

    const normalized = normalizeLobbyregisterSearch(parsed, "Org", 10);
    // Clamps totalFound to at least results.length when upstream totalResultCount is lower
    expect(normalized.totalFound).toBe(3);

    expect(normalized.entries[0]?.employeeCountRange).toEqual({
      min: 1,
      max: 10,
      fte: 3.5,
      fiscalYear: "2025",
    });
    expect(normalized.entries[0]?.financialExpenditureRange).toEqual({
      currency: "EUR",
      minEur: 50001,
      maxEur: 60000,
      fiscalYear: "2025",
      refusedDisclosure: false,
    });

    expect(normalized.entries[1]?.employeeCountRange).toBeUndefined();
    expect(normalized.entries[1]?.financialExpenditureRange).toEqual({
      currency: "EUR",
      fiscalYear: "2023-07/2024-06",
      refusedDisclosure: true,
    });

    expect(normalized.entries[2]?.employeeCountRange).toEqual({ fte: 0 });
    expect(normalized.entries[2]?.financialExpenditureRange).toBeUndefined();
  });

  it("handles missing totals, partial fiscal year dates, duplicate legalFormText, and registerNumber name fallback", () => {
    const parsed = lobbyregisterEnvelopeSchema.parse({
      results: [
        {
          registerNumber: "R009001",
          lobbyistIdentity: {
            identity: "NATURAL",
            legalForm: { de: "Einzelperson", legalFormText: "einzelperson" },
          },
          employeesInvolvedInLobbying: {
            relatedFiscalYearStart: "2025-01-01",
            employeesCount: { from: 1 },
          },
          financialExpenses: {
            relatedFiscalYearStart: "2025-01-01",
            relatedFiscalYearEnd: "2025-01-01",
            financialExpensesEuro: { to: 10000 },
          },
        },
        {
          registerNumber: "R009002",
          lobbyistIdentity: {
            identity: "ORGANIZATION",
            legalForm: { code: "LF_AG" },
          },
        },
      ],
    });

    const normalized = normalizeLobbyregisterSearch(parsed, "Fallback", 10);
    expect(normalized.totalFound).toBe(2);
    expect(normalized.entries[0]).toEqual({
      registerNumber: "R009001",
      name: "R009001",
      identityType: "NATURAL",
      legalForm: "Einzelperson",
      fieldsOfInterest: [],
      employeeCountRange: { min: 1, fiscalYear: "2025-01-01" },
      financialExpenditureRange: {
        currency: "EUR",
        maxEur: 10000,
        fiscalYear: "2025-01-01",
        refusedDisclosure: false,
      },
      profileUrl: "https://www.lobbyregister.bundestag.de/suche/R009001",
    });
    expect(normalized.entries[1]).toEqual({
      registerNumber: "R009002",
      name: "R009002",
      identityType: "ORGANIZATION",
      legalForm: "LF_AG",
      fieldsOfInterest: [],
      profileUrl: "https://www.lobbyregister.bundestag.de/suche/R009002",
    });
  });

  it("falls back to fiscalYearStart/End when relatedFiscalYearStart/End are blank strings", () => {
    const parsed = lobbyregisterEnvelopeSchema.parse({
      results: [
        {
          registerNumber: "R009003",
          lobbyistIdentity: { identity: "ORGANIZATION", name: "Blank Year Org" },
          financialExpenses: {
            relatedFiscalYearStart: "   ",
            relatedFiscalYearEnd: "",
            fiscalYearStart: "2023-01",
            fiscalYearEnd: "2023-12",
            financialExpensesEuro: { from: 10001, to: 20000 },
          },
        },
      ],
    });

    const normalized = normalizeLobbyregisterSearch(parsed, "Blank", 10);
    expect(normalized.entries[0]?.financialExpenditureRange).toEqual({
      currency: "EUR",
      minEur: 10001,
      maxEur: 20000,
      fiscalYear: "2023",
      refusedDisclosure: false,
    });
  });
});
