import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compileExecution, type Workflow } from '@gui-bridge/shared';
import { NativeExecutor } from '../NativeExecutor.js';

describe.skipIf(process.platform === 'win32')('chosen paths reach the tool unchanged', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-names-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  const job = (execute: Partial<Workflow['execute']>, type: 'file_input' | 'directory_input' = 'file_input') => ({
    id: 'j', name: 'J', description: '', steps: [{ id: 'f', label: 'F', type, required: true }], execute,
  }) as Workflow;
  const run = async (workflow: Workflow, chosen: string, outputDir?: string) => {
    const inputs = { f: chosen };
    const execution = compileExecution(workflow, inputs);
    return new NativeExecutor().run(execution, { workflow, inputs, inputBindings: execution.inputBindings, outputDir, timeoutMs: 20_000 }, () => {});
  };

  const names = ['output.mp4', 'output', 'output-files.txt', 'price$$.txt', 'a$&b.txt', "x$'y.txt", "O'Brien output.txt",
    "output's.txt", 'a$`;echo INJECTED;$`.txt', "a';echo INJECTED;'.txt", '/input/f'.slice(1).replace('/', '-')];
  for (const name of names) {
    it(`file ${JSON.stringify(name)}, as an argument and in a script`, async () => {
      const file = path.join(root, name);
      fs.writeFileSync(file, 'hello');
      for (const execute of [
        { executable: 'cat', args: ['/input/f/{f}'] }, { executable: 'cat', args: ['{f}'] }, { shellScript: 'cat {f}' },
      ]) {
        const result = await run(job({ ...execute, result: 'stdout' }), file);
        expect(result.stderr).toBe('');
        expect(result.stdout).toBe('hello');
      }
    });
  }

  it('keeps an original name such as "output.txt" in the result', async () => {
    const file = path.join(root, 'output.txt');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    fs.writeFileSync(file, 'hello');
    const result = await run(job({ executable: 'cp', args: ['{f}', '/output/{f}'] }), file, out);
    expect(result.error).toBeUndefined();
    expect(fs.readFileSync(path.join(out, 'output.txt'), 'utf8')).toBe('hello');
  });

  it('replaces every output path in one argument', async () => {
    const file = path.join(root, 'a.txt');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    fs.writeFileSync(file, 'hello');
    const result = await run(job({ shellScript: 'tee /output/a.txt /output/b.txt < {f}; echo x,/output/c,/output/d' }), file, out);
    expect(result.outputFiles).toHaveLength(2);
    expect(result.stdout).not.toMatch(/,\/output/);
  });

  for (const name of ['output', 'output-files', 'a$`b', "it's output"]) {
    it(`folder ${JSON.stringify(name)}`, async () => {
      const folder = path.join(root, 'output', name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'note.txt'), 'hello');
      expect((await run(job({ executable: 'ls', args: ['{f}'], result: 'stdout' }, 'directory_input'), folder)).stdout).toBe('note.txt\n');
      expect((await run(job({ shellScript: 'ls {f}', result: 'stdout' }, 'directory_input'), folder)).stdout).toBe('note.txt\n');
    });
  }
});

describe.skipIf(process.platform === 'win32')('time limits', () => {
  const shell = (shellScript: string) => ({ mode: 'shell' as const, shellScript, preview: '', inputBindings: [] });
  it('stops a silent job, not one that keeps reporting', async () => {
    const silent = await new NativeExecutor().run(shell('sleep 10'), { idleTimeoutMs: 400 }, () => {});
    expect(silent.exitCode).toBe(-1);
    expect(silent.error).toMatch(/no activity/);
    const busy = await new NativeExecutor().run(shell('for i in 1 2 3 4 5 6; do echo $i; sleep 0.3; done'), { idleTimeoutMs: 1_200 }, () => {});
    expect(busy.exitCode).toBe(0);
  });
});
