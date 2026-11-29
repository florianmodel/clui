import { describe, expect, it } from 'vitest';
import type { Step } from '@gui-bridge/shared';
import { currentRaw, fromPercent, numberProblem, rangeView, toPercent } from '../src/components/SimpleMode/screens/GuidedForm/numberRange';

const crf: Step = {
  id: 'quality', label: 'Video quality', type: 'number', required: true, default: 23, min: 18, max: 28,
  scale: { percent: true, reversed: true, lowLabel: 'Smaller file', highLabel: 'Better quality' },
};

describe('number ranges', () => {
  it('shows a reversed scale in percent', () => {
    const view = rangeView(crf)!;
    expect(toPercent(23, view)).toBe(50);
    expect(toPercent(18, view)).toBe(100);
    expect(toPercent(28, view)).toBe(0);
    expect(fromPercent(100, view)).toBe(18);
    expect(fromPercent(0, view)).toBe(28);
    expect(fromPercent(80, view)).toBe(20);
  });

  it('uses the default until the person moves the slider', () => {
    const view = rangeView(crf)!;
    expect(currentRaw(undefined, crf, view)).toBe(23);
    expect(currentRaw('19', crf, view)).toBe(19);
    expect(currentRaw('99', crf, view)).toBe(28);
  });

  it('ignores scales without usable bounds or with wrong types', () => {
    expect(rangeView({ ...crf, max: undefined })).toBeNull();
    expect(rangeView({ ...crf, min: 30 })).toBeNull();
    const odd = rangeView({ ...crf, scale: { percent: 'yes', lowLabel: 5 } as never })!;
    expect(odd.percent).toBe(false);
    expect(odd.lowLabel).toBeUndefined();
  });

  it('explains typed numbers in plain English', () => {
    const port: Step = { id: 'port', label: 'Port', type: 'number', required: false, min: 1 };
    expect(numberProblem('', port)).toBeNull();
    expect(numberProblem('abc', port)).toBe('Enter a number, like 10.');
    expect(numberProblem('0', port)).toBe('Use 1 or more.');
    expect(numberProblem('8080', port)).toBeNull();
  });
});
