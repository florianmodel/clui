import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectMeta, UISchema, Workflow } from '@gui-bridge/shared';
import { GuidedForm } from '../src/components/SimpleMode/screens/GuidedForm.js';
import { testedAlternative, transferFiles } from '../src/components/SimpleMode/alternatives.js';
import { I18nProvider } from '../src/i18n/index.js';

const workflow: Workflow = {
  id: 'a', name: 'Convert PDF to Word', description: 'Create a Word document from a PDF.',
  steps: [{ id: 'source', label: 'PDF File', type: 'file_input', required: true, accept: '.pdf,.PDF,application/pdf' }],
  execute: { executable: 'test', args: ['{source}', '/output/{source.stem}.docx'], outputDir: '/output' },
};
const schema: UISchema = {
  projectId: 'original', projectName: 'Converter', description: '', version: '1',
  dockerImage: '', workflows: [workflow],
};
afterEach(() => vi.unstubAllGlobals());

it('shows a German recovery screen for a previously failed English job without running anything', async () => {
  const onAlternative = vi.fn();
  const run = vi.fn();
  vi.stubGlobal('electronAPI', {
    config: { get: async () => ({ config: { language: 'de' } }) },
    on: { toolRepair: () => () => {} }, exec: { schemaRun: run },
  });
  render(<I18nProvider><GuidedForm schema={schema} projectId="original" onAlternative={onAlternative}
    initialDestination="/results" sampleError="Failed on a sample file. Unknown input format 'pdf'" onBack={vi.fn()} onNeedKey={vi.fn()}
    onResult={vi.fn()} /></I18nProvider>);
  expect(await screen.findByText('PDF in DOCX umwandeln')).toBeTruthy();
  expect(screen.getByText('Converter kann dieses Dateiformat nicht lesen.')).toBeTruthy();
  expect(screen.queryByText(/Convert PDF|Create a Word|PDF File|Nochmal versuchen/)).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Details' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Anderes Werkzeug wählen' }));
  expect(onAlternative).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});

it('only suggests an installed conversion in the same direction with passing sample evidence', () => {
  const project = (id: string, status: string) => ({
    projectId: id, status: 'ready', verification: { checks: [{ id: 'smoke:a', status }] },
  }) as ProjectMeta;
  const projects = [project('original', 'passed'), project('unknown', 'skipped'), project('reverse', 'passed'), project('other', 'passed')];
  const reverse = { ...workflow, steps: [{ ...workflow.steps[0], accept: '.docx' }], execute: { ...workflow.execute, args: ['{source}', '/output/{source.stem}.pdf'] } };
  const schemas = new Map(projects.map(p => [p.projectId, p.projectId === 'reverse' ? { ...schema, workflows: [reverse] } : schema]));
  expect(testedAlternative(workflow, ['original'], projects, schemas)).toEqual({ projectId: 'other', workflowId: 'a' });
  const report = { ...workflow, name: 'Create a report' };
  expect(testedAlternative(report, ['original'], projects, schemas)).toBeUndefined();
  expect(testedAlternative(workflow, ['original', 'other'], projects, schemas)).toBeUndefined();
});

it('carries only file paths into compatible, unambiguous fields', () => {
  expect(transferFiles(workflow, ['a.PDF'])).toEqual({ source: 'a.PDF' });
  expect(transferFiles(workflow, ['x.txt'])).toBeUndefined();
  expect(transferFiles(workflow, ['a.pdf', 'b.pdf'])).toBeUndefined();
  expect(transferFiles({ ...workflow, steps: [...workflow.steps, ...workflow.steps] }, ['a.pdf'])).toBeUndefined();
});
