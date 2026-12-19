import type { ToolPack } from "../../core/registry.js";
import { bundestagBillsTool } from "./bundestag-dip.js";
import { lobbyregisterTool } from "./lobbyregister.js";
import { fuelPricesTool } from "./tankerkoenig.js";

export {
  BUNDESTAG_DIP_API_BASE_URL,
  BUNDESTAG_DIP_DOCS_URL,
  BUNDESTAG_DIP_SOURCE,
  BUNDESTAG_DIP_TTL_SECONDS,
  BUNDESTAG_DIP_WEB_BASE_URL,
  DEFAULT_DIP_LIMIT,
  DIP_ENTITIES,
  MAX_DIP_ABSTRACT_CHARS,
  MAX_DIP_AUTHORS,
  MAX_DIP_INITIATORS,
  MAX_DIP_LIMIT,
  MAX_DIP_QUERY_LENGTH,
  MAX_DIP_RELATED_PROCEEDINGS,
  MAX_WAHLPERIODE,
  MIN_WAHLPERIODE,
  bundestagBillsTool,
  type BundestagBillsResponseData,
  type DipEntity,
  type NormalizedDipItem,
  type NormalizedDrucksacheItem,
  type NormalizedRelatedProceeding,
  type NormalizedVorgangItem,
} from "./bundestag-dip.js";
export {
  DEFAULT_LOBBYREGISTER_LIMIT,
  LOBBYIST_IDENTITY_TYPES,
  LOBBYREGISTER_API_URL,
  LOBBYREGISTER_DOCS_URL,
  LOBBYREGISTER_PROFILE_BASE_URL,
  LOBBYREGISTER_SOURCE,
  LOBBYREGISTER_TTL_SECONDS,
  MAX_LOBBYREGISTER_FIELDS_OF_INTEREST,
  MAX_LOBBYREGISTER_FIELD_LABEL_CHARS,
  MAX_LOBBYREGISTER_LIMIT,
  MAX_LOBBYREGISTER_QUERY_LENGTH,
  lobbyregisterTool,
  type LobbyistIdentityType,
  type LobbyregisterResponseData,
  type NormalizedEmployeeCountRange,
  type NormalizedFinancialExpenditureRange,
  type NormalizedLobbyistEntry,
} from "./lobbyregister.js";
export {
  FUEL_TYPES,
  TANKERKOENIG_DOCS_URL,
  TANKERKOENIG_LIST_URL,
  TANKERKOENIG_SOURCE,
  TANKERKOENIG_TTL_SECONDS,
  fuelPricesTool,
  type FuelType,
  type NormalizedAllFuelStation,
  type NormalizedFuelPricesMap,
  type NormalizedFuelStation,
  type NormalizedSingleFuelStation,
} from "./tankerkoenig.js";

export const keyedOptionalPack: ToolPack = Object.freeze({
  id: "keyed",
  description:
    "Opt-in API-key-gated German public datasets (off by default unless unlocked via caller X-*-Api-Key headers or local env vars): live gas station fuel prices (Tankerkönig / MTS-K), Bundestag legislative proceedings and parliamentary papers (DIP), and Bundestag lobbyist disclosures (Lobbyregister).",
  tools: Object.freeze([fuelPricesTool, bundestagBillsTool, lobbyregisterTool]),
});
