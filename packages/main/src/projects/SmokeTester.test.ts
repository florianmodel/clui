import { describe, expect, it } from 'vitest';
import type { UISchema, Workflow } from '@gui-bridge/shared';
import type { ExecuteOptions, IExecutor } from '../executor/IExecutor.js';
import { SmokeTester, type SmokeConsent } from './SmokeTester.js';

const wf = (id: string, step: Workflow['steps'][number], args: string[]): Workflow => ({
  id, name: id, description: id, steps: [step], execute: { executable: 'tool', args, outputDir: '/output' },
});
const fileStep = { id: 'photo', label: 'Photo', type: 'file_input' as const, required: true, accept: '.png' };
const schemaOf = (...workflows: Workflow[]): UISchema => ({
  projectId: 'p', projectName: 'P', description: 'd', version: '1', dockerImage: 'native:tool', workflows,
});
const goodArgs = ['-i', '/input/photo/{photo}', '/output/{photo.stem}.jpg'];

function fakeExecutor(behave: (cmd: string, opts: ExecuteOptions) => { exitCode: number; files?: string[]; stderr?: string }) {
  const seen: ExecuteOptions[] = [];
  const executor: IExecutor = {
    name: 'Native',
    capture: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    cancel: async () => {},
    run: async (execution, opts) => {
      seen.push(opts);
      const r = behave(execution.preview, opts);
      return { exitCode: r.exitCode, outputFiles: r.files ?? [], stdout: '', stderr: r.stderr ?? '' };
    },
  };
  return { executor, seen };
}

const deps = (executor: IExecutor, over: Partial<ConstructorParameters<typeof SmokeTester>[0]> = {}, consents: SmokeConsent[] = [], answers: boolean[] = []) => ({
  executor, llm: null,
  sampleExtensions: () => ['png', 'jpg'],
  writeSampleFile: (_a: string | undefined, dir: string, ext?: string) => `${dir}/sample.${ext ?? 'png'}`,
  confirm: async (c: SmokeConsent) => { consents.push(c); return answers.length ? answers.shift()! : true; },
  ...over,
});

const fixResponse = (args: string[]) => async (prompt: string) =>
  prompt.includes('Classify')
    ? '{"errorClass":"x","shortReason":"y"}'
    : JSON.stringify({ execute: { executable: 'tool', args }, explanation: 'fixed' });

describe('SmokeTester', () => {
  it('passes a working job and passes sandbox + scratch home', async () => {
    const { executor, seen } = fakeExecutor(() => ({ exitCode: 0, files: ['/o/a.jpg'] }));
    const consents: SmokeConsent[] = [];
    const out = await new SmokeTester(deps(executor, {}, consents)).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.results[0].status).toBe('passed');
    expect(consents).toHaveLength(1);
    expect(consents[0].title).toBe('Try the new jobs?');
    expect(consents[0].detail).toContain('tool -i');
    expect(seen[0].sandbox?.writableDirs.length).toBeGreaterThan(0);
    expect(seen[0].env?.HOME).toBeTruthy();
  });

  it('repairs a failing job and passes on the second try', async () => {
    const { executor } = fakeExecutor((cmd) => (cmd.includes('--fixed') ? { exitCode: 0, files: ['/o/x'] } : { exitCode: 1, stderr: 'bad' }));
    const consents: SmokeConsent[] = [];
    const llm = { rawComplete: fixResponse([...goodArgs, '--fixed']) };
    const out = await new SmokeTester(deps(executor, { llm }, consents)).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.results[0]).toMatchObject({ status: 'passed', repaired: true });
    expect(out.repairedIds).toEqual(['a']);
    expect(out.schema.workflows[0].execute.args).toContain('--fixed');
    expect(consents.map((c) => c.title)).toEqual(['Try the new jobs?', 'Try the fixed jobs?']);
    expect(consents[1].message).toContain('CLUI fixed 1 job');
  });

  it('gives up after two repair rounds and reports failure', async () => {
    const { executor, seen } = fakeExecutor(() => ({ exitCode: 1, stderr: 'nope' }));
    const llm = { rawComplete: fixResponse([...goodArgs, '--again']) };
    const out = await new SmokeTester(deps(executor, { llm })).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.results[0].status).toBe('failed');
    expect(seen).toHaveLength(3);
  });

  it('tests but does not repair without an AI client', async () => {
    const { executor, seen } = fakeExecutor(() => ({ exitCode: 1 }));
    const out = await new SmokeTester(deps(executor)).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.results[0].status).toBe('failed');
    expect(seen).toHaveLength(1);
  });

  it('fails a job that exits 0 but writes no output', async () => {
    const { executor } = fakeExecutor(() => ({ exitCode: 0, files: [] }));
    const out = await new SmokeTester(deps(executor)).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.results[0].status).toBe('failed');
  });

  it('marks a required text input with no sample as untested, not failed', async () => {
    const { executor, seen } = fakeExecutor(() => ({ exitCode: 0 }));
    const url = { id: 'url', label: 'Link', type: 'text_input' as const, required: true };
    const consents: SmokeConsent[] = [];
    const out = await new SmokeTester(deps(executor, {}, consents)).test(schemaOf(wf('u', url, ['{url}'])));
    expect(out.results[0].status).toBe('untested');
    expect(seen).toHaveLength(0);
    expect(consents).toHaveLength(0);
  });

  it('leaves jobs untested and runs nothing when consent is declined', async () => {
    const { executor, seen } = fakeExecutor(() => ({ exitCode: 0 }));
    const out = await new SmokeTester(deps(executor, {}, [], [false])).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.declined).toBe(true);
    expect(out.results[0].status).toBe('untested');
    expect(seen).toHaveLength(0);
  });

  it('restores the original job when the retry consent is declined', async () => {
    const { executor } = fakeExecutor(() => ({ exitCode: 1 }));
    const llm = { rawComplete: fixResponse([...goodArgs, '--fixed']) };
    const out = await new SmokeTester(deps(executor, { llm }, [], [true, false])).test(schemaOf(wf('a', fileStep, goodArgs)));
    expect(out.schema.workflows[0].execute.args).not.toContain('--fixed');
    expect(out.repairedIds).toEqual([]);
  });
});
