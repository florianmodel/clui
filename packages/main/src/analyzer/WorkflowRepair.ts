import { unsupportedInput, describeExecution, type UISchema, type Workflow } from '@gui-bridge/shared';
import { SchemaValidator } from './SchemaValidator.js';
import { buildDiagnosePrompt } from './prompts/diagnose-error.js';
import { buildFixCommandPrompt } from './prompts/fix-command.js';
import { TOKEN_LIMITS } from './models.js';
import { diagnosticSignals, isDiagnosticSignal, redactCommandTemplate } from '../diagnostics.js';

/** The slice of an LLM client the repair needs. */
export interface RawCompletionClient {
  rawComplete(prompt: string, maxTokens?: number, timeoutMs?: number, signal?: AbortSignal): Promise<string>;
}

export interface RepairRequest {
  signal?: AbortSignal;
  workflow: Workflow;
  /** Resolved commands and form values are local-only. */
  failedCommand?: string;
  errorOutput: string;
  inputValues?: Record<string, unknown>;
}

export interface RepairExecute {
  executable?: string;
  args?: string[];
  shellScript?: string;
}

export interface RepairResult {
  ok: boolean;
  workflow?: Workflow;
  execute?: RepairExecute;
  explanation?: string;
  diagnosis?: { errorClass: string; shortReason: string };
  error?: string;
}

const validator = new SchemaValidator();

export function applyExecute(base: Workflow['execute'], execute: RepairExecute): Workflow['execute'] {
  if (execute.shellScript?.trim()) {
    return { ...base, shellScript: execute.shellScript.trim(), executable: undefined, args: undefined, command: undefined };
  }
  if (execute.executable?.trim()) {
    return { ...base, executable: execute.executable.trim(), args: execute.args ?? [], shellScript: undefined, command: undefined };
  }
  throw new Error('Auto-fix response did not include a valid execution config');
}

/**
 * Whether a workflow is safe and well-formed enough to be used or saved.
 * Returns problems; an empty list means it passed. Never throws.
 */
export function checkWorkflowIsSound(workflow: Workflow): string[] {
  try {
    const wrapper: UISchema = {
      projectId: 'autofix', projectName: 'Auto-fix', description: 'Validation wrapper', version: '1.0.0',
      dockerImage: workflow.id, workflows: [JSON.parse(JSON.stringify(workflow)) as Workflow],
    };
    const problems = validator.validate(wrapper);
    const dangerous = validator.findDangerousWorkflowIds(wrapper);
    if (dangerous.length > 0) problems.push('The fix used powerful shell commands.');
    return problems;
  } catch (err: unknown) {
    return [err instanceof Error ? err.message : String(err)];
  }
}

function extractJson(text: string): string | null {
  const stripped = text.replace(/^```json\s*/m, '').replace(/```\s*$/m, '').trim();
  const first = stripped.indexOf('{');
  const last = stripped.lastIndexOf('}');
  return first === -1 || last === -1 ? null : stripped.slice(first, last + 1);
}

/**
 * Ask the model to repair a failed job. Every returned workflow has passed
 * schema validation and the dangerous-shell check; anything else is an error.
 */
export async function repairWorkflow(llm: RawCompletionClient, req: RepairRequest): Promise<RepairResult> {
  try {
    if (unsupportedInput(req.errorOutput)) return { ok: false, error: 'Unsupported input format.' };
    const preflightProblems = checkWorkflowIsSound(req.workflow);
    if (preflightProblems.length > 0) return { ok: false, error: 'Auto-fix requires a valid workflow.' };

    const template = redactCommandTemplate(describeExecution(req.workflow));
    const signals = diagnosticSignals(req.errorOutput);
    let diagnosis: RepairResult['diagnosis'];
    try {
      const text = await llm.rawComplete(buildDiagnosePrompt(template, signals), TOKEN_LIMITS.diagnosis, 60_000, req.signal);
      const json = extractJson(text);
      if (json) {
        const { errorClass, shortReason } = JSON.parse(json) as Partial<NonNullable<RepairResult['diagnosis']>>;
        if (typeof errorClass === 'string' && typeof shortReason === 'string') {
          diagnosis = {
            errorClass: isDiagnosticSignal(errorClass) || errorClass === 'multi-file-wrong' ? errorClass : 'unknown',
            shortReason: redactCommandTemplate(shortReason).slice(0, 240),
          };
        }
      }
    } catch {
      // Diagnosis is best-effort.
    }

    req.signal?.throwIfAborted();
    const text = await llm.rawComplete(buildFixCommandPrompt(req.workflow, template, signals, diagnosis?.errorClass), undefined, 60_000, req.signal);
    const json = extractJson(text);
    if (!json) return { ok: false, error: 'Auto-fix: LLM returned no JSON object. Try again or check your API key.' };

    let parsed: { execute?: RepairExecute; explanation?: string };
    try {
      parsed = JSON.parse(json) as { execute?: RepairExecute; explanation?: string };
    } catch (err) {
      return { ok: false, error: `Auto-fix: could not parse LLM response (${err instanceof Error ? err.message : String(err)}). The model may have returned malformed JSON.` };
    }
    if (!parsed.execute || !parsed.explanation) {
      return { ok: false, error: 'Auto-fix: LLM response was missing the execution config or explanation.' };
    }

    const updated: Workflow = { ...req.workflow, execute: applyExecute(req.workflow.execute, parsed.execute) };

    // The model sometimes replaces {output_name} with the literal value used in
    // the failed run, which permanently breaks the template for future runs.
    const originalCmd = describeExecution(req.workflow);
    const fixedCmd = describeExecution(updated);
    const dropped = (req.workflow.steps ?? [])
      .filter((s) => s.type !== 'file_input' && s.type !== 'directory_input')
      .map((s) => s.id)
      .filter((id) => originalCmd.includes(`{${id}}`) && !fixedCmd.includes(`{${id}}`));
    if (dropped.length > 0) {
      return {
        ok: false,
        error: `Auto-fix dropped required input placeholder(s): {${dropped.join('}, {')}}.  The AI hardcoded a literal value instead of keeping the variable. Please try again.`,
      };
    }

    const problems = checkWorkflowIsSound(updated);
    if (problems.length > 0) return { ok: false, error: `Auto-fix produced an invalid workflow: ${problems.join('; ')}` };

    return {
      ok: true,
      workflow: updated,
      execute: { executable: updated.execute.executable, args: updated.execute.args, shellScript: updated.execute.shellScript },
      explanation: parsed.explanation,
      diagnosis,
    };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
