import type { Workflow } from './ui-schema.js';
import type { VerificationReport } from './ipc-types.js';

/** Deterministic format errors are different from a corrupt individual file. */
export function unsupportedInput(message: string): boolean {
  return /\b(?:unknown|unsupported|unrecognized) (?:input|source) (?:format|type|codec)\b|\b(?:does not support|cannot read) (?:the )?input format\b/i.test(message.slice(-8000));
}

export function sampleFailure(report: VerificationReport | undefined, id: string) {
  return report?.checks.find(check => check.id === 'smoke:' + id && check.status === 'failed');
}

/** A single typed input and a single output suffix are safe to describe locally. */
export function conversionPair(workflow: Workflow) {
  // A report or an extraction can share both suffixes with a conversion.
  if (!/(?:^|[\s_-])(?:convert(?:er)?|to)(?:$|[\s_-])/i.test(workflow.id + ' ' + workflow.name)) return;
  const step = workflow.steps[0];
  if (workflow.steps.length !== 1 || step?.type !== 'file_input' || step.multiple || typeof step.accept !== 'string') return;
  const extensions = new Set(step.accept.toLowerCase().split(',').map(s => s.trim()).filter(s => /^\.[a-z0-9]{1,10}$/.test(s)));
  if (extensions.size !== 1) return;
  const input = [...extensions][0].slice(1);
  const outputs = (workflow.execute.args ?? []).filter(arg => typeof arg === 'string' && arg.startsWith('/output/'));
  const output = outputs.length === 1 && outputs[0].match(/\.([a-z0-9]{1,10})$/i);
  if (!output || input === output[1].toLowerCase()) return;
  return { input, output: output[1].toLowerCase() };
}
