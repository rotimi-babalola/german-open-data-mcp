import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { PackName } from "../core/config.js";
import type { RegistrationSummary } from "../core/registry.js";
import { TAGESSCHAU_REGION_NAMES } from "../packs/business-civic/tagesschau-normalize.js";
import { BUNDESLAENDER, type BundeslandCode } from "../packs/geo-calendar/bundesland.js";
import {
  createOptionalBundeslandSchema,
  createOptionalCurrencySchema,
  createOptionalPromptTextSchema,
  createPromptTextSchema,
} from "./args.js";

export {
  MAX_PROMPT_TEXT_LENGTH,
  createOptionalBundeslandSchema,
  createOptionalCurrencySchema,
  createOptionalPromptTextSchema,
  createPromptTextSchema,
  normalizeBundeslandInput,
} from "./args.js";

export type PromptArgsShape = Record<string, z.ZodTypeAny>;

export type InferPromptArgs<TShape extends PromptArgsShape> = {
  [K in keyof TShape]: z.output<TShape[K]>;
};

export interface PromptAvailabilityContext {
  readonly activePacks: ReadonlySet<PackName>;
  readonly registeredTools: ReadonlySet<string>;
}

export interface BuiltInPromptDefinition<TShape extends PromptArgsShape = PromptArgsShape> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredPacks: readonly PackName[];
  readonly requiredTools: readonly string[];
  readonly argsSchema: TShape;
  build(args: InferPromptArgs<TShape>, ctx: PromptAvailabilityContext): GetPromptResult;
}

export interface AnyBuiltInPromptDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredPacks: readonly PackName[];
  readonly requiredTools: readonly string[];
  readonly argsSchema: PromptArgsShape;
  build(args: Record<string, unknown>, ctx: PromptAvailabilityContext): GetPromptResult;
}

export interface BuiltInPromptRegistrationPlan {
  readonly promptsToRegister: readonly AnyBuiltInPromptDefinition[];
  readonly promptNames: string[];
}

function definePrompt<TShape extends PromptArgsShape>(
  definition: BuiltInPromptDefinition<TShape>,
): AnyBuiltInPromptDefinition {
  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    requiredPacks: definition.requiredPacks,
    requiredTools: definition.requiredTools,
    argsSchema: definition.argsSchema,
    build(args, ctx) {
      return definition.build(args as InferPromptArgs<TShape>, ctx);
    },
  };
}

const TAGESSCHAU_NAME_TO_REGION_ID: ReadonlyMap<string, number> = new Map(
  Object.entries(TAGESSCHAU_REGION_NAMES).map(([id, name]) => [name, Number(id)]),
);

function resolveTagesschauRegionId(code: BundeslandCode): number | undefined {
  return TAGESSCHAU_NAME_TO_REGION_ID.get(BUNDESLAENDER[code].nameDe);
}

function buildUserPromptResult(description: string, lines: readonly string[]): GetPromptResult {
  return {
    description,
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: lines.join("\n"),
        },
      },
    ],
  };
}

const morningBriefingPrompt = definePrompt({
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
    const stateInfo = state !== undefined ? BUNDESLAENDER[state] : undefined;
    const locationLabel =
      stateInfo !== undefined ? `${city}, ${stateInfo.nameDe} (${stateInfo.code})` : city;
    const description =
      stateInfo !== undefined
        ? `Morning briefing workflow for ${city} (${stateInfo.code})`
        : `Morning briefing workflow for ${city}`;

    const steps: string[] = [
      `Weather & DWD alerts: Call de_weather for "${city}" (with includeAlerts: true) to gather current conditions, today's outlook, and any active DWD weather warnings.`,
      stateInfo !== undefined
        ? `Air quality: Call de_air_quality with city: "${city}" and state: "${stateInfo.code}" (compact limit) to check current UBA air quality ratings and key pollutants.`
        : `Air quality: Call de_air_quality with city: "${city}" (compact limit) to check current UBA air quality ratings and key pollutants.`,
      stateInfo !== undefined
        ? `Civil protection warnings: Call de_official_warnings (e.g. query: "${city}", compact limit) to check active NINA warnings relevant to ${city} and ${stateInfo.nameDe} (${stateInfo.code}).`
        : `Civil protection warnings: Call de_official_warnings (e.g. query: "${city}", compact limit) to check active NINA warnings relevant to ${city}.`,
      stateInfo !== undefined
        ? `Consumer & food recalls: Call de_food_recalls with state: "${stateInfo.code}" (compact limit) to highlight recent food, cosmetics, or consumer product recalls affecting ${stateInfo.nameDe} (${stateInfo.code}).`
        : `Consumer & food recalls: Call de_food_recalls (compact limit) to highlight recent nationwide German food, cosmetics, or consumer product recalls.`,
      `River water levels (waterway check): If "${city}" sits on or near a monitored German river or waterway (such as the Rhine, Elbe, Danube, Main, Weser, Mosel, or Neckar), call de_river_levels filtered by station or river to check flood or low-water trends; otherwise skip this step.`,
    ];

    if (ctx.registeredTools.has("de_news")) {
      const regionId =
        stateInfo !== undefined ? resolveTagesschauRegionId(stateInfo.code) : undefined;
      if (stateInfo !== undefined && regionId !== undefined) {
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

const preTripCheckPrompt = definePrompt({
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
    const description =
      departureCity !== undefined
        ? `Pre-trip readiness check for ${country} departing from ${departureCity}`
        : `Pre-trip readiness check for ${country}`;

    const steps: string[] = [
      `Travel advisory: Call de_travel_advisory for "${country}" (use includeDetails: true when detailed safety, entry, or health summaries are helpful) to retrieve official Auswärtiges Amt travel advisories and warning flags.`,
    ];

    if (departureCity !== undefined) {
      steps.push(
        `Departure weather (Germany only): Call de_weather strictly for the German departure city "${departureCity}" (with includeAlerts: true) to check departure-day conditions and DWD alerts. Do not call de_weather for the destination "${country}" because DWD/Bright Sky covers Germany only.`,
      );
    } else {
      steps.push(
        `Departure weather (Germany only): Do not call de_weather for the foreign destination "${country}" because DWD/Bright Sky covers Germany only; skip de_weather unless the traveler specifies a German departure city.`,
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
          `Currency & exchange rates: If "${country}" does not use EUR, call eu_exchange_rates with base: "EUR" and symbols set to the destination's 3-letter ISO-4217 currency code; skip for eurozone destinations.`,
        );
      }
    }

    const scopeParts = [`destination "${country}"`];
    if (departureCity !== undefined) {
      scopeParts.push(`German departure city "${departureCity}"`);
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

export const BUILT_IN_PROMPTS: readonly AnyBuiltInPromptDefinition[] = Object.freeze([
  morningBriefingPrompt,
  preTripCheckPrompt,
]);

export function createPromptAvailabilityContext(
  summary: RegistrationSummary,
): PromptAvailabilityContext {
  return {
    activePacks: new Set<PackName>(summary.activePacks),
    registeredTools: new Set<string>(summary.registeredTools),
  };
}

export function planBuiltInPrompts(summary: RegistrationSummary): BuiltInPromptRegistrationPlan {
  const ctx = createPromptAvailabilityContext(summary);
  const promptsToRegister: AnyBuiltInPromptDefinition[] = [];
  const promptNames: string[] = [];

  for (const prompt of BUILT_IN_PROMPTS) {
    const packsReady = prompt.requiredPacks.every((pack) => ctx.activePacks.has(pack));
    const toolsReady = prompt.requiredTools.every((tool) => ctx.registeredTools.has(tool));
    if (!packsReady || !toolsReady) {
      continue;
    }
    promptsToRegister.push(prompt);
    promptNames.push(prompt.name);
  }

  return {
    promptsToRegister,
    promptNames,
  };
}

export function registerBuiltInPrompts(server: McpServer, summary: RegistrationSummary): string[] {
  const plan = planBuiltInPrompts(summary);
  if (plan.promptsToRegister.length === 0) {
    return [];
  }

  const ctx = createPromptAvailabilityContext(summary);
  for (const prompt of plan.promptsToRegister) {
    server.registerPrompt(
      prompt.name,
      {
        title: prompt.title,
        description: prompt.description,
        argsSchema: prompt.argsSchema,
      },
      (args) => prompt.build(args as Record<string, unknown>, ctx),
    );
  }

  return plan.promptNames;
}
