import type { Step } from '@gui-bridge/shared';
import { t } from '../../../../i18n/index.js';

/** How a bounded number step is shown. Only well-typed fields are trusted. */
export interface RangeView {
  min: number;
  max: number;
  /** Raw increment of the underlying value. */
  rawStep: number;
  percent: boolean;
  reversed: boolean;
  lowLabel?: string;
  highLabel?: string;
}

const PERCENT_STEP = 5;

function shortLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? Array.from(text).slice(0, 40).join('') : undefined;
}

/** A slider view for a number step with a usable min and max, else null. */
export function rangeView(step: Step): RangeView | null {
  const { min, max } = step;
  if (step.type !== 'number' || typeof min !== 'number' || typeof max !== 'number' ||
      !Number.isFinite(min) || !Number.isFinite(max) || min >= max) return null;
  const scale = step.scale && typeof step.scale === 'object' ? step.scale : undefined;
  const integers = Number.isInteger(min) && Number.isInteger(max);
  const rawStep = typeof step.step === 'number' && step.step > 0 ? step.step : integers ? 1 : (max - min) / 100;
  return {
    min, max, rawStep,
    percent: scale?.percent === true,
    reversed: scale?.reversed === true,
    lowLabel: shortLabel(scale?.lowLabel),
    highLabel: shortLabel(scale?.highLabel),
  };
}

function snap(value: number, view: RangeView): number {
  const steps = Math.round((value - view.min) / view.rawStep);
  const snapped = view.min + steps * view.rawStep;
  // Avoid 0.30000000000000004-style values.
  const clean = Number(snapped.toFixed(6));
  return Math.min(view.max, Math.max(view.min, clean));
}

/** Raw value → percent (0–100, in 5 % steps). */
export function toPercent(raw: number, view: RangeView): number {
  const share = (raw - view.min) / (view.max - view.min);
  const p = (view.reversed ? 1 - share : share) * 100;
  return Math.min(100, Math.max(0, Math.round(p / PERCENT_STEP) * PERCENT_STEP));
}

/** Percent → the nearest valid raw value. */
export function fromPercent(percent: number, view: RangeView): number {
  const share = Math.min(100, Math.max(0, percent)) / 100;
  const raw = view.min + (view.reversed ? 1 - share : share) * (view.max - view.min);
  return snap(raw, view);
}

/** Current raw value for the slider: the value if valid, else the default, else the middle. */
export function currentRaw(value: unknown, step: Step, view: RangeView): number {
  for (const candidate of [value, step.default]) {
    const n = typeof candidate === 'number' ? candidate : typeof candidate === 'string' && candidate.trim() !== '' ? Number(candidate) : NaN;
    if (Number.isFinite(n)) return snap(n, view);
  }
  return snap((view.min + view.max) / 2, view);
}

export const PERCENT_SLIDER_STEP = PERCENT_STEP;

/** Plain-English problem with a typed number, or null when it is fine. */
export function numberProblem(value: unknown, step: Step): string | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(n)) return t('jobs.number.notNumber');
  if (typeof step.min === 'number' && n < step.min) return t('jobs.number.min', { min: step.min });
  if (typeof step.max === 'number' && n > step.max) return t('jobs.number.max', { max: step.max });
  return null;
}
