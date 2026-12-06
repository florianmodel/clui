import type { UISchema, Workflow } from '@gui-bridge/shared';

interface Validator {
  validate(schema: UISchema): string[];
  findDangerousWorkflowIds(schema: Pick<UISchema, 'workflows'>): string[];
}

function keepStoredNetwork(execute: Workflow['execute'], stored: Workflow['execute']): Workflow['execute'] {
  const { network: _ignored, ...rest } = execute;
  return typeof stored.network === 'boolean' ? { ...rest, network: stored.network } : rest;
}

export type FixedJobResult = { ok: true; schema: UISchema } | { ok: false; error: string };

/**
 * Builds the saved setup that results from keeping a fixed job. The renderer
 * supplies only a job id and a new command: the id must already exist in the
 * stored setup, everything but `execute` is taken from the stored job, and the
 * result must pass the same validation as any new setup. A fix never changes
 * whether the job may use the internet: `execute.network` is kept from the
 * stored job.
 */
export function applyFixedJob(
  stored: UISchema,
  workflowId: string,
  execute: Workflow['execute'],
  validator: Validator,
): FixedJobResult {
  if (typeof workflowId !== 'string' || !stored.workflows.some((w) => w.id === workflowId)) {
    return { ok: false, error: 'That job is not part of this tool.' };
  }
  if (!execute || typeof execute !== 'object') return { ok: false, error: 'The fixed job is missing its command.' };

  const candidate = JSON.parse(JSON.stringify({
    ...stored,
    workflows: stored.workflows.map((w) => (w.id === workflowId ? { ...w, execute: keepStoredNetwork(execute, w.execute) } : w)),
  })) as UISchema;

  let warnings: string[];
  try {
    warnings = validator.validate(JSON.parse(JSON.stringify(candidate)) as UISchema);
  } catch (err: unknown) {
    return { ok: false, error: `The fixed job is invalid: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (warnings.length > 0) return { ok: false, error: `The fixed job is invalid: ${warnings.join('; ')}` };

  const changed = candidate.workflows.filter((w) => w.id === workflowId);
  if (validator.findDangerousWorkflowIds({ workflows: changed }).length > 0) {
    return { ok: false, error: 'The fixed job uses commands CLUI will not save.' };
  }
  return { ok: true, schema: candidate };
}
