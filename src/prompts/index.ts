import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RegistrationSummary } from "../core/registry.js";
import {
  planPrompts,
  registerPrompts,
  type BuiltInPromptDefinition,
  type BuiltInPromptRegistrationPlan,
} from "./registry.js";
import { morningBriefingPrompt, preTripCheckPrompt } from "./weather-travel.js";

export {
  MAX_PROMPT_TEXT_LENGTH,
  createOptionalBundeslandSchema,
  createOptionalCurrencySchema,
  createOptionalPromptTextSchema,
  createPromptTextSchema,
} from "./args.js";
export {
  buildUserPromptResult,
  createPromptRenderContext,
  definePrompt,
  planPrompts,
  registerPrompts,
  type BuiltInPromptConfig,
  type BuiltInPromptDefinition,
  type BuiltInPromptRegistrationPlan,
  type InferPromptArgs,
  type PromptArgsShape,
  type PromptRenderContext,
} from "./registry.js";
export { morningBriefingPrompt, preTripCheckPrompt } from "./weather-travel.js";

export const BUILT_IN_PROMPTS: readonly BuiltInPromptDefinition[] = Object.freeze([
  morningBriefingPrompt,
  preTripCheckPrompt,
]);

export function planBuiltInPrompts(summary: RegistrationSummary): BuiltInPromptRegistrationPlan {
  return planPrompts(BUILT_IN_PROMPTS, summary);
}

export function registerBuiltInPrompts(server: McpServer, summary: RegistrationSummary): string[] {
  return registerPrompts(server, BUILT_IN_PROMPTS, summary);
}
