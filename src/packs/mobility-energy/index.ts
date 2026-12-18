import type { ToolPack } from "../../core/registry.js";
import { autobahnStatusTool } from "./autobahn.js";
import { electricityGridTool } from "./smard.js";

export {
  AUTOBAHN_API_BASE_URL,
  AUTOBAHN_INFRA_TTL_SECONDS,
  AUTOBAHN_LIVE_TTL_SECONDS,
  AUTOBAHN_ROADS_TTL_SECONDS,
  AUTOBAHN_SERVICES,
  AUTOBAHN_SOURCE,
  DEFAULT_AUTOBAHN_SERVICES,
  autobahnStatusTool,
  type AutobahnService,
  type AutobahnServiceCount,
  type DegradedAutobahnService,
  type NormalizedAutobahnItem,
} from "./autobahn.js";
export {
  DEFAULT_LOOKBACK_POINTS,
  DEFAULT_SMARD_REGION,
  DEFAULT_SMARD_RESOLUTION,
  MAX_LOOKBACK_POINTS,
  MAX_SMARD_CHUNKS_PER_FILTER,
  SMARD_API_BASE_URL,
  SMARD_CACHE_TTL_SECONDS,
  SMARD_FILTERS,
  SMARD_REGIONS,
  SMARD_RESOLUTIONS,
  SMARD_SOURCE,
  electricityGridTool,
  type DegradedSmardFilter,
  type SmardFilterDescriptor,
  type SmardFilterKey,
  type SmardGenerationKey,
  type SmardGridResponseData,
  type SmardLatestSnapshot,
  type SmardPeriodSummary,
  type SmardRegion,
  type SmardResolution,
  type SmardSourceBreakdownItem,
  type SmardTrendPoint,
} from "./smard.js";

export const mobilityEnergyPack: ToolPack = Object.freeze({
  id: "mobility",
  description:
    "German Autobahn motorway status (closures, warnings, roadworks, webcams, truck parking, EV charging via Die Autobahn GmbH) and Bundesnetzagentur SMARD electricity grid load, generation mix, and renewable share analytics.",
  tools: Object.freeze([autobahnStatusTool, electricityGridTool]),
});
