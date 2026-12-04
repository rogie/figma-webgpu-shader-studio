import { GROK_CHAT_MODELS } from "./grokModels.mjs";
import { ANTHROPIC_CHAT_MODELS } from "./anthropicModels.mjs";
import { GEMINI_CHAT_MODELS } from "./geminiModels.mjs";
import { OPENAI_CHAT_MODELS } from "./openaiModels.mjs";

export type Provider = "openai" | "anthropic" | "gemini" | "grok";

export const PROVIDERS: Provider[] = [
  "openai",
  "anthropic",
  "gemini",
  "grok",
];

export function isProvider(value: string | undefined): value is Provider {
  return PROVIDERS.includes(value as Provider);
}

export type ModelOption = {
  provider: Provider;
  id: string;
  label: string;
};

/** Curated BYOK models. Provider catalogs are shared with the frontend. */
export const MODELS: ModelOption[] = [
  // OpenAI
  ...OPENAI_CHAT_MODELS.map(({ id, label }) => ({ provider: "openai" as const, id, label })),

  // Anthropic
  ...ANTHROPIC_CHAT_MODELS.map(({ id, label }) => ({ provider: "anthropic" as const, id, label })),

  // Gemini
  ...GEMINI_CHAT_MODELS.map(({ id, label }) => ({ provider: "gemini" as const, id, label })),

  // Grok (xAI)
  ...GROK_CHAT_MODELS.map(({ id, label }) => ({ provider: "grok" as const, id, label })),
];

export function isAllowedModel(provider: string, model: string): boolean {
  return MODELS.some((entry) => entry.provider === provider && entry.id === model);
}
