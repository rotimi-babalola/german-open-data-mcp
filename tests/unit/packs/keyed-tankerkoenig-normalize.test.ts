import { describe, expect, it } from "vitest";
import { UpstreamHttpError } from "../../../src/core/errors.js";
import {
  createTankerkoenigResponseSchema,
  roundCoord2,
  selectTankerkoenigStations,
  type RawTankerkoenigStation,
} from "../../../src/packs/keyed-optional/tankerkoenig-normalize.js";
import { loadJsonFixture } from "../../helpers/mcp-tool-harness.js";

const INVALID_KEY_FIXTURE = loadJsonFixture("keyed-optional/tankerkoenig-error-invalid-key.json");
const INVALID_PARAM_FIXTURE = loadJsonFixture(
  "keyed-optional/tankerkoenig-error-invalid-param.json",
);

const TEST_API_KEY = "tk+secret/key=42";

function makeRawStation(overrides: Partial<RawTankerkoenigStation> = {}): RawTankerkoenigStation {
  return {
    id: "station-001",
    name: "Test Station",
    brand: "ARAL",
    street: "Hauptstr.",
    houseNumber: "1",
    postCode: 10115,
    place: "Berlin",
    lat: 52.52,
    lng: 13.4,
    dist: 1.0,
    price: 1.719,
    isOpen: true,
    ...overrides,
  };
}

describe("tankerkoenig-normalize", () => {
  it("rounds coordinates to 2 decimals without producing -0", () => {
    expect(roundCoord2(52.5234)).toBe(52.52);
    expect(roundCoord2(13.4049)).toBe(13.4);
    expect(Object.is(roundCoord2(-0.001), 0)).toBe(true);
    expect(Object.is(roundCoord2(-0.004), 0)).toBe(true);
  });

  it("fills default license and MTS-K data attribution when omitted", () => {
    const schema = createTankerkoenigResponseSchema(TEST_API_KEY);
    const parsed = schema.parse({ ok: true, stations: [] });
    expect(parsed).toEqual({
      license: "CC BY 4.0 - https://creativecommons.tankerkoenig.de",
      data: "MTS-K",
      stations: [],
    });
  });

  it.each([
    ["fixture invalid API-Key", INVALID_KEY_FIXTURE, 401],
    [
      "invalid API-Key with stations: null",
      { ok: false, message: "API-Key existiert nicht", stations: null },
      401,
    ],
    ["English 'Invalid key'", { ok: false, message: "Invalid key" }, 401],
    ["English 'Missing key'", { ok: false, message: "Missing key" }, 401],
    ["German 'Key fehlt'", { ok: false, message: "Key fehlt" }, 401],
    ["German 'Ungültiger Key'", { ok: false, message: "Ungültiger Key" }, 401],
    ["fixture invalid param", INVALID_PARAM_FIXTURE, 400],
    ["German compound 'Parameterfehler'", { ok: false, message: "Parameterfehler" }, 400],
    ["unclassified server failure", { ok: false, message: "Internal database failure" }, 502],
    ["omitted message fallback", { ok: false }, 502],
    ["blank message fallback", { ok: false, message: "   " }, 502],
  ])(
    "classifies ok:false (%s) into UpstreamHttpError with status %d",
    (_label, payload, expectedStatus) => {
      const schema = createTankerkoenigResponseSchema(TEST_API_KEY);
      let caught: unknown;
      try {
        schema.parse(payload);
      } catch (error: unknown) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UpstreamHttpError);
      expect((caught as UpstreamHttpError).status).toBe(expectedStatus);
      expect((caught as UpstreamHttpError).message.length).toBeGreaterThan(0);
    },
  );

  it("redacts raw and URL-encoded API keys echoed inside ok:false error messages", () => {
    const schema = createTankerkoenigResponseSchema(TEST_API_KEY);
    const encoded = encodeURIComponent(TEST_API_KEY);
    let caught: unknown;
    try {
      schema.parse({ ok: false, message: `Key ${TEST_API_KEY} (${encoded}) invalid` });
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UpstreamHttpError);
    const err = caught as UpstreamHttpError;
    expect(err.status).toBe(401);
    expect(err.message).not.toContain(TEST_API_KEY);
    expect(err.message).not.toContain(encoded);
  });

  it.each([
    ["missing stations", { ok: true }],
    ["stations: null", { ok: true, stations: null }],
  ])("fails schema validation when ok:true has %s", (_label, payload) => {
    const schema = createTankerkoenigResponseSchema(TEST_API_KEY);
    expect(schema.safeParse(payload).success).toBe(false);
  });

  it("sorts missing single-fuel prices last symmetrically and breaks ties by distance then ID", () => {
    const stations = [
      makeRawStation({ id: "missing-near", dist: 0.2, price: null }),
      makeRawStation({ id: "tie-b", dist: 1.0, price: 1.719 }),
      makeRawStation({ id: "tie-a", dist: 1.0, price: 1.719 }),
      makeRawStation({ id: "missing-far", dist: 2.0, price: false }),
      makeRawStation({ id: "cheapest", dist: 3.0, price: 1.659 }),
    ];

    const selected = selectTankerkoenigStations(stations, {
      fuelType: "e10",
      openOnly: true,
      limit: 10,
    });
    expect(selected.totalMatched).toBe(5);
    expect(selected.stations.map((s) => s.id)).toEqual([
      "cheapest",
      "tie-a",
      "tie-b",
      "missing-near",
      "missing-far",
    ]);
  });

  it("normalizes numeric and string postcodes consistently, formats numeric houseNumber, and falls back to ID on blank names", () => {
    const stations = [
      makeRawStation({
        id: "str-pad",
        houseNumber: 7,
        postCode: "1067",
        place: "Dresden",
        dist: 0.5,
      }),
      makeRawStation({
        id: "zero-str",
        name: "   ",
        brand: null,
        street: "",
        houseNumber: null,
        postCode: "00000",
        place: "",
        dist: 1.0,
      }),
      makeRawStation({
        id: "zero-num",
        street: "Ringstr.",
        houseNumber: 3,
        postCode: 0,
        place: "Berlin",
        dist: 1.5,
      }),
      makeRawStation({
        id: "null-plz",
        street: "Parkweg",
        houseNumber: null,
        postCode: null,
        place: "Hamburg",
        dist: 1.8,
      }),
      makeRawStation({
        id: "prefixed",
        postCode: "D-10115",
        place: "Berlin",
        dist: 2.0,
      }),
    ];

    const selected = selectTankerkoenigStations(stations, {
      fuelType: "e10",
      openOnly: true,
      limit: 10,
    });
    expect(selected.stations).toEqual([
      expect.objectContaining({ id: "str-pad", address: "Hauptstr. 7, 01067 Dresden" }),
      expect.objectContaining({ id: "zero-str", name: "zero-str" }),
      expect.objectContaining({ id: "zero-num", address: "Ringstr. 3, Berlin" }),
      expect.objectContaining({ id: "null-plz", address: "Parkweg, Hamburg" }),
      expect.objectContaining({ id: "prefixed", address: "Hauptstr. 1, D-10115 Berlin" }),
    ]);
    expect(selected.stations[1]?.address).toBeUndefined();
  });

  it("returns pricesEur without priceEur for fuelType 'all' and sorts by ascending distance", () => {
    const stations = [
      makeRawStation({ id: "far", dist: 2.0, price: undefined, e10: 1.719, e5: false, diesel: 0 }),
      makeRawStation({
        id: "near",
        dist: 0.4,
        price: undefined,
        e10: null,
        e5: 1.779,
        diesel: 1.619,
      }),
    ];

    const selected = selectTankerkoenigStations(stations, {
      fuelType: "all",
      openOnly: true,
      limit: 10,
    });
    expect(selected.stations).toEqual([
      expect.objectContaining({ id: "near", pricesEur: { e5: 1.779, diesel: 1.619 } }),
      expect.objectContaining({ id: "far", pricesEur: { e10: 1.719 } }),
    ]);
    expect("priceEur" in (selected.stations[0] ?? {})).toBe(false);
  });
});
