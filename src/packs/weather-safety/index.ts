import type { ToolPack } from "../../core/registry.js";
import { weatherTool } from "./brightsky.js";
import { officialWarningsTool } from "./nina.js";
import { riverLevelsTool } from "./pegelonline.js";
import { foodRecallsTool } from "./recalls.js";
import { travelAdvisoryTool } from "./travel-advisory.js";
import { airQualityTool } from "./uba-air.js";

export {
  BRIGHTSKY_ALERTS_TTL_SECONDS,
  BRIGHTSKY_SOURCE,
  BRIGHTSKY_WEATHER_TTL_SECONDS,
  weatherTool,
  type NormalizedCurrentWeather,
  type NormalizedDailyWeatherSummary,
  type NormalizedHourlyWeather,
  type NormalizedWeatherAlert,
  type NormalizedWeatherStation,
  type WeatherAlertsError,
} from "./brightsky.js";
export {
  decodeHtmlEntities,
  extractHtmlSections,
  stripHtmlToText,
  truncatePlainText,
  type ExtractHtmlSectionsOptions,
  type ExtractHtmlSectionsResult,
  type HtmlSection,
  type StripHtmlOptions,
  type TruncateTextResult,
} from "./html.js";
export {
  NINA_FEED_SOURCES,
  NINA_SOURCE,
  NINA_TTL_SECONDS,
  NinaSeveritySchema,
  NinaSourceSchema,
  officialWarningsTool,
  type FailedWarningSource,
  type NinaFeedSource,
  type NinaSeverity,
  type NormalizedOfficialWarning,
} from "./nina.js";
export {
  PEGELONLINE_SOURCE,
  PEGELONLINE_TTL_SECONDS,
  riverLevelsTool,
  type NormalizedRiverStation,
  type RiverShippingState,
  type RiverWaterState,
  type RiverWaterTrend,
} from "./pegelonline.js";
export {
  RECALLS_ENDPOINT_URL,
  RECALLS_SOURCE,
  RECALLS_TTL_SECONDS,
  RECALL_CATEGORIES,
  foodRecallsTool,
  type FailedRecallFeed,
  type NormalizedFoodRecall,
  type NormalizedRecallCategory,
  type RecallCategoryFilter,
  type RecallUpstreamFeedType,
} from "./recalls.js";
export {
  TRAVEL_ADVISORY_INDEX_URL,
  TRAVEL_ADVISORY_SOURCE,
  TRAVEL_ADVISORY_TTL_SECONDS,
  travelAdvisoryTool,
  type NormalizedTravelAdvisory,
} from "./travel-advisory.js";
export {
  AIR_QUALITY_POLLUTANTS,
  UBA_AIR_QUALITY_TTL_SECONDS,
  UBA_ATTRIBUTION,
  UBA_METADATA_TTL_SECONDS,
  UBA_SOURCE,
  airQualityTool,
  type AirQualityPollutantFilter,
  type AirQualityRating,
  type NormalizedAirQualityStation,
  type NormalizedPollutant,
  type NormalizedPollutantReading,
} from "./uba-air.js";

export const weatherSafetyPack: ToolPack = Object.freeze({
  id: "weather",
  description:
    "German weather, civil protection warnings, river flood gauges, air quality, consumer recalls, and Foreign Office travel advisories (Bright Sky, NINA, PEGELONLINE, UBA, Lebensmittelwarnung, Auswärtiges Amt).",
  tools: Object.freeze([
    weatherTool,
    officialWarningsTool,
    riverLevelsTool,
    airQualityTool,
    foodRecallsTool,
    travelAdvisoryTool,
  ]),
});
