import type { Workflow } from '@gui-bridge/shared';

/**
 * Build a prompt asking Claude to fix a failed command template.
 * Returns a prompt that expects JSON: { "execute": {...}, "explanation": "..." }
 */
export function buildFixCommandPrompt(
  workflow: Workflow,
  template: string,
  signals: string[],
  errorClass?: string,
): string {
  const stepDetails = workflow.steps
    .map((s) => {
      if (s.type === 'file_input' && s.multiple) {
        return `  - ${s.id}: ${s.type} (DIRECTORY mounted at /input/${s.id})`;
      }
      if (s.type === 'file_input') {
        return `  - ${s.id}: ${s.type} (FILE mounted at /input/${s.id}/{${s.id}})`;
      }
      if (s.type === 'directory_input') {
        return `  - ${s.id}: ${s.type} (DIRECTORY mounted at /input/${s.id})`;
      }
      return `  - ${s.id}: ${s.type}`;
    })
    .join('\n');
  return `You are debugging a failed command-line execution with isolated input and output folders.

## Workflow
Original execution config: ${template}
Step details:
${stepDetails}

## Diagnostic signals
${signals.join(', ') || 'No recognized error signal.'}
${errorClass ? `Diagnosis: ${errorClass}` : ''}

## Your task
Fix the execution config so it succeeds. Respond with ONLY this JSON object (no markdown, no explanation outside it):

{"execute":{"executable":"tool","args":["--flag","{step_id}"]},"explanation":"what changed in 15 words or fewer"}

If a loop is truly required, return:
{"execute":{"shellScript":"for f in /input/input_files/*; do tool \"$f\"; done"},"explanation":"what changed in 15 words or fewer"}

Rules:
- CRITICAL: {step_id} placeholders are RUNTIME VARIABLES substituted with a different value every run. Keep placeholders in the same argument positions when updating flags or paths. Leave redacted values out of the suggestion.
- Use the EXACT same {step_id} placeholders as listed in Step details above
- Prefer execute.executable + execute.args. Use shellScript only when a loop over a mounted directory is required.
- Docker volume layout: /output/ is where results go.
- For single-file steps: /input/<step_id>/{step_id} resolves to the selected filename.
- For MULTIPLE FILES steps: iterate /input/<step_id>/ directly.
- For DIRECTORY_INPUT steps: use /input/<step_id>.
- Never use /input/ as a catch-all directory.
- Output must be a FULL FILE PATH — never the bare directory '/output/':
  WRONG: m.write('/output/')         <- IsADirectoryError: /output/ is a directory, not a file
  WRONG: open('/output/', 'wb')      <- same
  RIGHT: m.write('/output/merged.pdf')
  RIGHT: writer.write('/output/result.pdf')
- In bash: quote path variables ("$f" not $f) to handle filenames with spaces
- Keep the tool binary name unchanged
- explanation must be ≤15 words
- Output ONLY valid JSON, nothing else`;
}
