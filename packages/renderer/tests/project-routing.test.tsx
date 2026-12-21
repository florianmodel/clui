import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SimpleApp } from '../src/components/SimpleMode/SimpleApp.js';
import { t } from '../src/i18n/index.js';
import { matchCatalogJob } from '@gui-bridge/shared';

afterEach(() => vi.unstubAllGlobals());

it('shows compatibility when a requested job disappeared after the sidebar loaded', async () => {
  const project = { projectId: 'owner--example', owner: 'owner', repo: 'example', status: 'ready', executionMode: 'native' };
  const old = { id: 'old', name: 'Old job', description: '', steps: [], execute: { outputDir: '/output' } };
  const other = { ...old, id: 'other', name: 'Other job' };
  const get = vi.fn().mockResolvedValueOnce({ ok: true, meta: project, schema: { workflows: [old] } })
    .mockResolvedValue({ ok: true, meta: project, schema: { workflows: [other] } });
  vi.stubGlobal('electronAPI', {
    projects: { list: vi.fn().mockResolvedValue({ projects: [project] }), get },
    creations: { list: vi.fn().mockResolvedValue([]) },
    docker: { checkHealth: vi.fn().mockResolvedValue({ ok: false }) },
    on: { dockerStatus: () => () => {}, installProgress: () => () => {} },
  });
  render(<SimpleApp theme="dark" onToggleTheme={vi.fn()} onSwitchToClassic={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Old job' }));
  expect(await screen.findByText(t('setup.compat.title', { name: 'Example' }))).toBeTruthy();
  expect(document.querySelector('form.gf-form')).toBeNull();
});

it('selects the exact catalog job when opening with a task and no workflow id', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  });
  const catalog = matchCatalogJob('convert png to jpg')!;
  const project = { projectId: catalog.projectId, owner: 'imagemagick', repo: 'imagemagick', status: 'ready', executionMode: 'native' };
  const other = { ...catalog.workflow, id: 'other', name: 'Other job' };
  const schema = { projectId: catalog.projectId, projectName: 'ImageMagick', description: '', version: '1',
    dockerImage: '', workflows: [other, catalog.workflow] };
  const get = vi.fn().mockResolvedValueOnce({ ok: true, meta: project, schema })
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValue({ ok: true, meta: project, schema });
  vi.stubGlobal('electronAPI', {
    projects: { list: vi.fn().mockResolvedValue({ projects: [project] }), get,
      getHistory: vi.fn().mockResolvedValue({ ok: true, records: [] }) },
    creations: { list: vi.fn().mockResolvedValue([]) },
    docker: { checkHealth: vi.fn().mockResolvedValue({ ok: false }) },
    config: { get: vi.fn().mockResolvedValue({ hasApiKey: false, config: {} }) },
    on: { dockerStatus: () => () => {}, installProgress: () => () => {}, toolRepair: () => () => {} },
    exec: { preview: vi.fn().mockResolvedValue({ ok: false }) },
    app: { getDesktopPath: vi.fn().mockResolvedValue('/desktop') },
  });
  render(<SimpleApp theme="dark" onToggleTheme={vi.fn()} onSwitchToClassic={vi.fn()} />);
  const input = screen.getByRole('textbox', { name: t('assistant.home.title') });
  fireEvent.change(input, { target: { value: 'convert png to jpg' } });
  fireEvent.submit(input.closest('form')!);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.start') }));
  await waitFor(() => expect(document.querySelector('form.gf-form')?.getAttribute('data-workflow-id')).toBe(catalog.workflow.id));
});
