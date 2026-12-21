/** Ask for a short diagnosis based on a template and fixed diagnostic labels. */
export function buildDiagnosePrompt(template: string, signals: string[]): string {
  return `Classify the root cause of this CLI failure. Respond with ONLY this JSON (no markdown, no extra text):

{"errorClass":"<class>","shortReason":"<reason>"}

Choose the best error class: file-not-found, wrong-output-path, bad-argument, missing-argument, permission-denied, tool-crashed, timeout, network-error, multi-file-wrong, or unknown.
Write one short sentence. If the diagnostic signals are insufficient, say so.

## Command template
${template}

## Diagnostic signals
${signals.join(', ') || 'No recognized error signal.'}`;
}
