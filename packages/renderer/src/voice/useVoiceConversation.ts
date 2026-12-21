import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AssistantBuildResponse, AssistantDoResponse, AssistantPlanAction, AssistantPlanOffer, AssistantTurnResponse } from '@gui-bridge/shared';
import { UtteranceDetector, rms } from './UtteranceDetector.js';
import { recordingToWav } from './wav.js';
import { t } from '../i18n/index.js';

export type VoicePhase = 'idle' | 'starting' | 'listening' | 'thinking' | 'speaking';

export interface VoiceConversation {
  phase: VoicePhase;
  /** The assistant's latest sentence. */
  said: string;
  transcript: Array<{ turn: number; heard?: string; said?: string }>;
  /** Microphone loudness, 0–1, for the orb. */
  level: number;
  plan: AssistantPlanOffer | null;
  checkingPlan: boolean;
  /** The person agreed to the plan by voice. */
  confirmed: boolean;
  error: string | null;
  needsKey: boolean;
  start: () => Promise<void>;
  stop: () => void;
  /** Cut the assistant off mid-sentence and listen (same as talking over it). */
  interrupt: () => void;
  /**
   * Resolves once the reply being prepared or played has been heard to the
   * end, and keeps the microphone from reopening after it. Use before handing
   * over to the next screen, so the last sentence is never cut off.
   */
  finishSpeaking: () => Promise<void>;
  /** Stop listening and make what the agreed plan describes. Can be called again after a failure. */
  make: (planId: string) => Promise<AssistantBuildResponse>;
  /** Stop listening and carry out an agreed "assistant" plan. Can be called again after a failure. */
  doTask: (planId: string) => Promise<AssistantDoResponse>;
  cancel: () => Promise<void>;
  canApprove: (planId: string) => boolean;
}

const POLL_MS = 50;
/** Restart an idle recording so a long silence never becomes a huge upload. */
const MAX_IDLE_CAPTURE_MS = 30_000;

function pickMimeType(): string | undefined {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type));
}

/**
 * Hands-free voice conversation: listens, detects the end of each sentence
 * locally, sends the recording to the main process, and plays the spoken
 * reply. Talking over the assistant interrupts it.
 */
export function useVoiceConversation(): VoiceConversation {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [said, setSaid] = useState('');
  const [transcript, setTranscript] = useState<VoiceConversation['transcript']>([]);
  const [level, setLevel] = useState(0);
  const [plan, setPlan] = useState<AssistantPlanOffer | null>(null);
  const [checkingPlan, setCheckingPlan] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsKey, setNeedsKey] = useState(false);

  const phaseRef = useRef<VoicePhase>('idle');
  const sessionRef = useRef<string | null>(null);
  /** The conversation being built from; kept after the microphone stops so a failed attempt can be retried. */
  const actionRef = useRef<AssistantPlanAction | null>(null);
  const generatingRef = useRef(false);
  // Never apply a short answer to a plan that appeared during the answer.
  const planAtOnset = useRef<string | undefined>(undefined);
  const shownPlanRef = useRef<string | undefined>(undefined);
  const turnRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const captureStartRef = useRef(0);
  const playbackRef = useRef<AudioBufferSourceNode | null>(null);
  const playbackRevision = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Bumped on stop so late async results from an old conversation are ignored. */
  const runRef = useRef(0);
  const listenDetector = useRef(new UtteranceDetector({ threshold: 0.015, onsetMs: 50, minSpeechMs: 75 }));
  // Interrupting needs clearly louder, longer speech than normal listening, so
  // the assistant's own voice leaking into the microphone does not cut it off.
  // The detector's room-noise estimate keeps adapting while the assistant
  // talks, so it learns how loud the assistant's own voice leaks in.
  const interruptDetector = useRef(new UtteranceDetector({ threshold: 0.04, noiseMultiplier: 2.5, onsetMs: 150 }));
  /** After the current reply, stay quiet instead of listening again (handing over). */
  const holdRef = useRef(false);
  const speechWaitersRef = useRef<Array<() => void>>([]);

  useLayoutEffect(() => { shownPlanRef.current = plan?.id; }, [plan?.id]);

  const releaseSpeechWaiters = useCallback(() => {
    const waiters = speechWaitersRef.current;
    speechWaitersRef.current = [];
    waiters.forEach((resolve) => resolve());
  }, []);

  const enter = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const beginCapture = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const previous = recorderRef.current;
    if (previous && previous.state !== 'inactive') {
      previous.ondataavailable = null;
      previous.onstop = null;
      previous.stop();
    }
    chunksRef.current = [];
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data); };
    recorder.start();
    recorderRef.current = recorder;
    captureStartRef.current = performance.now();
  }, []);

  const finishCapture = useCallback((): Promise<Blob> => new Promise((resolve) => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      resolve(new Blob(chunksRef.current));
      return;
    }
    recorder.onstop = () => resolve(new Blob(chunksRef.current, { type: recorder.mimeType }));
    recorder.stop();
  }), []);

  const stopPlayback = useCallback(() => {
    playbackRevision.current += 1;
    releaseSpeechWaiters();
    if (speakTimerRef.current) { clearTimeout(speakTimerRef.current); speakTimerRef.current = null; }
    const source = playbackRef.current;
    playbackRef.current = null;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch { /* already stopped */ }
    }
  }, [releaseSpeechWaiters]);

  const listen = useCallback(() => {
    releaseSpeechWaiters();
    if (holdRef.current) return;
    listenDetector.current.reset();
    beginCapture();
    enter('listening');
  }, [beginCapture, enter, releaseSpeechWaiters]);

  const speak = useCallback(async (speech: Uint8Array | undefined, text: string, run: number) => {
    const revision = ++playbackRevision.current;
    const playing = () => run === runRef.current && revision === playbackRevision.current && phaseRef.current === 'speaking';
    interruptDetector.current.reset();
    beginCapture(); // keep recording so an interruption's first words are not lost
    enter('speaking');
    const done = () => {
      if (!playing()) return;
      playbackRef.current = null;
      if (holdRef.current) { releaseSpeechWaiters(); return; }
      listen();
    };
    const context = contextRef.current;
    if (speech && context) {
      try {
        const copy = speech.buffer.slice(speech.byteOffset, speech.byteOffset + speech.byteLength) as ArrayBuffer;
        const buffer = await context.decodeAudioData(copy);
        if (!playing()) return;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.onended = done;
        playbackRef.current = source;
        source.start();
        return;
      } catch {
        // Fall through: show the text for a moment instead.
      }
    }
    if (playing()) speakTimerRef.current = setTimeout(done, Math.max(1500, text.length * 55));
  }, [beginCapture, enter, listen, releaseSpeechWaiters]);

  const handleReply = useCallback(async (reply: AssistantTurnResponse, run: number, turn: number) => {
    if (run !== runRef.current || turn !== turnRef.current) return;
    if (reply.heard || reply.say) setTranscript((entries) => [...entries, { turn, heard: reply.heard, said: reply.say }]);
    if (!reply.ok) {
      setCheckingPlan(false);
      setPlan(null);
      setNeedsKey(!!reply.needsKey);
      setError(reply.error ?? t('assistant.voice.genericError'));
      if (reply.needsKey || !sessionRef.current) return;
      listen();
      return;
    }
    setError(null);
    if (reply.sessionId) sessionRef.current = reply.sessionId;
    if (!reply.say) {
      setCheckingPlan(false);
      setPlan(reply.plan ?? null);
      listen();
      return;
    }
    setSaid(reply.say);
    // The plan may still be being worked out while the reply plays.
    const sessionId = sessionRef.current;
    if (sessionId && reply.analysisTurn !== undefined) {
      void window.electronAPI.assistant.plan({ sessionId, turn: reply.analysisTurn }).then((result) => {
        if (run !== runRef.current || turn !== turnRef.current) return;
        if (result.heard) {
          setTranscript((entries) => entries.map((entry) => entry.turn === turn ? { ...entry, heard: result.heard } : entry));
        }
        setPlan(result.plan ?? null);
        setConfirmed(result.confirmed === true);
      }).catch(() => {
        if (run === runRef.current && turn === turnRef.current) setPlan(null);
      }).finally(() => {
        if (run === runRef.current && turn === turnRef.current) setCheckingPlan(false);
      });
    } else {
      setPlan(reply.plan ?? null);
      setConfirmed(reply.confirmed === true);
      setCheckingPlan(false);
    }
    await speak(reply.speech, reply.say, run);
  }, [listen, speak]);

  /** A soft tick: "got it, working on it" — covers the silence while thinking. */
  const acknowledge = useCallback(() => {
    const context = contextRef.current;
    if (!context) return;
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 660;
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.05, context.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.12);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.13);
    } catch {
      // A missing cue is harmless.
    }
  }, []);

  const sendUtterance = useCallback(async () => {
    const run = runRef.current;
    const turn = ++turnRef.current;
    const shownPlanId = planAtOnset.current === shownPlanRef.current ? planAtOnset.current : undefined;
    const sessionId = sessionRef.current;
    enter('thinking');
    setCheckingPlan(true);
    setConfirmed(false);
    const blob = await finishCapture();
    if (run !== runRef.current) return;
    if (blob.size === 0 || !sessionId) { setCheckingPlan(false); listen(); return; }
    acknowledge();
    // Speech models take WAV; fall back to the raw recording if it cannot be converted.
    const wav = contextRef.current ? await recordingToWav(blob, contextRef.current) : null;
    if (run !== runRef.current) return;
    const audio = wav ?? new Uint8Array(await blob.arrayBuffer());
    if (run !== runRef.current) return;
    const mimeType = wav ? 'audio/wav' : (blob.type || recorderRef.current?.mimeType || 'audio/webm');
    try {
      const reply = await window.electronAPI.assistant.turn({ sessionId, shownPlanId, audio, mimeType });
      await handleReply(reply, run, turn);
    } catch {
      if (run !== runRef.current) return;
      setError(t('assistant.voice.unreachable'));
      setCheckingPlan(false);
      setPlan(null);
      listen();
    }
  }, [acknowledge, enter, finishCapture, handleReply, listen]);

  const tick = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    const loudness = rms(samples);
    const now = performance.now();
    setLevel(loudness);

    if (phaseRef.current === 'listening') {
      if (!listenDetector.current.detectingSpeech) planAtOnset.current = shownPlanRef.current;
      const event = listenDetector.current.feed(loudness, now);
      if (event === 'utterance-end') void sendUtterance();
      else if (event === 'utterance-discard') beginCapture();
      else if (!listenDetector.current.detectingSpeech && now - captureStartRef.current > MAX_IDLE_CAPTURE_MS) beginCapture();
    } else if (phaseRef.current === 'speaking' && !holdRef.current) {
      const detector = interruptDetector.current;
      if (!detector.detectingSpeech) planAtOnset.current = shownPlanRef.current;
      if (detector.feed(loudness, now) === 'speech-start') {
        stopPlayback();
        listenDetector.current.beginSpeech(now, detector.startedAt ?? now);
        enter('listening');
      }
    }
  }, [beginCapture, enter, sendUtterance, stopPlayback]);

  const interrupt = useCallback(() => {
    if (phaseRef.current !== 'speaking') return;
    stopPlayback();
    listen();
  }, [listen, stopPlayback]);

  const finishSpeaking = useCallback((): Promise<void> => {
    holdRef.current = true;
    if (phaseRef.current !== 'speaking' && phaseRef.current !== 'thinking') return Promise.resolve();
    return new Promise<void>((resolve) => {
      // Never wait forever on a reply that does not come.
      const timer = setTimeout(resolve, 30_000);
      speechWaitersRef.current.push(() => { clearTimeout(timer); resolve(); });
    });
  }, []);

  const stopAudio = useCallback(() => {
    runRef.current += 1;
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    stopPlayback();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.stop();
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    analyserRef.current = null;
    void contextRef.current?.close().catch(() => {});
    contextRef.current = null;
    setLevel(0);
    enter('idle');
  }, [enter, stopPlayback]);

  const stop = useCallback(() => {
    stopAudio();
    const sessionId = sessionRef.current ?? actionRef.current?.sessionId;
    sessionRef.current = null;
    actionRef.current = null;
    shownPlanRef.current = undefined;
    generatingRef.current = false;
    setCheckingPlan(false);
    setConfirmed(false);
    setPlan(null);
    if (sessionId) void window.electronAPI.assistant.end({ sessionId }).catch(() => {});
  }, [stopAudio]);

  /**
   * Stop listening and hand the agreed plan to main. The session is detached
   * first so stopping the microphone does not end it, and is kept until the
   * call succeeds, so a failure can be tried again.
   */
  const handOver = useCallback(async <T extends { ok: boolean; error?: string }>(
    planId: string, call: (action: AssistantPlanAction) => Promise<T>,
  ): Promise<T | { ok: false; error?: string; canceled?: boolean }> => {
    const sessionId = sessionRef.current ?? actionRef.current?.sessionId;
    if (!sessionId || (actionRef.current && actionRef.current.planId !== planId) || shownPlanRef.current !== planId) {
      return { ok: false, error: t('assistant.voice.ended') };
    }
    if (generatingRef.current) return { ok: false, canceled: true };
    sessionRef.current = null;
    const action = { sessionId, planId };
    actionRef.current = action;
    generatingRef.current = true;
    stopAudio();
    setConfirmed(false);
    try {
      const result = await call(action);
      if (actionRef.current !== action) return { ok: false, canceled: true };
      if (result.ok) {
        actionRef.current = null;
        void window.electronAPI.assistant.end({ sessionId }).catch(() => {});
      }
      return result;
    } catch {
      return actionRef.current === action ? { ok: false, error: t('assistant.voice.genericError') } : { ok: false, canceled: true };
    } finally {
      if (!actionRef.current || actionRef.current === action) generatingRef.current = false;
    }
  }, [stopAudio]);

  const make = useCallback(
    (planId: string): Promise<AssistantBuildResponse> => handOver(planId, (action) => window.electronAPI.assistant.build(action)),
    [handOver],
  );

  const doTask = useCallback(
    (planId: string): Promise<AssistantDoResponse> => handOver(planId, (action) => window.electronAPI.assistant.do(action)),
    [handOver],
  );

  const cancel = useCallback(async () => {
    const action = actionRef.current;
    if (action && generatingRef.current) await window.electronAPI.assistant.cancel(action);
  }, []);

  const canApprove = useCallback((planId: string) => (
    phaseRef.current !== 'thinking' && shownPlanRef.current === planId
    && (sessionRef.current !== null || actionRef.current?.planId === planId)
  ), []);

  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    if (actionRef.current) stop();
    holdRef.current = false;
    const run = ++runRef.current;
    setError(null);
    setNeedsKey(false);
    setPlan(null);
    setConfirmed(false);
    setSaid('');
    setTranscript([]);
    setCheckingPlan(false);
    enter('starting');

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      if (run !== runRef.current) return;
      setError(t('assistant.voice.microphone'));
      enter('idle');
      return;
    }
    if (run !== runRef.current) { stream.getTracks().forEach((track) => track.stop()); return; }

    streamRef.current = stream;
    try {
      const context = new AudioContext();
      contextRef.current = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      analyserRef.current = analyser;
      timerRef.current = setInterval(tick, POLL_MS);
    } catch {
      setError(t('assistant.voice.microphone'));
      stop();
      return;
    }

    try {
      const reply = await window.electronAPI.assistant.turn({});
      if (run !== runRef.current) {
        if (reply.sessionId) void window.electronAPI.assistant.end({ sessionId: reply.sessionId }).catch(() => {});
        return;
      }
      if (!reply.ok || !reply.sessionId) {
        setNeedsKey(!!reply.needsKey);
        setError(reply.error ?? t('assistant.voice.couldNotStart'));
        stop();
        return;
      }
      sessionRef.current = reply.sessionId;
      listen();
    } catch {
      if (run !== runRef.current) return;
      setError(t('assistant.voice.unreachable'));
      stop();
    }
  }, [enter, listen, stop, tick]);

  // Release the microphone when the screen goes away.
  useEffect(() => stop, [stop]);

  return { phase, said, transcript, level, plan, checkingPlan, confirmed, error, needsKey, start, stop, interrupt, finishSpeaking, make, doTask, cancel, canApprove };
}
