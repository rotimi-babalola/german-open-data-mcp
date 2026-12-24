import type { ToolPack } from "../../core/registry.js";
import { publicHolidaysTool } from "./holidays.js";
import { lookupPostcodeTool } from "./openplz.js";
import { geocodeTool } from "./photon.js";
import { schoolHolidaysTool } from "./school-holidays.js";

export {
  BUNDESLAENDER,
  BUNDESLAND_CODES,
  BundeslandCode,
  resolveBundeslandCode,
  resolveBundeslandCodeFromAgsKey,
  resolveBundeslandCodeFromName,
  type BundeslandInfo,
} from "./bundesland.js";
export { getBerlinDateHour, isoCalendarDateSchema, type BerlinDateHour } from "./calendar-dates.js";
export {
  PUBLIC_HOLIDAY_MAX_YEAR,
  PUBLIC_HOLIDAY_MIN_YEAR,
  publicHolidaysTool,
} from "./holidays.js";
export { lookupPostcodeTool } from "./openplz.js";
export {
  germanLocationInputShape,
  latitudeSchema,
  longitudeSchema,
  parseGermanLocationInput,
  resolveGermanLocation,
  type GermanLocationInput,
  type ResolvedGermanLocation,
  type ResolvedPlaceSummary,
} from "./location.js";
export {
  cityQuerySchema,
  geocodeTool,
  resolveCityCoords,
  type ResolvedCityCoords,
} from "./photon.js";
export { schoolHolidaysTool } from "./school-holidays.js";

export const geoCalendarPack: ToolPack = Object.freeze({
  id: "geo",
  description:
    "German postal codes, forward/reverse geocoding, public holidays, and state school vacations (OpenPLZ, Photon, Feiertage, Mehr-Schulferien).",
  tools: Object.freeze([lookupPostcodeTool, geocodeTool, publicHolidaysTool, schoolHolidaysTool]),
});
