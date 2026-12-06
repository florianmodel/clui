import type { ProjectMeta, SupportTier, UISchema, VerificationCheck, VerificationReport } from '@gui-bridge/shared';
import { describeExecution } from '@gui-bridge/shared';
import type { IExecutor } from '../executor/IExecutor.js';

const RISKY_SHELL = /(?:^|\s)(?:sudo|rm|mv|chmod|chown|curl|wget)\b|[;&|`]|\$\(/;

export class WorkflowVerifier {
  async verify(schema: UISchema, executor: IExecutor, analyzerCommand?: string[], fixtureAttested = false): Promise<VerificationReport> {
    const checks: VerificationCheck[] = [];
    const command = analyzerCommand?.length ? analyzerCommand : this.firstExecutable(schema);
    let executableReady = false;

    if (command?.length) {
      const probe = await executor.capture([...command, '--help'], 15_000);
      executableReady = probe.exitCode === 0 || /usage|options|commands|help/i.test(probe.stdout + probe.stderr);
      checks.push({
        id: 'executable-preflight', label: 'Tool starts and exposes help',
        status: executableReady ? 'passed' : 'failed',
        detail: executableReady ? `${command.join(' ')} responded.` : `${command.join(' ')} could not be verified.`,
      });
    } else {
      checks.push({ id: 'executable-preflight', label: 'Tool starts and exposes help', status: 'failed', detail: 'No executable could be identified.' });
    }

    let runnableWorkflowCount = 0;
    for (const workflow of schema.workflows) {
      const execution = describeExecution(workflow);
      const placeholders = Array.from(execution.matchAll(/\{(\w+)(?:\.stem)?\}/g), (match) => match[1]);
      const stepIds = new Set(workflow.steps.map((step) => step.id));
      const unknown = placeholders.filter((id) => !stepIds.has(id));
      // A multi-file or folder input may be used as its mounted folder
      // (/input/<step>/…) instead of through a placeholder.
      const usesMount = (stepId: string) => execution.includes(`/input/${stepId}/`) || execution.includes(`/input/${stepId} `) || execution.endsWith(`/input/${stepId}`);
      const missingRequired = workflow.steps
        .filter((step) => step.required && !placeholders.includes(step.id) && !usesMount(step.id) && !['checkbox', 'toggle'].includes(step.type))
        .map((step) => step.id);
      const risky = !!workflow.execute.shellScript && RISKY_SHELL.test(workflow.execute.shellScript);
      const passed = !!execution && unknown.length === 0 && missingRequired.length === 0 && !risky;
      if (passed) runnableWorkflowCount += 1;
      checks.push({
        id: `workflow:${workflow.id}`, label: workflow.name, status: passed ? 'passed' : 'failed',
        detail: passed ? 'Execution template is internally consistent.' : [
          !execution ? 'No command.' : '',
          unknown.length ? `Unknown inputs: ${unknown.join(', ')}.` : '',
          missingRequired.length ? `Required inputs not used: ${missingRequired.join(', ')}.` : '',
          risky ? 'Potentially destructive or networked shell command.' : '',
        ].filter(Boolean).join(' '),
      });
    }

    checks.push(fixtureAttested
      ? { id: 'fixture-smoke-test', label: 'Representative file smoke test', status: 'passed', detail: 'Registry CI records a passing representative input/output fixture.' }
      : { id: 'fixture-smoke-test', label: 'Representative file smoke test', status: 'skipped', detail: 'No maintainer-provided fixture is available; this is required for Verified status.' });
    return {
      verifiedAt: new Date().toISOString(), executableReady,
      schemaValid: schema.workflows.length > 0 && runnableWorkflowCount === schema.workflows.length,
      runnableWorkflowCount, checks,
    };
  }

  assignTier(meta: Pick<ProjectMeta, 'schemaSource'>, report: VerificationReport, knownTool: boolean): { tier: SupportTier; reason: string } {
    if (!report.executableReady || !report.schemaValid) return { tier: 'unsupported', reason: 'The tool or one of its generated workflows failed verification.' };
    const fixturePassed = report.checks.some((check) => check.id === 'fixture-smoke-test' && check.status === 'passed');
    if (meta.schemaSource === 'registry' && fixturePassed) return { tier: 'verified', reason: 'Curated CLUI template with passing fixture and local preflight checks.' };
    if (meta.schemaSource === 'registry') return { tier: 'compatible', reason: 'Curated CLUI template passed local checks but has no recorded fixture test yet.' };
    if (knownTool) return { tier: 'compatible', reason: 'Known installation recipe with locally verified generated workflows.' };
    return { tier: 'experimental', reason: 'AI-generated adapter passed basic checks but has no maintained fixture tests.' };
  }

  private firstExecutable(schema: UISchema): string[] | undefined {
    const executable = schema.workflows.find((workflow) => workflow.execute.executable)?.execute.executable;
    return executable ? [executable] : undefined;
  }
}
