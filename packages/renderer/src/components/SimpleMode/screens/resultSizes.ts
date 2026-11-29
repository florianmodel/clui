import type { UISchema } from '@gui-bridge/shared';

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
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/**
 * "12.4 MB → 3.1 MB · 75 % smaller" when input and output counts match;
 * otherwise just the total output size. Null when nothing useful is known.
 */
export function sizeSummary(inputSizes: number[] | null, outputSizes: number[] | null): string | null {
  if (!outputSizes || outputSizes.length === 0) return null;
  const outTotal = outputSizes.reduce((a, b) => a + b, 0);
  if (!inputSizes || inputSizes.length === 0 || inputSizes.length !== outputSizes.length) {
    return outputSizes.length > 1 ? `${formatBytes(outTotal)} in total` : null;
  }
  const inTotal = inputSizes.reduce((a, b) => a + b, 0);
  if (inTotal <= 0) return null;
  const pct = Math.round(Math.abs(1 - outTotal / inTotal) * 100);
  const change = outTotal === inTotal || pct === 0 ? 'about the same size' : `${pct} % ${outTotal < inTotal ? 'smaller' : 'larger'}`;
  return `${formatBytes(inTotal)} → ${formatBytes(outTotal)} · ${change}`;
}
