import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RegistrationSummary } from "../core/registry.js";
import { invoiceCheckPrompt } from "./business.js";
import { parliamentBriefPrompt, roadTripCheckPrompt } from "./mobility-civic.js";
import {
  planPrompts,
  registerPrompts,
  type BuiltInPromptDefinition,
  type BuiltInPromptRegistrationPlan,
} from "./registry.js";
import { morningBriefingPrompt, preTripCheckPrompt } from "./weather-travel.js";

export {
  MAX_PROMPT_TEXT_LENGTH,
  createOptionalAmountSchema,
  createOptionalAutobahnenSchema,
  createOptionalBundeslandSchema,
  createOptionalCalendarDateSchema,
  createOptionalCurrencySchema,
  createOptionalPromptTextSchema,
  createPromptTextSchema,
  createVatIdSchema,
} from "./args.js";
export {
  KEYED_AVAILABILITY_NOTE_HEADING,
  buildUserPromptResult,
  createPromptRenderContext,
  definePrompt,
  planPrompts,
  registerPrompts,
  resolveKeyedToolSteps,
  type BuiltInPromptConfig,
  type BuiltInPromptDefinition,
  type BuiltInPromptRegistrationPlan,
  type InferPromptArgs,
  type OptionalKeyedToolStepSpec,
  type PromptArgsShape,
  type PromptRenderContext,
  type ResolvedKeyedToolSteps,
} from "./registry.js";
export { invoiceCheckPrompt } from "./business.js";
export { parliamentBriefPrompt, roadTripCheckPrompt } from "./mobility-civic.js";
export { morningBriefingPrompt, preTripCheckPrompt } from "./weather-travel.js";

export const BUILT_IN_PROMPTS: readonly BuiltInPromptDefinition[] = Object.freeze([
  morningBriefingPrompt,
  roadTripCheckPrompt,
  invoiceCheckPrompt,
  parliamentBriefPrompt,
  preTripCheckPrompt,
]);

export function planBuiltInPrompts(summary: RegistrationSummary): BuiltInPromptRegistrationPlan {
  return planPrompts(BUILT_IN_PROMPTS, summary);
}

export function registerBuiltInPrompts(server: McpServer, summary: RegistrationSummary): string[] {
  return registerPrompts(server, BUILT_IN_PROMPTS, summary);
}
