import { DEFAULT_OPENROUTER_MODEL } from '@gui-bridge/shared';

/**
 * LLM model names used across the app.
 * Update these to switch models globally.
 */
export const MODELS = {
  /** Main model for schema generation and refinement — fast and cost-effective. */
  anthropic: 'claude-haiku-4-5-20251001',

  /** OpenAI fallback model — matches Haiku tier in speed/cost. */
  openai: 'gpt-4o-mini',

  /** OpenRouter default — overridable per user via config.openrouterModel. */
  openrouter: DEFAULT_OPENROUTER_MODEL,
} as const;

/**
 * Speech models for the voice assistant, all served through OpenRouter.
 * The conversation model itself is the user's OpenRouter model.
 */
export const VOICE_MODELS = {
  /** One audio-in, audio-out model: hears the person and answers in speech. */
  speechToSpeech: 'openai/gpt-audio-mini',
  speechVoice: 'alloy',
  /** Transcription (history, and the fallback chain). */
  speechToText: 'elevenlabs/scribe-v2',
  textToSpeech: 'elevenlabs/eleven-v4-turbo',
  voice: 'george',
} as const;

/** Token limits */
export const TOKEN_LIMITS = {
  /** Full schema generation / refinement. */
  schemaGeneration: 8192,
  /** Schema repair pass. */
  schemaRepair: 4096,
  /** Short diagnostic call (error classification). */
  diagnosis: 512,
  /** Command fix call. */
  commandFix: 1024,
} as const;
