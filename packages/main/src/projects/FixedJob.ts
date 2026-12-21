import { workflowNeedsNetwork, type UISchema, type Workflow } from '@gui-bridge/shared';

interface Validator {
  validate(schema: UISchema): string[];
  findDangerousWorkflowIds(schema: Pick<UISchema, 'workflows'>): string[];
}

function keepStoredNetwork(execute: Workflow['execute'], stored: Workflow['execute']): Workflow['execute'] {
  const { network: _ignored, result: _result, outputPattern: _pattern, outputChecks: _checks, ...command } = execute;
  // A command repair must keep the original promise about what it produces.
  const rest = { ...command, outputDir: stored.outputDir ?? command.outputDir, result: stored.result,
    outputPattern: stored.outputPattern, outputChecks: stored.outputChecks };
  return typeof stored.network === 'boolean' ? { ...rest, network: stored.network } : rest;
}

/**
 * A setup saved from the window never decides internet access: each job gets
 * an explicit `network` equal to what its stored copy allows (including the
 * older web-address rule), and jobs that are not stored yet get `false`.
 * Pinning it explicitly also stops a new web-address field from switching
 * an older job online.
 */
export function pinNetworkToStored(incoming: UISchema, stored: UISchema | null): UISchema {
  return {
    ...incoming,
    workflows: (incoming.workflows ?? []).map((workflow) => {
      const before = stored?.workflows?.find((w) => w.id === workflow.id);
      const { network: _ignored, ...rest } = workflow.execute ?? ({} as Workflow['execute']);
      return { ...workflow, execute: { ...rest, network: before ? workflowNeedsNetwork(before) : false } };
    }),
  };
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
