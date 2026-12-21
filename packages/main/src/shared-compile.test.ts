import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { compileExecution, executionProblems, resolveExecution } from '../../shared/src/command-builder.js';
import type { UISchema, Workflow } from '@gui-bridge/shared';
import { SchemaValidator } from './analyzer/SchemaValidator.js';

function job(steps: Workflow['steps'], execute: Workflow['execute']): Workflow {
  return { id: 'job', name: 'Job', description: '', steps, execute };
}
function schema(...workflows: Workflow[]): UISchema {
  return { projectId: 'test', projectName: 'Test', description: '', version: '1', dockerImage: 'test', workflows };
}
const file = { id: 'source-file', label: 'Source', type: 'file_input' as const, required: true };

describe('shared execution contract', () => {
  it('resolves hyphenated placeholders and inserts values only once', () => {
    const workflow = job([file, { id: 'name', label: 'Name', type: 'text_input', required: false }], {
      executable: 'tool', args: ['{source-file}', '/output/{source-file.stem}', '{name}'], outputDir: '/output',
    });
    const result = compileExecution(workflow, { 'source-file': '/tmp/$&{name}.txt', name: '$&{source-file}' });
    expect(result.args).toEqual(['/input/source-file/$&{name}.txt', '/output/$&{name}', '$&{source-file}']);
    const shell = resolveExecution({ ...workflow, execute: { shellScript: 'tool {name} {source-file.stem}', outputDir: '/output' } },
      { 'source-file': '/tmp/$&{name}.txt', name: '$&{source-file}' });
    expect(shell.shellScript).toContain("'$&{source-file}'");
    expect(shell.shellScript).toContain("'$&{name}'");
  });
  it('preserves an unrelated flag when an independent toggle is off', () => {
    const workflow = job([
      { id: 'quiet', label: 'Quiet', type: 'toggle', required: false },
      { id: 'optional', label: 'Optional', type: 'text_input', required: false },
    ], { executable: 'tool', args: ['--keep', '{quiet}', '--label', '{optional}', '--end'], outputDir: '/output' });
    expect(compileExecution(workflow, { quiet: false }).args).toEqual(['--keep', '--end']);
    expect(compileExecution(workflow, { quiet: true, optional: 'value' }).args)
      .toEqual(['--keep', '--quiet', '--label', 'value', '--end']);
  });
  it('does not stage a stale selection hidden by a form condition', () => {
    const workflow = job([
      { id: 'attach', label: 'Attach', type: 'toggle', required: false },
      { ...file, showIf: { stepId: 'attach', equals: true } },
    ], { executable: 'tool', args: ['--from', '{source-file}'], outputDir: '/output' });
    const inputs = { attach: false, 'source-file': '/tmp/previous.txt' };
    const compiled = compileExecution(workflow, inputs);
    expect(compiled.inputBindings).toEqual([]);
    expect(compiled.args).toEqual([]);
    expect(inputs['source-file']).toBe('/tmp/previous.txt');
  });
  it('rejects unknown and unused required file references', () => {
    const dropped = job([file], { executable: 'tool', args: ['/output/{source-file.stem}.txt', '{missing}'], outputDir: '/output' });
    expect(executionProblems(dropped)).toEqual(expect.arrayContaining(['Unknown input {missing}.', 'Unused input {source-file}.']));
    expect(() => compileExecution(dropped, { 'source-file': '/tmp/x.txt' })).toThrow();
    const wrongMount = job([file], { executable: 'tool', args: ['/input/{source-file}'], outputDir: '/output' });
    expect(executionProblems(wrongMount).length).toBeGreaterThan(0);
  });
  it('rejects duplicate ids and invalid output contracts at storage', () => {
    const valid = job([file], { executable: 'tool', args: ['{source-file}'], outputDir: '/output' });
    const validator = new SchemaValidator();
    expect(() => validator.validateForStorage(schema(valid, valid))).toThrow(/duplicate workflow/i);
    expect(() => validator.validateForStorage(schema({ ...valid, steps: [file, file] }))).toThrow(/duplicate step/i);
    for (const extra of [
      { outputPattern: '{forgotten.stem}.txt' }, { executable: '{source-file}' },
      { outputPattern: '../*.txt' }, { outputPattern: '/tmp/*' }, { outputChecks: { magicHex: 'abc' } },
      { outputChecks: { minBytes: -1 } }, { outputChecks: { perInput: 'missing' } },
      { result: 'stdout' as const, outputPattern: '*.txt' },
    ]) {
      expect(() => validator.validateForStorage(schema({ ...valid, execute: { ...valid.execute, ...extra } }))).toThrow();
    }
  });
  it('validates bundled example schemas', () => {
    const validator = new SchemaValidator();
    for (const name of ['ffmpeg', 'imagemagick']) {
      const example = JSON.parse(readFileSync(path.resolve(process.cwd(), '../../schemas/examples', name + '.json'), 'utf8')) as UISchema;
      for (const workflow of example.workflows) expect(executionProblems(workflow), name + ':' + workflow.id).toEqual([]);
      expect(() => validator.validateForStorage(example)).not.toThrow();
    }
  });
});
