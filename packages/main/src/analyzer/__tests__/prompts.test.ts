import { describe, it, expect } from 'vitest';
import { buildFixCommandPrompt } from '../prompts/fix-command.js';
import { diagnosticSignals, redactCommandTemplate } from '../../diagnostics.js';
import { SchemaValidator } from '../SchemaValidator.js';
import { buildAddWorkflowPrompt } from '../prompts/add-workflow.js';
import { buildSchemaGenerationPrompt, buildRefinementPrompt } from '../prompts/generate-schema.js';
import { describeExecution, type Workflow, type UISchema, type CapabilityDump } from '@gui-bridge/shared';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const workflow: Workflow = {
  id: 'convert-video',
  name: 'Convert Video',
  description: 'Convert a video file',
  steps: [
    { id: 'input_file', label: 'Input File', type: 'file_input', required: true },
    { id: 'output_format', label: 'Output Format', type: 'dropdown', required: true, options: [] },
    { id: 'quality', label: 'Quality', type: 'number', required: false },
  ],
  execute: {
    executable: 'ffmpeg',
    args: ['-i', '/input/input_file/{input_file}', '-q', '{quality}', '/output/out.{output_format}'],
    outputDir: '/output',
  },
};

const minimalSchema: UISchema = {
  projectId: 'ffmpeg',
  projectName: 'FFmpeg',
  description: 'Video converter',
  version: '1.0.0',
  dockerImage: 'gui-bridge-test--ffmpeg',
  workflows: [workflow],
};

const minimalDump: CapabilityDump = {
  analyzedAt: '2024-01-01T00:00:00Z',
  repoDir: '/tmp/ffmpeg',
  dockerImage: 'gui-bridge-test--ffmpeg',
  stack: { language: 'unknown', framework: 'unknown', keyFiles: [], entrypointConfidence: 0 },
  readme: { description: 'A video tool', usageExamples: [], installInstructions: '', fullContent: '' },
  arguments: [],
  subcommands: [],
  helpText: '',
  introspectionMethod: 'help-parser',
  warnings: [],
};

// ── buildFixCommandPrompt ──────────────────────────────────────────────────────

describe('buildFixCommandPrompt', () => {
  it('keeps the user-facing workflow name out of diagnostics', () => {
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), ['bad-argument']);
    expect(prompt).not.toContain('Convert Video');
  });

  it('includes the original execution config', () => {
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), []);
    expect(prompt).toContain(describeExecution(workflow));
  });

  it('includes all step IDs as available placeholders', () => {
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), []);
    expect(prompt).toContain('input_file');
    expect(prompt).toContain('output_format');
    expect(prompt).toContain('quality');
  });

  it('redacts private literals in the command template', () => {
    const template = redactCommandTemplate('ffmpeg --token=abcdsecret123 -i /Users/alex/private.mov /output/{output_format}');
    const prompt = buildFixCommandPrompt(workflow, template, []);
    expect(prompt).not.toContain('abcdsecret123');
    expect(prompt).not.toContain('/Users/alex/private.mov');
    expect(prompt).toContain('/output/{output_format}');
  });

  it('includes recognized error signals without raw output', () => {
    const error = 'Unknown encoder: h264\nConversion failed! User file: confidential.mp4';
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), diagnosticSignals(error));
    expect(prompt).toContain('bad-argument');
    expect(prompt).not.toContain('confidential.mp4');
    expect(prompt).not.toContain(error);
  });

  it('bounds how much of the output is scanned', () => {
    const output = 'Permission denied. ' + 'x'.repeat(7000) + ' Unknown encoder.';
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), diagnosticSignals(output));
    expect(prompt).not.toContain('permission-denied');
    expect(prompt).toContain('bad-argument');
    expect(prompt).not.toContain('x'.repeat(100));
  });

  it('requests JSON output with execute and explanation fields', () => {
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), []);
    expect(prompt).toContain('"execute"');
    expect(prompt).toContain('"explanation"');
  });

  it('instructs to keep per-step /input/ mounts and /output/ paths', () => {
    const prompt = buildFixCommandPrompt(workflow, describeExecution(workflow), []);
    expect(prompt).toContain('/input/input_file/');
    expect(prompt).toContain('/output/');
  });
});

// ── buildRefinementPrompt ──────────────────────────────────────────────────────

describe('buildRefinementPrompt', () => {
  it('includes the tool name', () => {
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump);
    expect(prompt).toContain('FFmpeg');
  });

  it('includes the current schema as JSON', () => {
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump);
    expect(prompt).toContain('"projectId"');
    expect(prompt).toContain('"convert-video"');
  });

  it('includes user feedback when provided', () => {
    const feedback = 'Let me select multiple files at once';
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump, feedback);
    expect(prompt).toContain(feedback);
  });

  it('uses a generic improve message when no feedback is given', () => {
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump);
    expect(prompt).toContain('review and improve');
  });

  it('includes stack language and framework from the dump', () => {
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump);
    expect(prompt).toContain('unknown');
  });

  it('includes readme description when present', () => {
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump);
    expect(prompt).toContain('A video tool');
  });

  it('instructs to output only JSON', () => {
    const prompt = buildRefinementPrompt(minimalSchema, minimalDump);
    expect(prompt).toContain('Output ONLY');
  });
});

it('shows a valid executable schema and separates file results from printed reports', () => {
  const prompt = buildSchemaGenerationPrompt(minimalDump, 'test');
  const example = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{\n  "projectId"'))) as UISchema;
  expect(() => new SchemaValidator().validateForStorage(example)).not.toThrow();
  expect(example.workflows[0].execute.outputPattern).toBe('*.txt');
  for (const text of [prompt, buildAddWorkflowPrompt('print a report', minimalSchema)]) {
    expect(text).toContain('"result": "stdout"');
    expect(text).toContain('outputPattern');
  }
});
