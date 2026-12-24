import { resolveTagesschauRegionId } from "../packs/business-civic/index.js";
import { BUNDESLAENDER } from "../packs/geo-calendar/index.js";
import {
  createOptionalBundeslandSchema,
  createOptionalCurrencySchema,
  createOptionalPromptTextSchema,
  createPromptTextSchema,
} from "./args.js";
import { buildUserPromptResult, definePrompt } from "./registry.js";

export const morningBriefingPrompt = definePrompt({
  name: "de_morning_briefing",
  title: "German City Morning Briefing",
  description:
    "Daily German city digest combining weather, air quality, official civil protection warnings, consumer recalls, optional river water levels, and (when active) Tagesschau headlines.",
  requiredPacks: ["weather"],
  requiredTools: [
    "de_weather",
    "de_air_quality",
    "de_official_warnings",
    "de_food_recalls",
    "de_river_levels",
  ],
  argsSchema: {
    city: createPromptTextSchema("city", "German city name (e.g. 'Berlin', 'München', 'Hamburg')."),
    state: createOptionalBundeslandSchema(
      "Optional German federal state (2-letter Bundesland code like 'BY' or German/English name like 'Bayern' / 'Bavaria').",
    ),
  },
  build({ city, state }, ctx) {
    const cityLiteral = JSON.stringify(city);
    const stateInfo = state !== undefined ? BUNDESLAENDER[state] : undefined;
    const locationLabel =
      stateInfo !== undefined ? `${city}, ${stateInfo.nameDe} (${stateInfo.code})` : city;
    const description =
      stateInfo !== undefined
        ? `Morning briefing workflow for ${city} (${stateInfo.code})`
        : `Morning briefing workflow for ${city}`;

    const steps: string[] = [
      `Weather & DWD alerts: Call de_weather for ${cityLiteral} (with includeAlerts: true) to gather current conditions, today's outlook, and any active DWD weather warnings.`,
      stateInfo !== undefined
        ? `Air quality: Call de_air_quality with city: ${cityLiteral} and state: "${stateInfo.code}" (compact limit) to check current UBA air quality ratings and key pollutants.`
        : `Air quality: Call de_air_quality with city: ${cityLiteral} (compact limit) to check current UBA air quality ratings and key pollutants.`,
      stateInfo !== undefined
        ? `Civil protection warnings: Call de_official_warnings (e.g. query: ${cityLiteral}, compact limit) to check active NINA warnings relevant to ${city} and ${stateInfo.nameDe} (${stateInfo.code}).`
        : `Civil protection warnings: Call de_official_warnings (e.g. query: ${cityLiteral}, compact limit) to check active NINA warnings relevant to ${city}.`,
      stateInfo !== undefined
        ? `Consumer & food recalls: Call de_food_recalls with state: "${stateInfo.code}" (compact limit) to highlight recent food, cosmetics, or consumer product recalls affecting ${stateInfo.nameDe} (${stateInfo.code}).`
        : `Consumer & food recalls: Call de_food_recalls (compact limit) to highlight recent nationwide German food, cosmetics, or consumer product recalls.`,
      `River water levels (waterway check): If ${cityLiteral} sits on or near a monitored German river or waterway (such as the Rhine, Elbe, Danube, Main, Weser, Mosel, or Neckar), call de_river_levels filtered by station or river to check flood or low-water trends; otherwise skip this step.`,
    ];

    if (ctx.registeredTools.has("de_news")) {
      if (stateInfo !== undefined) {
        const regionId = resolveTagesschauRegionId(stateInfo.code);
        steps.push(
          `News headlines: Make a single compact de_news call with mode: "news", regionId: ${regionId} (${stateInfo.nameDe}), and a small limit (e.g. 5) to respect Tagesschau fair-use rate limits.`,
        );
      } else {
        steps.push(
          `News headlines: Make a single compact de_news call (mode: "news", ressort: "inland", or mode: "homepage") with a small limit (e.g. 5) to respect Tagesschau fair-use rate limits.`,
        );
      }
    }

    const lines = [
      `Prepare a concise daily morning briefing for ${locationLabel}.`,
      "",
      "Follow these workflow steps using only the registered tools below:",
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      "",
      "Guidelines:",
      "- Keep tool calls compact and targeted to respect upstream fair-use rate limits; avoid unnecessary follow-up sweeps.",
      "- Lead with urgent weather, civil protection, flood, or recall alerts before summarizing routine updates.",
      "- Cite { source, retrievedAt } attribution from every tool output included in the briefing.",
    ];

    return buildUserPromptResult(description, lines);
  },
});

export const preTripCheckPrompt = definePrompt({
  name: "de_pre_trip_check",
  title: "International Pre-Trip Readiness Check",
  description:
    "International travel readiness check from Germany combining Auswärtiges Amt travel advisories, German departure city weather, and (when active) ECB exchange rates.",
  requiredPacks: ["weather"],
  requiredTools: ["de_travel_advisory", "de_weather"],
  argsSchema: {
    country: createPromptTextSchema(
      "country",
      "Destination country name or ISO-2/ISO-3 code (e.g. 'Japan', 'JP', 'France').",
    ),
    departureCity: createOptionalPromptTextSchema(
      "departureCity",
      "Optional German departure city for local DWD weather and alerts (e.g. 'Frankfurt', 'München').",
    ),
    currency: createOptionalCurrencySchema(
      "Optional 3-letter ISO-4217 destination currency code (e.g. 'JPY', 'USD', 'CHF', 'EUR').",
    ),
  },
  build({ country, departureCity, currency }, ctx) {
    const countryLiteral = JSON.stringify(country);
    const departureCityLiteral =
      departureCity !== undefined ? JSON.stringify(departureCity) : undefined;
    const description =
      departureCity !== undefined
        ? `Pre-trip readiness check for ${country} departing from ${departureCity}`
        : `Pre-trip readiness check for ${country}`;

    const steps: string[] = [
      `Travel advisory: Call de_travel_advisory for ${countryLiteral} (use includeDetails: true when detailed safety, entry, or health summaries are helpful) to retrieve official Auswärtiges Amt travel advisories and warning flags.`,
    ];

    if (departureCityLiteral !== undefined) {
      steps.push(
        `Departure weather (Germany only): Call de_weather strictly for the German departure city ${departureCityLiteral} (with includeAlerts: true) to check departure-day conditions and DWD alerts. Do not call de_weather for the destination ${countryLiteral} because DWD/Bright Sky covers Germany only.`,
      );
    } else {
      steps.push(
        `Departure weather (Germany only): Do not call de_weather for the foreign destination ${countryLiteral} because DWD/Bright Sky covers Germany only; skip de_weather unless the traveler specifies a German departure city.`,
      );
    }

    if (ctx.registeredTools.has("eu_exchange_rates")) {
      if (currency === "EUR") {
        steps.push(
          `Currency & exchange rates: The destination currency is already EUR, so no conversion is required; skip eu_exchange_rates unless another currency is requested.`,
        );
      } else if (currency !== undefined) {
        steps.push(
          `Currency & exchange rates: Call eu_exchange_rates with base: "EUR" and symbols: ["${currency}"] to retrieve the current ECB reference rate for ${currency}.`,
        );
      } else {
        steps.push(
          `Currency & exchange rates: If ${countryLiteral} does not use EUR, call eu_exchange_rates with base: "EUR" and symbols set to the destination's 3-letter ISO-4217 currency code; skip for eurozone destinations.`,
        );
      }
    }

    const scopeParts = [`destination ${countryLiteral}`];
    if (departureCityLiteral !== undefined) {
      scopeParts.push(`German departure city ${departureCityLiteral}`);
    }
    if (currency !== undefined) {
      scopeParts.push(`currency ${currency}`);
    }

    const lines = [
      `Prepare an international pre-trip readiness check for ${scopeParts.join(", ")}.`,
      "",
      "Follow these workflow steps using only the registered tools below:",
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      "",
      "Guidelines:",
      "- Keep tool calls compact and focused; avoid querying Germany-only tools for foreign destinations.",
      "- Present travel warning flags and safety highlights first, followed by departure weather and exchange-rate context when checked.",
      "- Cite { source, retrievedAt } attribution from every tool output included in the summary.",
    ];

    return buildUserPromptResult(description, lines);
  },
});
