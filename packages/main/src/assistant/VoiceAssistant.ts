import type { AppLanguage } from '@gui-bridge/shared';
import { randomUUID } from 'crypto';
import type { AssistantPlan, AssistantPlanAction, AssistantPlanOffer, AssistantPlanResponse, AssistantRoute, AssistantTurnRequest, AssistantTurnResponse } from '@gui-bridge/shared';
import { VOICE_MODELS } from '../analyzer/models.js';
import { decisionReplyFor, withLanguage, ASSISTANT_SYSTEM_PROMPT, BUILD_SYSTEM_PROMPT, NOTHING_HEARD, NOTHING_HEARD_AGAIN, PLAN_EXTRACTION_PROMPT, SPEECH_SYSTEM_PROMPT, TASK_SYSTEM_PROMPT } from './prompt.js';
import type { TaskAttachment } from './TaskFiles.js';

const API = 'https://openrouter.ai/api/v1';
const REQUEST_TIMEOUT_MS = 45_000;
/** Making a whole page takes far longer than a spoken reply. */
const BUILD_TIMEOUT_MS = 240_000;
const BUILD_MAX_TOKENS = 24_000;
const TASK_TIMEOUT_MS = 180_000;
const TASK_MAX_TOKENS = 8_000;
/** The longest answer to an "assistant" task that is kept. */
export const MAX_TASK_ANSWER_CHARS = 40_000;

export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT_CHARS = 500;
const MAX_TURNS = 30;
const MAX_SAY_CHARS = 600;
const MAX_PLAN_TEXT = 240;
const SESSION_IDLE_MS = 30 * 60_000;

type FetchLike = typeof fetch;
interface Message { role: 'user' | 'assistant'; content: string }
interface ProposedPlan {
  offer: AssistantPlanOffer;
  transcript: string;
}
interface Session {
  history: Message[];
  lastUsed: number;
  proposedPlan?: ProposedPlan;
  revision: number;
  turning?: boolean;
  misses: number;
  /** "speech": one audio-in/audio-out model. "pipeline": speech-to-text → chat → text-to-speech. */
  mode: 'speech' | 'pipeline';
  /** Transcription of the latest spoken turn, still being filled into the history. */
  pending?: Promise<void>;
  /** Plan analysis of the latest turn, still running. */
  analysis?: Promise<AssistantPlanResponse>;
  latest?: AssistantPlanResponse;
}

/** Audio formats the speech model accepts as input. */
const SPEECH_INPUT_FORMATS = new Set(['wav', 'mp3']);
/** The speech model streams raw 16-bit mono PCM at this rate. */
const PCM_SAMPLE_RATE = 24_000;
const MAX_REPLY_AUDIO_BYTES = 24 * 1024 * 1024;

/** Put a WAV header on raw 16-bit mono PCM so it can be decoded and played. */
export function wrapPcm16AsWav(pcm: Buffer, sampleRate = PCM_SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Read a streamed speech reply: server-sent events whose deltas carry base64
 * PCM audio and the transcript of what is being said.
 */
export async function readAudioStream(response: Response): Promise<{ transcript: string; pcm: Buffer; audioTranscript?: string }> {
  if (!response.body) throw new Error('The voice service sent an empty reply.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const audio: Buffer[] = [];
  let audioBytes = 0;
  let pendingBase64 = '';
  let transcript = '';
  let text = '';
  let buffer = '';

  const handle = (line: string): boolean => {
    if (!line.startsWith('data:')) return false;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return true;
    let chunk: { error?: { message?: string }; choices?: Array<{ delta?: { content?: unknown; audio?: { data?: unknown; transcript?: unknown } } }> };
    try { chunk = JSON.parse(data); } catch { return false; }
    if (chunk.error) throw new Error(`The voice service returned an error: ${String(chunk.error.message ?? 'unknown').slice(0, 200)}`);
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return false;
    if (typeof delta.content === 'string') text += delta.content;
    if (typeof delta.audio?.transcript === 'string') transcript += delta.audio.transcript;
    if (typeof delta.audio?.data === 'string') {
      // Chunks are not guaranteed to split on 4-character base64 boundaries.
      pendingBase64 += delta.audio.data;
      const usable = pendingBase64.length - (pendingBase64.length % 4);
      const bytes = Buffer.from(pendingBase64.slice(0, usable), 'base64');
      pendingBase64 = pendingBase64.slice(usable);
      audioBytes += bytes.length;
      if (audioBytes > MAX_REPLY_AUDIO_BYTES) throw new Error('The spoken reply was too long.');
      audio.push(bytes);
    }
    return false;
  };

  let done = false;
  while (!done) {
    const part = await reader.read();
    if (part.done) break;
    buffer += decoder.decode(part.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (handle(line.trimEnd())) { done = true; break; }
    }
  }
  if (!done && buffer) handle(buffer.trimEnd());
  if (done) await reader.cancel().catch(() => {});
  if (pendingBase64) audio.push(Buffer.from(pendingBase64, 'base64'));
  return { transcript: transcript || text, pcm: Buffer.concat(audio), ...(transcript && { audioTranscript: transcript }) };
}

const AUDIO_FORMATS: Array<[RegExp, string]> = [
  [/^audio\/webm\b/, 'webm'],
  [/^audio\/mp4\b/, 'm4a'],
  [/^audio\/ogg\b/, 'ogg'],
  [/^audio\/wav\b|^audio\/x-wav\b/, 'wav'],
];

/** Validated input for one turn. Everything from the renderer passes through here. */
export interface TurnInput { sessionId?: string; shownPlanId?: string; audio?: { data: Buffer; format: string }; text?: string }

export function isAssistantId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

/**
 * Validate a renderer-supplied turn request. Throws a readable error on
 * anything malformed, oversized, or of an unexpected type.
 */
export function parseTurnRequest(request: unknown): TurnInput {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Invalid voice request.');
  const req = request as AssistantTurnRequest;
  const input: TurnInput = {};

  if (req.sessionId !== undefined) {
    if (!isAssistantId(req.sessionId)) throw new Error('Invalid voice session.');
    input.sessionId = req.sessionId;
  }
  if (req.shownPlanId !== undefined) {
    if (!input.sessionId || !isAssistantId(req.shownPlanId)) throw new Error('Invalid plan.');
    input.shownPlanId = req.shownPlanId;
  }
  if (req.audio !== undefined) {
    if (!(req.audio instanceof Uint8Array)) throw new Error('Invalid recording.');
    if (req.audio.byteLength === 0) throw new Error('The recording was empty.');
    if (req.audio.byteLength > MAX_AUDIO_BYTES) throw new Error('That was too long to process. Try a shorter sentence.');
    const mimeType = typeof req.mimeType === 'string' ? req.mimeType.toLowerCase() : '';
    const format = AUDIO_FORMATS.find(([pattern]) => pattern.test(mimeType))?.[1];
    if (!format) throw new Error('Unsupported recording format.');
    input.audio = { data: Buffer.from(req.audio.buffer, req.audio.byteOffset, req.audio.byteLength), format };
  }
  if (req.text !== undefined) {
    if (typeof req.text !== 'string') throw new Error('Invalid message.');
    const text = req.text.trim();
    if (text.length > MAX_TEXT_CHARS) throw new Error('That message is too long.');
    if (text) input.text = text;
  }
  if (input.audio && input.text) throw new Error('Send either a recording or a message, not both.');
  return input;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // Strip control characters and markdown emphasis; the text is shown and spoken.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function transcriptOf(history: Message[]): string {
  return history.map((message) => `${message.role === 'user' ? 'Person' : 'Assistant'}: ${message.content}`).join('\n');
}

function samePlan(a: AssistantPlan, b: AssistantPlan): boolean {
  return a.title === b.title && a.summary === b.summary && a.route === b.route && a.searchQuery === b.searchQuery && a.needsFiles === b.needsFiles
    && a.steps.length === b.steps.length && a.steps.every((step, index) => step === b.steps[index]);
}

function shownPlanMessage(plan: ProposedPlan | undefined): Message[] {
  if (!plan) return [];
  const { title, summary, route, steps, needsFiles, searchQuery } = plan.offer;
  return [{
    role: 'assistant',
    content: `Plan shown on an earlier turn: ${JSON.stringify({ title, summary, route, steps, needsFiles, searchQuery })}\nIf the person clearly agreed to this exact plan in the latest turn, copy it verbatim with "confirmed": true. If they changed any detail, propose the revised plan for approval.`,
  }];
}

function shortDecision(heard: string): { accepted: boolean; language?: AppLanguage } | undefined {
  const answer = heard.trim().toLowerCase().replace(/\s+/gu, ' ').replace(/^[¿¡]+|[.!?。！？]+$/gu, '').trim();
  if (/^(ja|jawohl|ja,? bitte)$/.test(answer)) return { accepted: true, language: 'de' };
  if (/^(nein|nö|nee|nein,? danke)$/.test(answer)) return { accepted: false, language: 'de' };
  if (/^(yes|yeah|yep|yes,? please|go ahead)$/.test(answer)) return { accepted: true, language: 'en' };
  if (/^(no|nope|no,? thanks)$/.test(answer)) return { accepted: false, language: 'en' };
  return undefined;
}

const ROUTES: AssistantRoute[] = ['tool', 'assistant', 'build', 'unsupported'];

/** Pull the "say" string out of JSON that is cut off or otherwise invalid. */
function salvageSay(raw: string): string {
  const match = /"say"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(raw);
  if (!match) return '';
  try { return cleanText(JSON.parse(match[1]), MAX_SAY_CHARS); } catch { return ''; }
}

/**
 * Parse the model's reply. Model output is untrusted: only known fields are
 * kept, every string is bounded and cleaned, and anything that does not fit
 * the shape is dropped rather than passed on.
 */
export function parseAssistantReply(raw: string): { say: string; plan?: AssistantPlan; confirmed?: boolean } {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  let parsed: unknown;
  if (start !== -1 && end > start) {
    try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { parsed = undefined; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    // Broken or cut-off JSON must never be shown or read aloud as-is: keep
    // only the spoken sentence if it can be recovered, otherwise nothing.
    if (/[{}]|"say"\s*:/.test(raw)) return { say: salvageSay(raw) };
    // Plain prose: treat the whole reply as speech so the conversation continues.
    return { say: cleanText(raw, MAX_SAY_CHARS) };
  }

  const record = parsed as Record<string, unknown>;
  const say = cleanText(record.say, MAX_SAY_CHARS);
  const plan = parsePlan(record.plan);
  if (!plan) return { say };
  return { say: say || plan.summary, plan, confirmed: record.confirmed === true };
}

/** Validate a model-supplied plan: known fields only, bounded, cleaned. */
function parsePlan(value: unknown): AssistantPlan | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const p = value as Record<string, unknown>;
  const route = ROUTES.find((candidate) => candidate === p.route);
  const summary = cleanText(p.summary, MAX_PLAN_TEXT);
  const steps = Array.isArray(p.steps)
    ? p.steps.map((step) => cleanText(step, MAX_PLAN_TEXT)).filter(Boolean).slice(0, 4)
    : [];
  if (!route || !summary) return undefined;

  const plan: AssistantPlan = { summary, route, steps, needsFiles: p.needsFiles === true };
  const title = cleanText(p.title, 64);
  if (title) plan.title = title;
  if (route === 'tool') {
    const searchQuery = cleanText(p.searchQuery, 120);
    plan.searchQuery = searchQuery || summary.slice(0, 120);
  }
  return plan;
}

/** Parse the plan-extraction model's reply (speech mode). Untrusted, like any model output. */
export function parsePlanAnalysis(raw: string): { plan?: AssistantPlan; confirmed: boolean } {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return { confirmed: false };
  try {
    const record = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const plan = parsePlan(record?.plan);
    return { plan, confirmed: !!plan && record.confirmed === true };
  } catch {
    return { confirmed: false };
  }
}

/** A failure worth one automatic retry. */
class TransientError extends Error {}

export interface VoiceAssistantOptions {
  apiKey: string;
  chatModel: string;
  fetcher?: FetchLike;
  now?: () => number;
  /** The language CLUI is set to; read at each call so a change applies at once. */
  language?: () => AppLanguage;
}

/**
 * One spoken conversation at a time: speech-to-text, the chat model, and
 * text-to-speech, all through OpenRouter. History lives here, in the main
 * process, so the renderer cannot rewrite what was said.
 */
export class VoiceAssistant {
  private readonly sessions = new Map<string, Session>();
  private readonly fetcher: FetchLike;
  private readonly now: () => number;

  constructor(private readonly options: VoiceAssistantOptions) {
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private language(): AppLanguage {
    return this.options.language?.() ?? 'en';
  }

  end(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  async turn(input: TurnInput): Promise<AssistantTurnResponse> {
    this.dropIdleSessions();

    if (!input.sessionId) {
      // A new conversation replaces any earlier one.
      this.sessions.clear();
      const sessionId = randomUUID();
      this.sessions.set(sessionId, { history: [], lastUsed: this.now(), revision: 0, misses: 0, mode: 'speech' });
      return { ok: true, sessionId };
    }

    const session = this.sessions.get(input.sessionId);
    if (!session) return { ok: false, error: 'That conversation has ended. Start a new one.' };
    session.lastUsed = this.now();
    if (session.history.length >= MAX_TURNS * 2) {
      return { ok: false, error: 'This conversation got very long. Start a new one.' };
    }
    if (session.turning) return { ok: false, error: 'The assistant is still answering. Please try again.' };
    const revision = ++session.revision;
    if (session.analysis) session.proposedPlan = undefined;
    const shownPlan = session.proposedPlan?.offer.id === input.shownPlanId ? session.proposedPlan : undefined;
    session.latest = undefined;
    session.analysis = undefined;
    session.turning = true;
    try {
      return await this.respond(input, input.sessionId, session, revision, shownPlan);
    } finally {
      session.turning = false;
    }
  }

  private async respond(input: TurnInput, sessionId: string, session: Session, revision: number, shownPlan: ProposedPlan | undefined): Promise<AssistantTurnResponse> {
    if (!shownPlan && input.audio && session.mode === 'speech' && SPEECH_INPUT_FORMATS.has(input.audio.format)) {
      try {
        return await this.converse(sessionId, session, input.audio, revision);
      } catch (error) {
        // A bad key or empty balance will not improve by switching approach.
        if (error instanceof Error && /key was rejected|credits have run out/.test(error.message)) throw error;
        // Fallback for the rest of this conversation: transcribe, think, speak.
        session.mode = 'pipeline';
      }
    }

    // Make sure the previous spoken turn is in the history before continuing.
    await session.pending;
    const heard = input.audio ? await this.transcribe(input.audio.data, input.audio.format) : (input.text ?? '');
    let said = heard;
    if (!heard) {
      // Error ladder: stay quiet on a single miss (often just room noise),
      // re-prompt with examples on the second, offer typing on the fourth.
      session.misses += 1;
      if (session.misses !== 2 && session.misses !== 4) {
        const plan = session.proposedPlan?.offer;
        return { ok: true, sessionId, heard: '', ...(plan && { plan }) };
      }
      said = session.misses === 2 ? NOTHING_HEARD : NOTHING_HEARD_AGAIN;
    } else {
      session.misses = 0;
    }

    const person: Message = { role: 'user', content: said };
    const history = [...session.history, person];
    const messages = [...session.history, ...shownPlanMessage(shownPlan), person];
    const decision = shownPlan && shortDecision(heard);
    const reply = decision
      ? {
          say: decisionReplyFor(decision.language ?? this.language(), decision.accepted),
          plan: decision.accepted ? shownPlan?.offer : undefined,
          confirmed: decision.accepted,
        }
      : await this.replyTo(messages);
    if (!reply.say) return { ok: false, sessionId, heard, error: 'I lost my train of thought. Could you say that again?' };

    const speech = await this.speakSafely(reply.say);
    if (this.sessions.get(sessionId) !== session) return { ok: false, error: 'That conversation has ended. Start a new one.' };
    session.history = [...history, { role: 'assistant', content: reply.say }];
    session.latest = heard ? this.acceptPlan(session, shownPlan, reply, heard) : { heard, plan: session.proposedPlan?.offer };
    return { ok: true, sessionId, say: reply.say, speech, ...session.latest };
  }

  private acceptPlan(session: Session, shown: ProposedPlan | undefined, reply: { plan?: AssistantPlan; confirmed?: boolean }, heard: string): AssistantPlanResponse {
    const confirmed = !!reply.plan && !!shown && !!reply.confirmed && samePlan(shown.offer, reply.plan);
    if (confirmed) {
      session.proposedPlan = shown;
    } else {
      session.proposedPlan = reply.plan
        ? { offer: { ...reply.plan, id: randomUUID() }, transcript: transcriptOf(session.history) }
        : undefined;
    }
    return { heard, plan: session.proposedPlan?.offer, confirmed: confirmed || undefined };
  }

  /**
   * Write the page for a "build" plan. Only a plan this conversation already
   * showed the person can be built, and the description comes from the
   * main-owned history, never from the renderer. Returns raw model output:
   * the caller must pass it through prepareCreationPage before keeping it.
   */
  async build(action: AssistantPlanAction, signal?: AbortSignal): Promise<{ title: string; raw: string }> {
    const { offer: plan, transcript } = this.requirePlan(action, 'build');
    const response = await this.post('/chat/completions', {
      model: this.options.chatModel,
      max_tokens: BUILD_MAX_TOKENS,
      messages: [
        { role: 'system', content: withLanguage(BUILD_SYSTEM_PROMPT, this.language()) },
        { role: 'user', content: `CONVERSATION\n${transcript}\n\nAGREED PLAN\n${plan.summary}\n${plan.steps.map((step) => `- ${step}`).join('\n')}` },
      ],
    }, BUILD_TIMEOUT_MS, signal);
    const result = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    signal?.throwIfAborted();
    this.requirePlan(action, 'build');
    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('Nothing was made. Please try again.');
    return { title: plan.title || plan.summary, raw: content };
  }

  requirePlan(action: AssistantPlanAction, route: 'build' | 'assistant'): ProposedPlan {
    this.dropIdleSessions();
    const session = this.sessions.get(action.sessionId);
    if (!session) throw new Error('That conversation has ended. Start a new one.');
    const plan = session.proposedPlan;
    if (!plan || plan.offer.route !== route) {
      throw new Error(route === 'build' ? 'There is nothing to make yet.' : 'There is nothing to do yet.');
    }
    if (session.turning || session.analysis || plan.offer.id !== action.planId) {
      throw new Error('That plan has changed. Check the latest plan and try again.');
    }
    session.lastUsed = this.now();
    return plan;
  }

  /**
   * Carry out an "assistant" plan this conversation already showed. The task
   * comes from the main-owned history and plan, never from the renderer; the
   * files are the ones the person picked in CLUI's own dialog. Returns the
   * model's answer as text, bounded in length.
   */
  async carryOut(action: AssistantPlanAction, files: TaskAttachment[], signal?: AbortSignal): Promise<{ title: string; answer: string }> {
    const { offer: plan, transcript } = this.requirePlan(action, 'assistant');
    const intro = `CONVERSATION\n${transcript}\n\nAGREED PLAN\n${plan.summary}\n${plan.steps.map((step) => `- ${step}`).join('\n')}`
      + (files.length > 0 ? `\n\nFILES THE PERSON CHOSE: ${files.map((file) => file.name).join(', ')}` : '');
    const parts: unknown[] = [{ type: 'text', text: intro }];
    for (const file of files) {
      if (file.kind === 'text') {
        parts.push({ type: 'text', text: `FILE "${file.name}"${file.truncated ? ' (only the beginning, it is long)' : ''}\n<<<\n${file.text}\n>>>` });
      } else if (file.kind === 'pdf') {
        parts.push({ type: 'file', file: { filename: file.name, file_data: file.dataUrl } });
      } else {
        parts.push({ type: 'text', text: `PICTURE "${file.name}":` });
        parts.push({ type: 'image_url', image_url: { url: file.dataUrl } });
      }
    }

    const response = await this.post('/chat/completions', {
      model: this.options.chatModel,
      max_tokens: TASK_MAX_TOKENS,
      messages: [
        { role: 'system', content: withLanguage(TASK_SYSTEM_PROMPT, this.language()) },
        { role: 'user', content: parts },
      ],
    }, TASK_TIMEOUT_MS, signal);
    const result = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    signal?.throwIfAborted();
    this.requirePlan(action, 'assistant');
    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('Nothing came back. Please try again.');
    // eslint-disable-next-line no-control-regex
    const answer = content.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, MAX_TASK_ANSWER_CHARS);
    return { title: plan.title || plan.summary, answer };
  }

  /** The plan for the latest turn; waits for the analysis in speech mode. */
  async plan(sessionId: string, revision?: number): Promise<AssistantPlanResponse> {
    const session = this.sessions.get(sessionId);
    if (!session || (revision !== undefined && revision !== session.revision)) return {};
    const expected = session.revision;
    const result = session.analysis ? await session.analysis : session.latest;
    if (this.sessions.get(sessionId) !== session || session.revision !== expected) return {};
    return result ?? {};
  }

  /**
   * Speech mode: one call hears the recording and answers in speech. The
   * transcript of the person's side and the plan are worked out afterwards,
   * while the reply is already playing.
   */
  private async converse(sessionId: string, session: Session, audio: { data: Buffer; format: string }, revision: number): Promise<AssistantTurnResponse> {
    await session.pending;
    const response = await this.post('/chat/completions', {
      model: VOICE_MODELS.speechToSpeech,
      modalities: ['text', 'audio'],
      audio: { voice: VOICE_MODELS.speechVoice, format: 'pcm16' },
      stream: true,
      messages: [
        { role: 'system', content: withLanguage(SPEECH_SYSTEM_PROMPT, this.language()) },
        ...session.history,
        { role: 'user', content: [{ type: 'input_audio', input_audio: { data: audio.data.toString('base64'), format: audio.format } }] },
      ],
    });
    const { transcript, pcm, audioTranscript } = await readAudioStream(response);
    const say = cleanText(transcript, MAX_SAY_CHARS);
    if (!say || pcm.length === 0) throw new Error('The voice service sent an empty reply.');
    const speech = say === audioTranscript ? new Uint8Array(wrapPcm16AsWav(pcm)) : await this.speakSafely(say);
    if (this.sessions.get(sessionId) !== session) return { ok: false, error: 'That conversation has ended. Start a new one.' };

    const personTurn: Message = { role: 'user', content: '(spoken; no transcript)' };
    const history: Message[] = [...session.history, personTurn, { role: 'assistant', content: say }];
    session.history = history;
    session.misses = 0;
    let heard = '';
    session.pending = this.transcribe(audio.data, audio.format)
      .then((text) => { if (text) { heard = text; personTurn.content = text; } })
      .catch(() => { /* the placeholder stays */ });

    const analysis: Promise<AssistantPlanResponse> = session.pending
      .then(() => this.analyse(history))
      .catch(() => ({ confirmed: false }))
      .then((result) => {
        if (this.sessions.get(sessionId) !== session || session.revision !== revision) return {};
        session.analysis = undefined;
        // Confirmation turns always use the transcribed input path.
        const reply = this.acceptPlan(session, undefined, result, heard);
        session.latest = reply;
        return reply;
      });
    session.analysis = analysis;

    return { ok: true, sessionId, say, analysisTurn: revision, speech };
  }

  /** Read the plan out of the conversation so far (speech mode). */
  private async analyse(history: Message[]): Promise<ReturnType<typeof parsePlanAnalysis>> {
    const raw = await this.complete([
      { role: 'system', content: withLanguage(PLAN_EXTRACTION_PROMPT, this.language()) },
      { role: 'user', content: transcriptOf(history) },
    ]);
    return parsePlanAnalysis(raw);
  }

  private dropIdleSessions(): void {
    for (const [id, session] of this.sessions) {
      if (this.now() - session.lastUsed > SESSION_IDLE_MS) this.sessions.delete(id);
    }
  }

  /** POST with one retry for transient failures (network, timeout, rate limit, server error). */
  private async post(path: string, body: unknown, timeoutMs = REQUEST_TIMEOUT_MS, signal?: AbortSignal): Promise<Response> {
    try {
      return await this.postOnce(path, body, timeoutMs, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof TransientError)) throw error;
      try {
        return await this.postOnce(path, body, timeoutMs, signal);
      } catch (retryError) {
        throw retryError instanceof TransientError ? new Error(retryError.message) : retryError;
      }
    }
  }

  private async postOnce(path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await this.request(path, body, timeoutMs, signal);
    } catch {
      signal?.throwIfAborted();
      throw new TransientError('Could not reach the voice service. Check your internet connection.');
    }
    if (response.status === 429 || response.status >= 500) {
      const detail = await response.text().catch(() => '');
      let message = detail.slice(0, 200);
      try { message = (JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? message; } catch { /* keep raw */ }
      throw new TransientError(`The voice service returned an error (${response.status}): ${message}`);
    }
    return this.checked(response);
  }

  private async request(path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    return this.fetcher(`${API}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'CLUI',
      },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  private async checked(response: Response): Promise<Response> {
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      let message = detail.slice(0, 200);
      try { message = (JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? message; } catch { /* keep raw */ }
      if (response.status === 401) throw new Error('The OpenRouter key was rejected. Check it in Settings.');
      if (response.status === 402) throw new Error('Your OpenRouter credits have run out.');
      throw new Error(`The voice service returned an error (${response.status}): ${message}`);
    }
    return response;
  }

  private async transcribe(audio: Buffer, format: string): Promise<string> {
    const response = await this.post('/audio/transcriptions', {
      model: VOICE_MODELS.speechToText,
      input_audio: { data: audio.toString('base64'), format },
    });
    const result = await response.json() as { text?: unknown };
    return cleanText(result.text, MAX_TEXT_CHARS * 4);
  }

  private async replyTo(messages: Message[]): Promise<ReturnType<typeof parseAssistantReply>> {
    const reply = parseAssistantReply(await this.think(messages));
    return reply.say ? reply : parseAssistantReply(await this.think(messages));
  }

  private think(history: Message[]): Promise<string> {
    return this.complete([{ role: 'system', content: withLanguage(ASSISTANT_SYSTEM_PROMPT, this.language()) }, ...history]);
  }

  /** One JSON-mode completion from the user's chat model. */
  private async complete(messages: Array<{ role: string; content: string }>): Promise<string> {
    const body = {
      model: this.options.chatModel,
      // Generous: reasoning models spend part of this before the visible reply.
      max_tokens: 2000,
      messages,
    };
    let response: Response;
    try {
      response = await this.post('/chat/completions', { ...body, response_format: { type: 'json_object' } });
    } catch (error) {
      // Some models reject response_format; the prompt alone still asks for JSON.
      if (!(error instanceof Error) || !/\(400\)/.test(error.message)) throw error;
      response = await this.post('/chat/completions', body);
    }
    const result = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('The assistant did not answer. Please try again.');
    return content;
  }

  /** Speech is a nicety: if it fails, the reply still arrives as text. */
  private async speakSafely(text: string): Promise<Uint8Array | undefined> {
    try {
      const response = await this.post('/audio/speech', {
        model: VOICE_MODELS.textToSpeech,
        input: text,
        voice: VOICE_MODELS.voice,
        response_format: 'mp3',
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.byteLength > 0 ? bytes : undefined;
    } catch {
      return undefined;
    }
  }
}
