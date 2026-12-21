import type { ProjectMeta, SupportTier, UISchema, VerificationCheck, VerificationReport } from '@gui-bridge/shared';
import { describeExecution, executionProblems } from '@gui-bridge/shared';
import type { IExecutor } from '../executor/IExecutor.js';

const RISKY_SHELL = /(?:^|\s)(?:sudo|rm|mv|chmod|chown|curl|wget)\b|[;&|`]|\$\(/;

export class WorkflowVerifier {
  async verify(schema: UISchema, executor: IExecutor, analyzerCommand?: string[], fixtureAttested = false, signal?: AbortSignal): Promise<VerificationReport> {
    signal?.throwIfAborted();
    const checks: VerificationCheck[] = [];
    const command = analyzerCommand?.length ? analyzerCommand : this.firstExecutable(schema);
    let executableReady = false;

    if (command?.length) {
      let cancellation: Promise<void> | undefined;
      const cancel = () => { cancellation = executor.cancel().catch(() => {}); };
      signal?.addEventListener('abort', cancel, { once: true });
      let probe;
      try {
        signal?.throwIfAborted();
        probe = await executor.capture([...command, '--help'], 15_000);
        signal?.throwIfAborted();
      } finally {
        signal?.removeEventListener('abort', cancel);
        if (cancellation) await cancellation;
      }
      executableReady = probe.exitCode === 0 ||
        /(?:^|\n)\s*(?:usage|options|commands|help)\s*:/i.test(probe.stdout + '\n' + probe.stderr);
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
      const problems = executionProblems(workflow);
      // The generator uses semicolons as delimiters for one for-loop. Keep
      // screening its body and reject any additional shell operators.
      const script = workflow.execute.shellScript;
      const loop = script?.match(/^for (\w+) in \/input\/[\w-]+\/[\w*?.-]+;[ \t]*do ([^;\r\n]+);[ \t]*done$/);
      const risky = !!script && RISKY_SHELL.test(loop?.[2] ?? script);
      const passed = !!execution && !problems.length && !risky;
      if (passed) runnableWorkflowCount += 1;
      checks.push({
        id: `workflow:${workflow.id}`, label: workflow.name, status: passed ? 'passed' : 'failed',
        detail: passed ? 'Execution template is internally consistent.' : [
          !execution ? 'No command.' : '',
          ...problems,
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
    if (meta.schemaSource === 'catalog') {
      const active = report.checks.filter(c => c.id.startsWith('workflow:')).map(c => c.id.slice(9));
      const statuses = active.map(id => report.checks.find(c => c.id === 'smoke:' + id)?.status);
      const status = statuses.includes('failed') ? 'failed' : statuses.length && statuses.every(s => s === 'passed') ? 'passed' : 'skipped';
      const row: VerificationCheck = {
        id: 'fixture-smoke-test', label: 'Built-in sample tests', status,
        detail: status === 'passed' ? 'Every built-in job passed a local sample test.' :
          status === 'failed' ? 'A built-in job failed its local sample test.' : 'Some built-in jobs could not be tested locally.',
      };
      const index = report.checks.findIndex(c => c.id === row.id);
      if (index >= 0) report.checks[index] = row;
      else report.checks.push(row);
    }
    if (!report.executableReady || !report.schemaValid) return { tier: 'unsupported', reason: 'The tool or one of its generated workflows failed verification.' };
    const active = new Set(report.checks.filter(c => c.id.startsWith('workflow:')).map(c => c.id.slice(9)));
    const failed = report.checks.filter(c => c.id.startsWith('smoke:') && c.status === 'failed' && active.has(c.id.slice(6)));
    if (failed.length > 0) return { tier: 'unsupported', reason: 'The available jobs failed their sample tests.' };
    if (meta.schemaSource === 'catalog') {
      const passed = active.size > 0 && [...active].every(id =>
        report.checks.some(c => c.id === 'smoke:' + id && c.status === 'passed'));
      return passed
        ? { tier: 'verified', reason: 'Every available built-in job passed a local sample test.' }
        : { tier: 'compatible', reason: 'Built-in jobs passed preflight. Some sample tests are unavailable.' };
    }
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
