import { describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import type { UISchema, Workflow } from '@gui-bridge/shared';
import type { IExecutor } from '../../executor/IExecutor.js';
import { WorkflowVerifier } from '../WorkflowVerifier.js';
import { SmokeTester } from '../SmokeTester.js';
import { SchemaValidator } from '../../analyzer/SchemaValidator.js';

const multi = { id: 'files', label: 'Files', type: 'file_input' as const, multiple: true, required: true };
function job(id: string, script: string): Workflow {
  return { id, name: id, description: '', steps: [multi], execute: { shellScript: script, outputDir: '/output' } };
}
function schema(...workflows: Workflow[]): UISchema {
  return { projectId: 'test', projectName: 'Test', description: '', version: '1', dockerImage: 'test', workflows };
}
function executor() {
  return {
    capture: vi.fn(async () => ({ exitCode: 0, stdout: 'help', stderr: '' })),
    run: vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '', outputFiles: ['result'], sandboxed: true })),
    cancel: vi.fn(),
  };
}

describe('workflow verification and sample tests', () => {
  it('requires actual help text after a nonzero preflight exit', async () => {
    const exec = executor();
    const verify = () => new WorkflowVerifier().verify(schema(job('test', 'tool /input/files/*')), exec as unknown as IExecutor, ['tool']);
    exec.capture.mockResolvedValueOnce({ exitCode: 1, stderr: 'tool: unrecognized option --help', stdout: '' });
    expect((await verify()).executableReady).toBe(false);
    exec.capture.mockResolvedValueOnce({ exitCode: 1, stderr: 'Usage: tool [options]', stdout: '' });
    expect((await verify()).executableReady).toBe(true);
  });

  it('accepts a simple multi-file loop and rejects extra shell commands', async () => {
    const safe = job('safe', 'for f in /input/files/*; do tool "$f" /output/result; done');
    const extra = job('extra', 'for f in /input/files/*; do tool "$f"; done; tool other');
    const body = job('body', 'for f in /input/files/*; do tool "$f"; rm "$f"; done');
    const report = await new WorkflowVerifier().verify(schema(safe, extra, body), executor() as unknown as IExecutor, ['tool']);
    expect(report.checks.filter(c => c.id.startsWith('workflow:')).map(c => c.status)).toEqual(['passed', 'failed', 'failed']);
    expect(new SchemaValidator().findDangerousWorkflowIds(schema(body))).toEqual(['body']);
  });
  it('accepts a direct montage of the mounted files without shell expansion', async () => {
    const montage: Workflow = {
      id: 'montage', name: 'Montage', description: '', steps: [multi],
      execute: { executable: 'montage', args: ['/input/files/*', '/output/montage.png'], outputDir: '/output' },
    };
    const report = await new WorkflowVerifier().verify(schema(montage), executor() as unknown as IExecutor, ['montage']);
    expect(report.checks.find(c => c.id === 'workflow:montage')?.status).toBe('passed');
    const wrongMount = { ...montage, execute: { ...montage.execute, args: ['/input/other/*', '/output/montage.png'] } };
    const rejected = await new WorkflowVerifier().verify(schema(wrongMount), executor() as unknown as IExecutor, ['montage']);
    expect(rejected.checks.find(c => c.id === 'workflow:montage')?.status).toBe('failed');
  });
  it('leaves network jobs untested and provides two distinct files for a multiple input', async () => {
    const offline = job('offline', 'for f in /input/files/*; do tool "$f" /output/result; done');
    const network = { ...offline, id: 'online', execute: { ...offline.execute, network: true } };
    const exec = executor();
    const tester = new SmokeTester({
      executor: exec as unknown as IExecutor, llm: null, sampleExtensions: () => ['txt'],
      writeSampleFile: (_accept, dir) => {
        const file = path.join(dir, 'sample-' + count++ + '.txt');
        writeFileSync(file, 'sample');
        return file;
      },
      confirm: async () => true,
    });
    let count = 0;
    const result = await tester.test(schema(offline, network));
    expect(result.results.map(r => r.status)).toEqual(['passed', 'untested']);
    expect(exec.run).toHaveBeenCalledTimes(1);
    const bindings = (exec.run.mock.calls as unknown as Array<[unknown, { inputBindings: Array<{ sourcePaths: string[] }> }]>)[0][1].inputBindings;
    expect(bindings[0].sourcePaths).toHaveLength(2);
    expect(new Set(bindings[0].sourcePaths).size).toBe(2);
  });
});
