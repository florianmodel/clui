import type { UISchema } from '@gui-bridge/shared';
import { getLanguage, t } from '../../../i18n/index.js';

/** Host paths the person chose in file-input steps (folders are left out: their size is meaningless). */
export function fileInputPaths(schema: UISchema, workflowId: string | undefined, values: Record<string, unknown>): string[] {
  const wf = schema.workflows.find((w) => w.id === workflowId) ?? schema.workflows[0];
  const out: string[] = [];
  for (const step of wf?.steps ?? []) {
    if (step.type !== 'file_input') continue;
    const v = values[step.id];
    if (typeof v === 'string' && v) out.push(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x) out.push(x);
  }
  return out;
}

export function formatBytes(n: number): string {
  const units = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'];
  let unit = 'byte';
  let v = n;
  if (n >= 1000) {
    v = n / 1000;
    let i = 0;
    while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
    unit = units[i];
  }
  const digits = unit === 'byte' || v >= 100 ? 0 : 1;
  return new Intl.NumberFormat(getLanguage(), {
    style: 'unit', unit, unitDisplay: unit === 'byte' ? 'long' : 'short', minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(unit === 'byte' || v >= 100 ? Math.round(v) : v);
}

/**
 * "12.4 MB → 3.1 MB · 75 % smaller" when input and output counts match;
 * otherwise just the total output size. Null when nothing useful is known.
 */
export function sizeSummary(inputSizes: number[] | null, outputSizes: number[] | null): string | null {
  if (!outputSizes || outputSizes.length === 0) return null;
  const outTotal = outputSizes.reduce((a, b) => a + b, 0);
  if (!inputSizes || inputSizes.length === 0 || inputSizes.length !== outputSizes.length) {
    return outputSizes.length > 1 ? t('setup.size.total', { size: formatBytes(outTotal) }) : null;
  }
  const inTotal = inputSizes.reduce((a, b) => a + b, 0);
  if (inTotal <= 0) return null;
  const pct = Math.round(Math.abs(1 - outTotal / inTotal) * 100);
  const percent = new Intl.NumberFormat(getLanguage(), { style: 'percent' }).format(pct / 100);
  const change = outTotal === inTotal || pct === 0
    ? t('setup.size.same')
    : t(outTotal < inTotal ? 'setup.size.smaller' : 'setup.size.larger', { percent });
  return t('setup.size.change', { before: formatBytes(inTotal), after: formatBytes(outTotal), change });
}
