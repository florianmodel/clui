import { describe, expect, it } from 'vitest';
import { UtteranceDetector, rms } from '../src/voice/UtteranceDetector';

/** Feed a constant level for a duration in 50 ms steps; returns every non-"none" event. */
function run(detector: UtteranceDetector, clock: { now: number }, level: number, ms: number): string[] {
  const events: string[] = [];
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    const event = detector.feed(level, clock.now);
    if (event !== 'none') events.push(event);
    clock.now += 50;
  }
  return events;
}

describe('UtteranceDetector', () => {
  it('reports the start of speech and its end after a pause', () => {
    const detector = new UtteranceDetector();
    const clock = { now: 0 };
    expect(run(detector, clock, 0.002, 500)).toEqual([]);
    expect(run(detector, clock, 0.2, 1200)).toEqual(['speech-start']);
    expect(detector.speaking).toBe(true);
    expect(run(detector, clock, 0.002, 1800)).toEqual(['utterance-end']);
    expect(detector.speaking).toBe(false);
  });

  it('does not end the utterance on a short pause between words', () => {
    const detector = new UtteranceDetector();
    const clock = { now: 0 };
    run(detector, clock, 0.2, 600);
    expect(run(detector, clock, 0.002, 500)).toEqual([]);
    expect(run(detector, clock, 0.2, 600)).toEqual([]);
    expect(run(detector, clock, 0.002, 1800)).toEqual(['utterance-end']);
  });

  it('waits through a thinking pause of over a second', () => {
    const detector = new UtteranceDetector();
    const clock = { now: 0 };
    run(detector, clock, 0.2, 600);
    expect(run(detector, clock, 0.002, 1200)).toEqual([]);
    expect(detector.speaking).toBe(true);
  });

  it('ignores a click and drops a cough', () => {
    const detector = new UtteranceDetector();
    const clock = { now: 0 };
    expect(run(detector, clock, 0.3, 50)).toEqual([]); // shorter than the onset
    expect(run(detector, clock, 0.002, 1200)).toEqual([]);
    expect(run(detector, clock, 0.3, 200)).toEqual(['speech-start']);
    expect(run(detector, clock, 0.002, 1800)).toEqual(['utterance-discard']);
  });

  it('adapts to a noisy room instead of treating steady noise as speech', () => {
    const detector = new UtteranceDetector();
    const clock = { now: 0 };
    run(detector, clock, 0.015, 3000); // steady hum just under the base threshold
    expect(run(detector, clock, 0.03, 1000)).toEqual([]); // louder than base, not 3x the hum
    expect(run(detector, clock, 0.2, 500)).toEqual(['speech-start']);
  });

  it('can be told speech is already under way (interruption)', () => {
    const detector = new UtteranceDetector();
    const clock = { now: 1000 };
    detector.beginSpeech(clock.now);
    expect(run(detector, clock, 0.2, 600)).toEqual([]);
    expect(run(detector, clock, 0.002, 1800)).toEqual(['utterance-end']);
  });

  it('keeps the detected onset when a short interruption ends immediately', () => {
    const clock = { now: 0 };
    const interruption = new UtteranceDetector({ threshold: 0.04, onsetMs: 150 });
    const listening = new UtteranceDetector({ onsetMs: 50, minSpeechMs: 75 });
    expect(run(interruption, clock, 0.1, 200)).toEqual(['speech-start']);
    listening.beginSpeech(clock.now - 50, interruption.startedAt!);
    expect(run(listening, clock, 0.002, 1800)).toEqual(['utterance-end']);
  });

  it('needs louder, longer speech when configured for interruptions', () => {
    const detector = new UtteranceDetector({ threshold: 0.06, noiseMultiplier: 4, onsetMs: 300 });
    const clock = { now: 0 };
    expect(run(detector, clock, 0.04, 1000)).toEqual([]); // assistant's own voice leaking in
    expect(run(detector, clock, 0.2, 250)).toEqual([]);
    expect(run(detector, clock, 0.2, 200)).toEqual(['speech-start']);
  });
});

describe('rms', () => {
  it('measures loudness', () => {
    expect(rms(new Float32Array(0))).toBe(0);
    expect(rms(new Float32Array([0, 0, 0]))).toBe(0);
    expect(rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
  });
});
