/**
 * Voice assistant: a spoken, non-technical conversation that ends in a plan.
 * The conversation itself (history, prompts, API key) is owned by the main
 * process; the renderer only sends microphone audio and plays the reply.
 */

/** How CLUI intends to handle the request. */
export type AssistantRoute =
  /** An existing tool can do it — hand off to find-and-install. */
  | 'tool'
  /** The AI model handles it directly (reading, checking, writing). */
  | 'assistant'
  /** Something new has to be made for them (a small app, game, or custom screen). */
  | 'build'
  /** Outside what the app can do today. */
  | 'unsupported';

export interface AssistantPlan {
  /** One plain-language sentence describing what will happen. */
  summary: string;
  route: AssistantRoute;
  /** Two to four short plain-language steps. */
  steps: string[];
  /** Task description for the tool search (route "tool" only). */
  searchQuery?: string;
  /** The user will need to hand over files for this. */
  needsFiles: boolean;
}

export interface AssistantTurnRequest {
  /** Omit to start a new conversation (returns the greeting). */
  sessionId?: string;
  /** Recorded utterance. */
  audio?: Uint8Array;
  /** MIME type of `audio`, e.g. "audio/webm". */
  mimeType?: string;
  /** Typed input, used instead of `audio`. */
  text?: string;
}

export interface AssistantTurnResponse {
  ok: boolean;
  sessionId?: string;
  /** What the user was understood to say. Empty when nothing was heard. */
  heard?: string;
  /** The assistant's reply, as text. */
  say?: string;
  /** The reply as audio (WAV or MP3). Absent when speech could not be produced. */
  speech?: Uint8Array;
  plan?: AssistantPlan;
  /** The person agreed, out loud or in text, to a plan they were already shown. */
  confirmed?: boolean;
  error?: string;
  /** No OpenRouter key is configured. */
  needsKey?: boolean;
}

/** The plan read from the conversation so far, once it has been worked out. */
export interface AssistantPlanResponse {
  plan?: AssistantPlan;
  confirmed?: boolean;
}

/** Something CLUI made for the person and kept. */
export interface Creation {
  id: string;
  title: string;
  /** ISO timestamp. */
  createdAt: string;
}

export interface AssistantBuildResponse {
  ok: boolean;
  creation?: Creation;
  error?: string;
}

/** Result of carrying out an agreed "assistant" plan. */
export interface AssistantDoResponse {
  ok: boolean;
  /** The answer, kept as a page under "Made for you". */
  creation?: Creation;
  /** The answer as plain text, to show on screen. */
  answer?: string;
  /** The person closed the file dialog without choosing. */
  canceled?: boolean;
  error?: string;
}

export interface CreationsAPI {
  list: () => Promise<Creation[]>;
  open: (req: { id: string }) => Promise<{ ok: boolean; error?: string }>;
  showInFolder: (req: { id: string }) => Promise<{ ok: boolean; error?: string }>;
  /** Moves the item to the Trash. */
  remove: (req: { id: string }) => Promise<{ ok: boolean; error?: string }>;
  rename: (req: { id: string; title: string }) => Promise<{ ok: boolean; error?: string; creation?: Creation }>;
  /** Show the page inside the CLUI window, in a sandboxed view at these bounds (CSS pixels). */
  attach: (req: { id: string; bounds: CreationViewBounds }) => Promise<{ ok: boolean; error?: string }>;
  updateBounds: (req: { id: string; bounds: CreationViewBounds }) => Promise<{ ok: boolean }>;
  detach: (req: { id: string }) => Promise<void>;
}

export interface CreationViewBounds { x: number; y: number; width: number; height: number }

export interface AssistantAPI {
  turn: (req: AssistantTurnRequest) => Promise<AssistantTurnResponse>;
  /** Resolves when the latest turn has been analysed for a plan. */
  plan: (req: { sessionId: string }) => Promise<AssistantPlanResponse>;
  /** Make the thing described by a "build" plan the person was shown. */
  build: (req: { sessionId: string }) => Promise<AssistantBuildResponse>;
  /**
   * Carry out an agreed "assistant" plan (read, check, explain, write). When
   * the plan needs files, CLUI asks for them in its own open dialog.
   */
  do: (req: { sessionId: string }) => Promise<AssistantDoResponse>;
  end: (req: { sessionId: string }) => Promise<void>;
}
