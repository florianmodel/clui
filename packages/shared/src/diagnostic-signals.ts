/** Share fixed, bounded signals instead of free-form output that can include
 * file contents, credentials, or arguments. Keep the vocabulary tool-agnostic. */
const SIGNALS = [
  ['wrong-output-path', /\b(?:EISDIR|IsADirectoryError|is a directory)\b/i],
  ['file-not-found', /\b(?:ENOENT|FileNotFoundError|no such file|file not found|could not find (?:the )?file)\b/i],
  ['permission-denied', /\b(?:EACCES|EPERM|PermissionError|permission denied|access denied|operation not permitted)\b/i],
  ['bad-argument', /\b(?:unknown|invalid|unrecognized|unsupported) (?:option|argument|flag|encoder|decoder|codec|format)\b/i],
  ['missing-argument', /\b(?:missing (?:required )?argument|requires an argument|expected an argument)\b/i],
  ['timeout', /\b(?:ETIMEDOUT|timed out|timeout)\b/i],
  ['tool-crashed', /\b(?:segmentation fault|SIGSEGV|out of memory|uncaught exception)\b/i],
  ['network-error', /\b(?:ENOTFOUND|ECONNREFUSED|ENETUNREACH|failed to connect|could not resolve host)\b/i],
] as const;

export function diagnosticSignals(output: unknown): string[] {
  const tail = typeof output === 'string' ? output.slice(-6000) : '';
  return SIGNALS.filter(([, pattern]) => pattern.test(tail)).map(([label]) => label);
}

export function isDiagnosticSignal(value: unknown): boolean {
  return SIGNALS.some(([label]) => label === value);
}
