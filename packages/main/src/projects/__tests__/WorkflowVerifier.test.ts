import { expect, it } from 'vitest';
import type { VerificationReport } from '@gui-bridge/shared';
import { WorkflowVerifier } from '../WorkflowVerifier.js';

const report: VerificationReport = {
  schemaValid: true, executableReady: true, verifiedAt: '', runnableWorkflowCount: 1,
  checks: [
    { id: 'workflow:convert', label: '', status: 'passed', detail: '' },
    { id: 'fixture-smoke-test', label: '', status: 'passed', detail: '' },
    { id: 'smoke:convert', label: '', status: 'failed', detail: 'Unsupported input format' },
  ],
};

it('a failed sample overrides successful command checks, even for the only job', () => {
  expect(new WorkflowVerifier().assignTier({ schemaSource: 'registry' }, report, true).tier).toBe('unsupported');
});

it('does not disqualify a working job because a removed sibling failed', () => {
  const checks = report.checks.map(c => c.id === 'smoke:convert' ? { ...c, id: 'smoke:hidden' } : c);
  expect(new WorkflowVerifier().assignTier({ schemaSource: 'registry' }, { ...report, checks }, true).tier).toBe('verified');
});
