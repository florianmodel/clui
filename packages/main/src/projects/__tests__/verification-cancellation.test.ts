import { describe, expect, it, vi } from 'vitest';
import type { CapabilityDump, UISchema, Workflow } from '@gui-bridge/shared';
import type { IExecutor } from '../../executor/IExecutor.js';
import type { ILLMClient } from '../../analyzer/LLMClient.js';
import { WorkflowVerifier } from '../WorkflowVerifier.js';
import { Analyzer } from '../../analyzer/Analyzer.js';
import { NativeAnalyzer } from '../../analyzer/NativeAnalyzer.js';
import { OpenAIClient } from '../../analyzer/OpenAIClient.js';
import { LLMClient } from '../../analyzer/LLMClient.js';

vi.mock('../../analyzer/SchemaCache.js', () => ({
  SchemaCache: class { static buildKey() { return 'test'; } },
}));

const workflow: Workflow = {
  id: 'one', name: 'One', description: '',
  steps: [{ id: 'files', label: 'Files', type: 'file_input', multiple: true, required: true }],
  execute: { executable: 'tool', args: ['/input/files/*'], outputDir: '/output' },
};
const schema: UISchema = {
  projectId: 'test', projectName: 'Test', description: '', version: '1', dockerImage: 'test', workflows: [workflow],
};
const dump: CapabilityDump = {
  analyzedAt: '', repoDir: '/tmp/test', dockerImage: 'test',
  stack: { language: 'unknown', framework: 'unknown', keyFiles: [], entrypointConfidence: 0 },
  readme: { usageExamples: [], installInstructions: '', fullContent: '' },
  arguments: [], subcommands: [], helpText: '', introspectionMethod: 'help-parser', warnings: [],
};
const exec = { capture: async () => ({ exitCode: 0, stdout: 'help', stderr: '' }) } as unknown as IExecutor;

describe('verification and cancellation', () => {
  it('rejects newline commands and command substitutions in loop sources', async () => {
    const scripts = [
      'for f in /input/files/*; do tool "$f"\nother "$f"; done',
      'for f in /input/files/$(id); do tool "$f"; done',
      'for f in /input/files/*; do tool "$f"; done',
    ];
    const workflows = scripts.map((shellScript, n) => ({
      ...workflow, id: String(n), execute: { shellScript, outputDir: '/output' },
    }));
    const report = await new WorkflowVerifier().verify({ ...schema, workflows }, exec, ['tool']);
    expect(report.checks.filter(c => c.id.startsWith('workflow:')).map(c => c.status)).toEqual(['failed', 'failed', 'passed']);
  });
  it.each([
    ['passed', 'verified', 'passed'],
    ['skipped', 'compatible', 'skipped'],
    ['failed', 'unsupported', 'failed'],
  ] as const)('reports catalog sample %s as %s', async (sample, tier, rowStatus) => {
    const verifier = new WorkflowVerifier();
    const report = await verifier.verify(schema, exec, ['tool']);
    report.checks.push({ id: 'smoke:one', label: 'One', status: sample, detail: '' });
    expect(verifier.assignTier({ schemaSource: 'catalog' }, report, true).tier).toBe(tier);
    expect(report.checks.find(c => c.id === 'fixture-smoke-test')).toMatchObject({
      label: 'Built-in sample tests', status: rowStatus,
    });
  });
  it('requires every catalog sample and preserves registry fixture semantics', async () => {
    const verifier = new WorkflowVerifier();
    const report = await verifier.verify({ ...schema, workflows: [workflow, { ...workflow, id: 'two' }] }, exec, ['tool'], true);
    report.checks.push({ id: 'smoke:one', label: 'One', status: 'passed', detail: '' });
    expect(verifier.assignTier({ schemaSource: 'catalog' }, report, true).tier).toBe('compatible');
    expect(report.checks.find(c => c.id === 'fixture-smoke-test')?.status).toBe('skipped');
    report.checks.push({ id: 'smoke:two', label: 'Two', status: 'passed', detail: '' });
    expect(verifier.assignTier({ schemaSource: 'catalog' }, report, true).tier).toBe('verified');
    const registry = await verifier.verify(schema, exec, ['tool'], true);
    expect(verifier.assignTier({ schemaSource: 'registry' }, registry, true).tier).toBe('verified');
    const untested = await verifier.verify(schema, exec, ['tool'], false);
    expect(verifier.assignTier({ schemaSource: 'registry' }, untested, true).tier).toBe('compatible');
    untested.checks.push({ id: 'smoke:one', label: 'One', status: 'failed', detail: '' });
    expect(verifier.assignTier({ schemaSource: 'registry' }, untested, true).tier).toBe('unsupported');
  });
  it('passes cancellation to generation and does not save a late response', async () => {
    const controller = new AbortController();
    const analyzer = new Analyzer({} as never, '');
    const save = vi.fn();
    const saveDump = vi.fn();
    (analyzer as unknown as { schemaCache: unknown }).schemaCache = { get: () => null, save, saveDump };
    vi.spyOn(analyzer, 'analyze').mockResolvedValue(dump);
    const generateUISchema = vi.fn(async () => {
      controller.abort();
      return { schema, warnings: [] };
    });
    await expect(analyzer.analyzeAndGenerate('/tmp/test', 'test', { generateUISchema } as unknown as ILLMClient,
      () => {}, undefined, undefined, controller.signal)).rejects.toThrow();
    expect(generateUISchema).toHaveBeenCalledWith(dump, 'test', undefined, controller.signal);
    expect(save).not.toHaveBeenCalled();
  });
  it('does not send an aborted OpenAI request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const signal = AbortSignal.abort();
    try {
      await expect(OpenAIClient.forOpenRouter('key').generateUISchema(dump, 'test', undefined, signal)).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it('forwards cancellation to the Anthropic request', async () => {
    const client = new LLMClient('key');
    const controller = new AbortController();
    const create = vi.fn(async (_body: unknown, options: { signal: AbortSignal }) => {
      controller.abort();
      options.signal.throwIfAborted();
      throw new Error('Unexpected request');
    });
    (client as unknown as { client: unknown }).client = { messages: { create } };
    const signal = controller.signal;
    await expect(client.generateUISchema(dump, 'test', undefined, signal)).rejects.toThrow();
    expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ signal }));
  });
  it('does not request Anthropic generation after cancellation', async () => {
    const client = new LLMClient('key');
    const create = vi.fn();
    (client as unknown as { client: unknown }).client = { messages: { create } };
    await expect(client.generateUISchema(dump, 'test', undefined, AbortSignal.abort())).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
  it('does not save a late refinement after cancellation', async () => {
    const controller = new AbortController();
    const analyzer = new Analyzer({} as never, '');
    const save = vi.fn();
    (analyzer as unknown as { schemaCache: unknown }).schemaCache = { getDump: () => dump, save };
    const refineUISchema = vi.fn(async () => { controller.abort(); return schema; });
    await expect(analyzer.refineSchema('/tmp/test', 'test', schema, { refineUISchema } as unknown as ILLMClient,
      () => {}, undefined, undefined, controller.signal)).rejects.toThrow();
    expect(refineUISchema).toHaveBeenCalledWith(schema, dump, 'test', undefined, controller.signal);
    expect(save).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform === 'win32')('stops native introspection and removes its abort listener', async () => {
    const analyzer = new NativeAnalyzer('');
    const capture = analyzer as unknown as { captureOutput(cmd: string[], ms: number, signal: AbortSignal): Promise<{ exitCode: number }> };
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const result = capture.captureOutput([process.execPath, '-e', 'setInterval(() => {}, 1000)'], 10_000, controller.signal);
    setTimeout(() => controller.abort(), 50);
    expect((await result).exitCode).not.toBe(0);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
