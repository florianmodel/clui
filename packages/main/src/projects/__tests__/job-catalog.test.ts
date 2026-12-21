import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CATALOG_JOBS, catalogSchema, matchCatalogJob, resolveExecution } from '@gui-bridge/shared';
import { SchemaValidator } from '../../analyzer/SchemaValidator.js';
import { sampleExtensions, writeSampleFile } from '../SampleFiles.js';

describe('local job catalog', () => {
  it('validates every schema and resolves safe argv with an available sample', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clui-catalog-test-'));
    try {
      const validator = new SchemaValidator();
      expect(CATALOG_JOBS.length).toBeGreaterThanOrEqual(30);
      expect(CATALOG_JOBS.length).toBeLessThanOrEqual(50);
      for (const project of new Set(CATALOG_JOBS.map(job => job.projectId))) {
        const schema = catalogSchema(project)!;
        expect(validator.validate(schema)).toEqual([]);
        expect(validator.findDangerousWorkflowIds(schema)).toEqual([]);
        expect(new Set(schema.workflows.map(w => w.id)).size).toBe(schema.workflows.length);
      }
      for (const { workflow } of CATALOG_JOBS.filter(job => job.workflow.id !== 'pdf_merge')) {
        const ext = workflow.steps[0].accept!;
        expect(sampleExtensions()).toContain(ext);
        const file = writeSampleFile(ext, dir)!;
        expect(statSync(file).size).toBeGreaterThan(0);
        const resolved = resolveExecution(workflow, { file });
        expect(resolved.mode).toBe('argv');
        expect(resolved.executable).toBeTruthy();
        expect(resolved.args?.join(' ')).not.toMatch(/\\{[^}]+\\}/);
        expect(resolved.inputBindings).toHaveLength(1);
        expect(workflow.execute.outputChecks?.minBytes).toBeGreaterThan(0);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('matches complete supported requests, including direction and case', () => {
    const examples: Array<[string, string]> = [
      ['convert mov to mp4', 'video_mp4'],
      ['convert a mov video to mp4', 'video_mp4'],
      ['convert mp4 to webm', 'video_webm'],
      ['convert a video to webm', 'video_webm'],
      ['convert mp4 to mkv', 'video_mkv'],
      ['convert mp4 to mov', 'video_mov'],
      ['compress video', 'video_small'],
      ['make an mp4 smaller', 'video_small'],
      ['resize video to 720p', 'video_720'],
      ['convert video to gif', 'video_gif'],
      ['convert mp4 to gif', 'video_gif'],
      ['extract a frame from video', 'video_frame'],
      ['save the first video frame', 'video_frame'],
      ['convert wav to mp3', 'audio_mp3'],
      ['convert audio to mp3', 'audio_mp3'],
      ['convert mp3 to wav', 'audio_wav'],
      ['convert audio to wav', 'audio_wav'],
      ['convert wav to flac', 'audio_flac'],
      ['convert wav to ogg', 'audio_ogg'],
      ['convert wav to m4a', 'audio_m4a'],
      ['extract mp3 from video', 'extract_mp3'],
      ['extract audio from video', 'extract_mp3'],
      ['convert png to jpg', 'png_jpg'],
      ['convert png to jpeg', 'png_jpg'],
      ['convert jpg to png', 'jpg_png'],
      ['convert jpeg to png', 'jpg_png'],
      ['convert png to webp', 'png_webp'],
      ['convert jpg to webp', 'jpg_webp'],
      ['convert jpeg to webp', 'jpg_webp'],
      ['convert webp to png', 'webp_png'],
      ['resize png', 'png_small'],
      ['resize a png to half size', 'png_small'],
      ['compress jpg', 'jpg_small'],
      ['compress jpeg', 'jpg_small'],
      ['make png grayscale', 'png_gray'],
      ['rotate jpg 90 degrees', 'jpg_rotate'],
      ['rotate jpeg 90 degrees', 'jpg_rotate'],
      ['convert png to gif', 'png_gif'],
      ['convert markdown to html', 'md_html'],
      ['convert html to markdown', 'html_md'],
      ['convert markdown to word', 'md_docx'],
      ['convert markdown to docx', 'md_docx'],
      ['convert word to markdown', 'docx_md'],
      ['convert docx to markdown', 'docx_md'],
      ['convert docx to text', 'docx_txt'],
      ['extract text from word', 'docx_txt'],
      ['convert markdown to text', 'md_txt'],
      ['convert html to text', 'html_txt'],
      ['convert text to html', 'txt_html'],
      ['extract text from png', 'png_text'],
      ['extract text from jpeg', 'jpg_text'],
      ['convert pdf to word', 'pdf_docx'],
      ['convert csv to json', 'csv_json'],
      ['convert json to csv', 'json_csv'],
      ['convert word to html', 'docx_html'],
      ['convert html to word', 'html_docx'],
      ['convert text to markdown', 'txt_md'],
      ['convert markdown to epub', 'md_epub'],
      ['convert epub to text', 'epub_txt'],
      ['merge pdf files', 'pdf_merge'],
      ['merge two pdfs', 'pdf_merge'],
      ['merge pdfs', 'pdf_merge'],
      ['split pdf', 'pdf_split'],
      ['split pdf into pages', 'pdf_split'],
      ['split pdf pages', 'pdf_split'],
    ];
    for (const [query, id] of examples) {
      const match = matchCatalogJob('Please ' + query.toUpperCase() + '!');
      expect(match?.workflow.id, query).toBe(id);
      expect(catalogSchema(match!.projectId.toUpperCase(), query)?.workflows[0].id).toBe(id);
    }
    expect(matchCatalogJob('convert mp4 to mov')?.workflow.id).toBe('video_mov');
    for (const query of ['convert webm to mp4', 'convert jpeg to pdf', 'convert json to xlsx', 'convert png to jpg and resize', 'convert audio', '']) {
      expect(matchCatalogJob(query)).toBeUndefined();
      if (query) expect(catalogSchema('imagemagick--imagemagick', query)).toBeNull();
    }
    expect(catalogSchema('ffmpeg--ffmpeg', 'convert png to jpg')).toBeNull();
    expect(catalogSchema('unknown--tool')).toBeNull();
  });

  it('resolves both required PDF inputs independently', () => {
    const workflow = matchCatalogJob('merge two pdfs')!.workflow;
    expect(workflow.steps.map(step => [step.id, step.type, step.required, step.accept])).toEqual([
      ['file', 'file_input', true, '.pdf'],
      ['second', 'file_input', true, '.pdf'],
    ]);
    const resolved = resolveExecution(workflow, { file: '/tmp/first.pdf', second: '/tmp/second.pdf' });
    expect(resolved.mode).toBe('argv');
    expect(resolved.args).toEqual(['--empty', '--pages', '/input/file/first.pdf', '/input/second/second.pdf', '--', '/output/merged.pdf']);
    expect(resolved.inputBindings).toHaveLength(2);
    expect(workflow.execute.outputChecks).toEqual({ minBytes: 1, magicHex: '255044462d' });
  });

  it.runIf(existsSync('/opt/homebrew/bin/qpdf'))('runs merge and split against the installed qpdf', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clui-qpdf-test-'));
    try {
      const sample = writeSampleFile('.pdf', dir)!;
      const second = join(dir, 'second.pdf');
      copyFileSync(sample, second);
      const merge = matchCatalogJob('merge pdf files')!.workflow;
      const resolved = resolveExecution(merge, { file: sample, second });
      const args = resolved.args!.map(arg => arg.startsWith('/input/file/') ? sample :
        arg.startsWith('/input/second/') ? second :
          arg.startsWith('/output/') ? join(dir, 'merged.pdf') : arg);
      execFileSync('/opt/homebrew/bin/qpdf', args);
      const merged = join(dir, 'merged.pdf');
      expect(execFileSync('/opt/homebrew/bin/qpdf', ['--show-npages', merged], { encoding: 'utf8' }).trim()).toBe('2');
      const split = matchCatalogJob('split pdf')!.workflow;
      const splitArgs = resolveExecution(split, { file: merged }).args!.map(arg =>
        arg.startsWith('/input/file/') ? merged : arg.startsWith('/output/') ? join(dir, 'page-%d.pdf') : arg);
      execFileSync('/opt/homebrew/bin/qpdf', splitArgs);
      expect(statSync(join(dir, 'page-1.pdf')).size).toBeGreaterThan(0);
      expect(statSync(join(dir, 'page-2.pdf')).size).toBeGreaterThan(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

import { NativeExecutor } from '../../executor/NativeExecutor.js';

// Opt in on machines with the relevant tools installed.
it.skipIf(!process.env.CLUI_CATALOG_INTEGRATION)('runs available local recipes without network', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clui-catalog-integration-'));
  const selected = (process.env.CLUI_CATALOG_INTEGRATION ?? '').split(',');
  try {
    for (const { projectId, workflow } of CATALOG_JOBS) {
      if (!selected.includes(projectId)) continue;
      const file = writeSampleFile(workflow.steps[0].accept, dir)!;
      const inputs = Object.fromEntries(workflow.steps.map(step => [step.id, file]));
      const resolved = resolveExecution(workflow, inputs);
      const result = await new NativeExecutor().run(resolved, {
        workflow, inputBindings: resolved.inputBindings, outputDir: dir, allowNetwork: false, timeoutMs: 60_000,
      }, (stream, line) => { if (process.env.CLUI_CATALOG_LOG) process.stdout.write(stream + ': ' + line + '\\n'); });
      expect(result.exitCode, workflow.id).toBe(0);
      expect(result.outputFiles.length, workflow.id).toBeGreaterThan(0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 300_000);
