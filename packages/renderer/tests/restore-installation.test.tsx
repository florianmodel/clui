import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectMeta } from '@gui-bridge/shared';
import { ProjectLibrary } from '../src/components/ProjectLibrary/ProjectLibrary.js';
import { Sidebar } from '../src/components/SimpleMode/components/Sidebar.js';
import { t } from '../src/i18n/index.js';

afterEach(() => vi.unstubAllGlobals());

it('offers restore only for projects with a saved installation in Simple mode', () => {
  const restore = vi.fn();
  const thing = { key: 'job:a', kind: 'job' as const, title: 'Convert', icon: 'tool' as const, projectId: 'a' };
  const props = { things: [thing], isHomeActive: true, onNew: vi.fn(), onOpenThing: vi.fn(),
    onRemoveThing: vi.fn(), onRestoreThing: restore, onShowThingFile: vi.fn(), onOpenSettings: vi.fn() };
  const { rerender } = render(<Sidebar {...props} rollbackProjects={new Set()} />);
  fireEvent.click(screen.getByRole('button', { name: t('shell.sidebar.more', { name: 'Convert' }) }));
  expect(screen.queryByRole('menuitem', { name: t('shell.restore.action') })).toBeNull();
  rerender(<Sidebar {...props} rollbackProjects={new Set(['a'])} />);
  fireEvent.click(screen.getByRole('menuitem', { name: t('shell.restore.action') }));
  expect(restore).toHaveBeenCalledWith(thing);
});

it('requires confirmation and reports restore failures in Classic mode', async () => {
  const confirm = vi.fn().mockResolvedValueOnce({ confirmed: false }).mockResolvedValue({ confirmed: true });
  vi.stubGlobal('electronAPI', { dialog: { confirm } });
  const rollback = vi.fn().mockResolvedValue({ ok: false, error: 'Backup unavailable' });
  const project = { projectId: 'a', repo: 'Example', status: 'ready', canRollback: true } as ProjectMeta;
  render(<ProjectLibrary projects={[project]} view={{ type: 'project', projectId: 'a' }}
    onNavigate={vi.fn()} onUninstall={vi.fn()} onOpenFolder={vi.fn()} onGenerateUi={vi.fn()} onRollback={rollback} />);
  function openRestore() {
    fireEvent.click(screen.getByTitle('Options'));
    fireEvent.click(screen.getByRole('button', { name: 'Restore previous installation' }));
  }
  openRestore();
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(rollback).not.toHaveBeenCalled();
  openRestore();
  await waitFor(() => expect(rollback).toHaveBeenCalledWith('a'));
  expect((await screen.findByRole('alert')).textContent).toContain('Backup unavailable');
});

import { SimpleApp } from '../src/components/SimpleMode/SimpleApp.js';

it('requires confirmation and reports the result in Simple mode', async () => {
  const confirm = vi.fn().mockResolvedValueOnce({ confirmed: false }).mockResolvedValue({ confirmed: true });
  const rollback = vi.fn().mockResolvedValueOnce({ ok: false, error: 'Backup unavailable' }).mockResolvedValue({ ok: true });
  const project = { projectId: 'a', repo: 'Example', status: 'ready', canRollback: true, executionMode: 'native' } as ProjectMeta;
  const workflow = { id: 'convert', name: 'Convert', description: 'Convert', steps: [], execute: { outputDir: '/output' } };
  vi.stubGlobal('electronAPI', {
    projects: { list: vi.fn().mockResolvedValue({ projects: [project] }),
      get: vi.fn().mockResolvedValue({ ok: true, schema: { workflows: [workflow] } }), rollback },
    creations: { list: vi.fn().mockResolvedValue([]) },
    docker: { checkHealth: vi.fn().mockResolvedValue({ ok: false }) },
    on: { dockerStatus: vi.fn(() => () => {}), installProgress: vi.fn(() => () => {}) },
    dialog: { confirm },
  });
  render(<SimpleApp theme="dark" onToggleTheme={vi.fn()} onSwitchToClassic={vi.fn()} />);
  const more = await screen.findByRole('button', { name: t('shell.sidebar.more', { name: 'Convert' }) });
  async function restore() {
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: t('shell.restore.action') }));
  }
  await restore();
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(rollback).not.toHaveBeenCalled();
  await restore();
  expect((await screen.findByRole('alert')).textContent).toContain('Backup unavailable');
  await restore();
  await waitFor(() => expect(screen.getByText(t('shell.restore.success'))).toBeTruthy());
  expect(rollback).toHaveBeenCalledTimes(2);
  expect(rollback).toHaveBeenCalledWith({ projectId: 'a' });
});
