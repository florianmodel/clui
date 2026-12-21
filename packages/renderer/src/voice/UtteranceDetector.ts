export type DetectorEvent = 'none' | 'speech-start' | 'utterance-end' | 'utterance-discard';

export interface DetectorOptions {
  /** Minimum loudness (RMS, 0–1) that counts as speech. */
  threshold?: number;
  /** Speech must also be this many times louder than the measured room noise. */
  noiseMultiplier?: number;
  /** Loudness must hold this long before it counts as the start of speech. */
  onsetMs?: number;
  /** A pause this long ends the utterance. */
  silenceMs?: number;
  /** Utterances shorter than this are dropped (coughs, clicks). */
  minSpeechMs?: number;
}

/**
 * Decides when someone started and stopped talking from a stream of loudness
 * samples. Pure and clock-injected so it can be tested without a microphone.
 */
export class UtteranceDetector {
  private readonly threshold: number;
  private readonly noiseMultiplier: number;
  private readonly onsetMs: number;
  private readonly silenceMs: number;
  private readonly minSpeechMs: number;

  private noiseFloor = 0;
  private loudSince: number | null = null;
  private speechStart: number | null = null;
  private lastLoud = 0;

  constructor(options: DetectorOptions = {}) {
    this.threshold = options.threshold ?? 0.02;
    this.noiseMultiplier = options.noiseMultiplier ?? 3;
    this.onsetMs = options.onsetMs ?? 120;
    // People pause to think mid-sentence; a short pause must not cut them off.
    this.silenceMs = options.silenceMs ?? 1600;
    this.minSpeechMs = options.minSpeechMs ?? 250;
  }

  get speaking(): boolean {
    return this.speechStart !== null;
  }

  get startedAt(): number | null {
    return this.speechStart;
  }

  /** Includes possible speech whose onset is still being confirmed. */
  get detectingSpeech(): boolean {
    return this.loudSince !== null;
  }

  reset(): void {
    this.loudSince = null;
    this.speechStart = null;
    this.lastLoud = 0;
  }

  /** Treat speech as already under way (used when the person interrupts the assistant). */
  beginSpeech(now: number, onset = now): void {
    this.loudSince = onset;
    this.speechStart = onset;
    this.lastLoud = now;
  }

  feed(level: number, now: number): DetectorEvent {
    const loud = level >= Math.max(this.threshold, this.noiseFloor * this.noiseMultiplier);

    if (loud) {
      this.loudSince ??= now;
      this.lastLoud = now;
      if (this.speechStart === null && now - this.loudSince >= this.onsetMs) {
        this.speechStart = this.loudSince;
        return 'speech-start';
      }
      return 'none';
    }

    if (this.speechStart === null) {
      this.loudSince = null;
      // Track room noise only while nobody is talking.
      this.noiseFloor = this.noiseFloor === 0 ? level : this.noiseFloor * 0.95 + level * 0.05;
      return 'none';
    }

    if (now - this.lastLoud < this.silenceMs) return 'none';
    const spokenFor = this.lastLoud - this.speechStart;
    this.reset();
    return spokenFor >= this.minSpeechMs ? 'utterance-end' : 'utterance-discard';
  }
}

/** Root-mean-square loudness of one block of audio samples (0–1). */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
