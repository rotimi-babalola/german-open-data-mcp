import type { ToolPack } from "../../core/registry.js";
import { politiciansVotesTool } from "./abgeordnetenwatch.js";
import { exchangeRatesTool } from "./frankfurter.js";
import { newsTool } from "./tagesschau.js";
import { checkVatTool } from "./vies.js";

export {
  ABGEORDNETENWATCH_API_BASE_URL,
  ABGEORDNETENWATCH_CACHE_TTL_SECONDS,
  ABGEORDNETENWATCH_RANGE_END,
  ABGEORDNETENWATCH_RELATED_DATA_VOTE_CAP,
  ABGEORDNETENWATCH_RESOURCES,
  ABGEORDNETENWATCH_SOURCE,
  ABGEORDNETENWATCH_VOTE_VALUES,
  DEFAULT_ABGEORDNETENWATCH_LIMIT,
  MAX_ABGEORDNETENWATCH_LIMIT,
  MAX_ABGEORDNETENWATCH_QUERY_LENGTH,
  MAX_POLL_DETAIL_INTRO_CHARS,
  MAX_POLL_LIST_INTRO_CHARS,
  politiciansVotesTool,
  type AbgeordnetenwatchResource,
  type AbgeordnetenwatchVoteValue,
  type CommitteesListResponseData,
  type NormalizedCommitteeSummary,
  type NormalizedMandate,
  type NormalizedPollDetail,
  type NormalizedPollSummary,
  type NormalizedPoliticianDetail,
  type NormalizedPoliticianSummary,
  type NormalizedVote,
  type PollDetailResponseData,
  type PollVoteTallies,
  type PoliticianDetailResponseData,
  type PoliticianVotesResponseData,
  type PoliticiansListResponseData,
  type PoliticiansVotesResponseData,
  type PollsListResponseData,
  type VoteLookupResponseData,
} from "./abgeordnetenwatch.js";
export {
  DEFAULT_BASE_CURRENCY,
  DEFAULT_CONVERSION_AMOUNT,
  FRANKFURTER_API_BASE_URL,
  FRANKFURTER_CURRENCIES_TTL_SECONDS,
  FRANKFURTER_HISTORICAL_TTL_SECONDS,
  FRANKFURTER_LATEST_TTL_SECONDS,
  FRANKFURTER_MIN_DATE,
  FRANKFURTER_SOURCE,
  MAX_CONVERSION_AMOUNT,
  MAX_SYMBOLS_COUNT,
  exchangeRatesTool,
  type ExchangeRateEntry,
  type ExchangeRatesResponseData,
} from "./frankfurter.js";
export {
  BUNDESLAND_TO_TAGESSCHAU_REGION_ID,
  DEFAULT_NEWS_LIMIT,
  MAX_NEWS_LIMIT,
  MAX_NEWS_QUERY_LENGTH,
  TAGESSCHAU_API_BASE_URL,
  TAGESSCHAU_CACHE_TTL_SECONDS,
  TAGESSCHAU_MODES,
  TAGESSCHAU_REGION_NAMES,
  TAGESSCHAU_RESSORTS,
  TAGESSCHAU_SEARCH_PAGE_SIZE,
  TAGESSCHAU_SOURCE,
  newsTool,
  resolveTagesschauRegionId,
  resolveTagesschauRegionName,
  type NewsResponseData,
  type NormalizedNewsItem,
  type TagesschauMode,
  type TagesschauRegionId,
  type TagesschauRessort,
} from "./tagesschau.js";
export {
  EU_VIES_COUNTRY_CODES,
  VIES_ENDPOINT_URL,
  VIES_SOURCE,
  VIES_TTL_SECONDS,
  checkVatTool,
  parseEuVatId,
  type CheckVatResponseData,
  type EuViesCountryCode,
  type ParsedVatIdResult,
} from "./vies.js";

export const businessPack: ToolPack = Object.freeze({
  id: "business",
  description:
    "European Central Bank exchange rates and historical currency conversion (Frankfurter) plus European Union and Northern Ireland VAT number validation (EU VIES).",
  tools: Object.freeze([exchangeRatesTool, checkVatTool]),
});

export const civicPack: ToolPack = Object.freeze({
  id: "civic",
  description:
    "German public news headlines, topic/state feeds, and search (ARD Tagesschau) plus German politicians, parliamentary mandates, roll-call polls, vote tallies, individual voting records, and committees (Abgeordnetenwatch).",
  tools: Object.freeze([newsTool, politiciansVotesTool]),
});
