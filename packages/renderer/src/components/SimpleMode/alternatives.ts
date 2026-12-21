import { conversionPair, type ProjectMeta, type UISchema, type Workflow } from '@gui-bridge/shared';

/** Prefer a tested local candidate for the same direction. Never launch it automatically. */
export function testedAlternative(
  source: Workflow, excluded: string[], projects: ProjectMeta[], schemas: Map<string, UISchema>,
) {
  const pair = conversionPair(source);
  if (!pair) return;
  for (const project of projects) {
    if (project.status !== 'ready' || excluded.includes(project.projectId)) continue;
    const schema = schemas.get(project.projectId);
    for (const job of schema?.workflows ?? []) {
      const candidate = conversionPair(job);
      if (candidate?.input !== pair.input || candidate.output !== pair.output) continue;
      if (project.verification?.checks.some(c => c.id === 'smoke:' + job.id && c.status === 'passed')) {
        return { projectId: project.projectId, workflowId: job.id };
      }
    }
  }
}

/** Only transfer unambiguous file selections. Other form values stay in the original job. */
export function transferFiles(workflow: Workflow, paths: string[]) {
  const files = workflow.steps.filter(step => step.type === 'file_input');
  if (files.length !== 1 || !paths.length || (paths.length > 1 && !files[0].multiple)) return;
  const step = files[0];
  const accepted = step.accept?.toLowerCase().split(',').map(ext => ext.trim()) ?? [];
  if (!paths.every(file => !accepted.length || accepted.some(ext =>
    ext === '*' || ext === '.*' || (ext.startsWith('.') && file.toLowerCase().endsWith(ext))))) return;
  return { [step.id]: step.multiple ? paths : paths[0] };
}
