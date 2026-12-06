import { describe, expect, it } from 'vitest';
import type { UISchema } from '@gui-bridge/shared';
import type { IExecutor } from '../executor/IExecutor.js';
import { WorkflowVerifier } from './WorkflowVerifier.js';

const executor = (exitCode = 0): IExecutor => ({
  name: 'Test',
  capture: async () => ({ exitCode, stdout: exitCode === 0 ? 'Usage: tool [options]' : '', stderr: '' }),
  run: async () => ({ exitCode: 0, outputFiles: [], stdout: '', stderr: '' }),
  cancel: async () => {},
});

function schema(execute: UISchema['workflows'][number]['execute'] = { executable: 'tool', args: ['--input', '{input}'], outputDir: '/output' }): UISchema {
  return {
    projectId: 'owner--tool', projectName: 'Tool', description: 'Test', version: '1', dockerImage: 'tool',
    workflows: [{
      id: 'convert', name: 'Convert', description: 'Convert a file',
      steps: [{ id: 'input', label: 'Input', type: 'file_input', required: true }], execute,
    }],
  };
}

describe('WorkflowVerifier', () => {
  it('passes a consistent argv workflow and leaves fixture testing explicit', async () => {
    const report = await new WorkflowVerifier().verify(schema(), executor(), ['tool']);
    expect(report.executableReady).toBe(true);
    expect(report.schemaValid).toBe(true);
    expect(report.runnableWorkflowCount).toBe(1);
    expect(report.checks.find((check) => check.id === 'fixture-smoke-test')?.status).toBe('skipped');
  });

  it('rejects unknown placeholders and risky generated shell', async () => {
    const unknown = await new WorkflowVerifier().verify(schema({ executable: 'tool', args: ['{missing}'], outputDir: '/output' }), executor(), ['tool']);
    expect(unknown.schemaValid).toBe(false);

    const risky = await new WorkflowVerifier().verify(schema({ shellScript: 'rm -rf /output/*; tool {input}', outputDir: '/output' }), executor(), ['tool']);
    expect(risky.schemaValid).toBe(false);
  });

  it('assigns tiers from provenance without promoting generated adapters to verified', () => {
    const verifier = new WorkflowVerifier();
    const report = { verifiedAt: '', executableReady: true, schemaValid: true, runnableWorkflowCount: 1, checks: [] };
    expect(verifier.assignTier({ schemaSource: 'registry' }, report, true).tier).toBe('compatible');
    expect(verifier.assignTier({ schemaSource: 'registry' }, { ...report, checks: [{ id: 'fixture-smoke-test', label: 'Fixture', status: 'passed', detail: 'ok' }] }, true).tier).toBe('verified');
    expect(verifier.assignTier({ schemaSource: 'llm' }, report, true).tier).toBe('compatible');
    expect(verifier.assignTier({ schemaSource: 'llm' }, report, false).tier).toBe('experimental');
    expect(verifier.assignTier({ schemaSource: 'llm' }, { ...report, schemaValid: false }, false).tier).toBe('unsupported');
  });
});
