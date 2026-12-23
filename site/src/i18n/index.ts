import { DE_CONTENT } from "./de";
import { EN_CONTENT } from "./en";
import type { Locale, LocaleContent } from "./types";

export const MESSAGES: Record<Locale, LocaleContent> = {
  en: EN_CONTENT,
  de: DE_CONTENT,
};

export type { KeyedToolRow, Locale, LocaleContent, PackSummary, SamplePrompt } from "./types";
