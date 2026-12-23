import {
  createOptionalAutobahnenSchema,
  createOptionalCalendarDateSchema,
  createOptionalPromptTextSchema,
  createPromptTextSchema,
} from "./args.js";
import {
  buildKeyedAvailabilityNoteLines,
  buildUserPromptResult,
  definePrompt,
  type OptionalKeyedToolSpec,
} from "./registry.js";

const ROAD_TRIP_KEYED_SPECS: readonly OptionalKeyedToolSpec[] = [
  {
    tool: "de_fuel_prices",
    summary: "live German fuel station prices via Tankerkönig",
  },
];

const PARLIAMENT_KEYED_SPECS: readonly OptionalKeyedToolSpec[] = [
  {
    tool: "de_bundestag_bills",
    summary: "official Bundestag DIP legislative proceedings and parliamentary papers",
  },
  {
    tool: "de_lobbyregister",
    summary: "Bundestag Lobbyregister lobbying disclosures and expenditure ranges",
  },
];

export const roadTripCheckPrompt = definePrompt({
  name: "de_road_trip_check",
  title: "German Road Trip Check",
  description:
    "Pre-drive German route check combining live Autobahn disruptions, route weather and warnings, school vacation traffic risk, and (when unlocked) live fuel prices.",
  requiredPacks: ["mobility"],
  requiredTools: ["de_autobahn_status"],
  argsSchema: {
    origin: createPromptTextSchema(
      "origin",
      "German starting city or region (e.g. 'München', 'Hamburg').",
    ),
    destination: createPromptTextSchema(
      "destination",
      "German destination city or region (e.g. 'Berlin', 'Frankfurt').",
    ),
    autobahnen: createOptionalAutobahnenSchema(
      "Optional comma-separated German Autobahn road IDs along the route (e.g. 'A9, A7' or 'A3').",
    ),
    date: createOptionalCalendarDateSchema(
      "Optional travel date in YYYY-MM-DD format (e.g. '2026-07-15').",
    ),
  },
  build({ origin, destination, autobahnen, date }, ctx) {
    const originLiteral = JSON.stringify(origin);
    const destinationLiteral = JSON.stringify(destination);
    const corridorList = autobahnen !== undefined ? autobahnen.join(", ") : undefined;

    const descriptionParts = [`Road trip check from ${origin} to ${destination}`];
    if (corridorList !== undefined) {
      descriptionParts.push(`via ${corridorList}`);
    }
    if (date !== undefined) {
      descriptionParts.push(`on ${date}`);
    }
    const description = descriptionParts.join(" ");

    const steps: string[] = [];

    if (autobahnen !== undefined) {
      const roadLiterals = autobahnen.map((road) => JSON.stringify(road)).join(", ");
      steps.push(
        `Autobahn disruptions: Call de_autobahn_status for each specified corridor (${roadLiterals}) with services: ["closure", "warning", "roadworks"] and a compact limitPerService to check live closures, warnings, and roadworks.`,
      );
    } else {
      steps.push(
        `Autobahn disruptions: Identify the primary German Autobahn corridors connecting ${originLiteral} and ${destinationLiteral} (call de_autobahn_status without roadId first if you need to confirm available road IDs), then call de_autobahn_status with services: ["closure", "warning", "roadworks"] and a compact limitPerService for those corridors.`,
      );
    }

    if (ctx.registeredTools.has("de_weather")) {
      steps.push(
        date !== undefined
          ? `Route weather & DWD alerts: Call de_weather for ${originLiteral} and ${destinationLiteral} (with date: "${date}" and includeAlerts: true) to check travel-day conditions and active DWD weather alerts.`
          : `Route weather & DWD alerts: Call de_weather for ${originLiteral} and ${destinationLiteral} (with includeAlerts: true) to check current conditions, forecast, and active DWD weather alerts.`,
      );
    }

    if (ctx.registeredTools.has("de_official_warnings")) {
      steps.push(
        `Official civil protection warnings: Call de_official_warnings (e.g. querying ${originLiteral} and ${destinationLiteral} with a compact limit) to surface active NINA alerts affecting the route.`,
      );
    }

    if (ctx.registeredTools.has("de_school_holidays")) {
      steps.push(
        date !== undefined
          ? `School holiday congestion risk: Call de_school_holidays for the German federal states crossed between ${originLiteral} and ${destinationLiteral} (with startDate: "${date}" and endDate: "${date}") to flag overlapping vacation travel peaks.`
          : `School holiday congestion risk: Call de_school_holidays for the German federal states crossed between ${originLiteral} and ${destinationLiteral} to check whether active or imminent school vacations increase highway congestion risk.`,
      );
    }

    if (ctx.registeredTools.has("de_fuel_prices")) {
      steps.push(
        `Live fuel prices: Call de_fuel_prices for ${originLiteral} and/or ${destinationLiteral} (e.g. openOnly: true with a compact limit) to compare cheapest open gas stations along the trip.`,
      );
    }

    const scopeParts = [`from ${originLiteral} to ${destinationLiteral}`];
    if (corridorList !== undefined) {
      scopeParts.push(`along ${corridorList}`);
    }
    if (date !== undefined) {
      scopeParts.push(`for travel date ${date}`);
    }

    const lines = [
      `Prepare a pre-drive German road trip check ${scopeParts.join(" ")}.`,
      "",
      "Follow these workflow steps using only the registered tools below:",
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      "",
      "Guidelines:",
      "- Keep tool calls compact and targeted to key corridors and route endpoints.",
      "- Lead with blocking closures and severe disruptions before summarizing roadworks and route conditions.",
      "- Cite { source, retrievedAt } attribution from every tool output included in the summary.",
      ...buildKeyedAvailabilityNoteLines(ctx, ROAD_TRIP_KEYED_SPECS),
    ];

    return buildUserPromptResult(description, lines);
  },
});

export const parliamentBriefPrompt = definePrompt({
  name: "de_parliament_brief",
  title: "German Parliamentary & Policy Brief",
  description:
    "German parliamentary and policy briefing combining Abgeordnetenwatch roll-call votes and Tagesschau reporting, enriched (when unlocked) with Bundestag DIP legislation and Lobbyregister disclosures.",
  requiredPacks: ["civic"],
  requiredTools: ["de_politicians_votes", "de_news"],
  argsSchema: {
    topic: createPromptTextSchema(
      "topic",
      "Policy topic, legislative subject, or keyword (e.g. 'Klimaschutz', 'Schuldenbremse', 'KI').",
    ),
    politician: createOptionalPromptTextSchema(
      "politician",
      "Optional German politician name to look up mandate and individual voting record on matching polls.",
    ),
  },
  build({ topic, politician }, ctx) {
    const topicLiteral = JSON.stringify(topic);
    const politicianLiteral = politician !== undefined ? JSON.stringify(politician) : undefined;
    const description =
      politician !== undefined
        ? `Parliamentary & policy brief on ${topic} (focus: ${politician})`
        : `Parliamentary & policy brief on ${topic}`;

    const steps: string[] = [
      `Roll-call votes (Abgeordnetenwatch): Call de_politicians_votes with resource: "polls", query: ${topicLiteral}, and a compact limit (e.g. 5) to identify relevant parliamentary polls, then fetch pollId details only for the top matching polls to respect Abgeordnetenwatch fair-use rate limits.`,
    ];

    if (politicianLiteral !== undefined) {
      steps.push(
        `Politician mandate & voting record: Call de_politicians_votes with resource: "politicians", query: ${politicianLiteral}, and a compact limit to resolve their politicianId, inspect their profile/mandates (resource: "politicians", politicianId), and look up their individual votes on the matching polls (combining politicianId and pollId).`,
      );
    }

    steps.push(
      `Recent reporting (ARD Tagesschau): Make a single compact de_news call with mode: "search", query: ${topicLiteral}, and a small limit (e.g. 5) to capture recent public-broadcaster coverage while respecting Tagesschau fair-use rate limits.`,
    );

    if (ctx.registeredTools.has("de_bundestag_bills")) {
      steps.push(
        `Bundestag legislation (DIP): Call de_bundestag_bills with entity: "vorgang", query: ${topicLiteral}, and a compact limit (e.g. 5) to review official legislative proceedings, status, and initiators (and optionally entity: "drucksache" for key parliamentary papers and PDF links).`,
      );
    }

    if (ctx.registeredTools.has("de_lobbyregister")) {
      steps.push(
        `Lobbying disclosures (Lobbyregister): Call de_lobbyregister with query: ${topicLiteral} and a compact limit (e.g. 5) to identify active registered organizations, fields of interest, and disclosed financial expenditure ranges.`,
      );
    }

    const intro =
      politicianLiteral !== undefined
        ? `Prepare a balanced German parliamentary and policy briefing on ${topicLiteral}, including the mandate and individual voting record of ${politicianLiteral}.`
        : `Prepare a balanced German parliamentary and policy briefing on ${topicLiteral}.`;

    const lines = [
      intro,
      "",
      "Follow these workflow steps using only the registered tools below:",
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      "",
      "Guidelines:",
      "- Keep calls compact and targeted to respect Tagesschau and Abgeordnetenwatch fair-use rate limits; avoid broad pagination sweeps.",
      "- Present a balanced, factual policy brief separating parliamentary voting records, journalistic coverage, and any official records checked.",
      "- Cite { source, retrievedAt } attribution from every tool output included in the briefing.",
      ...buildKeyedAvailabilityNoteLines(ctx, PARLIAMENT_KEYED_SPECS),
    ];

    return buildUserPromptResult(description, lines);
  },
});
