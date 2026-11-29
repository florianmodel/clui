import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ExportScreen } from '../src/components/SimpleMode/screens/ExportScreen.js';

const candidate = {
  candidateId: 'yt-dlp-v1', repository: 'yt-dlp/yt-dlp', releaseTag: '2026.01.01', releaseUrl: 'https://github.com/yt-dlp/yt-dlp/releases',
  assetName: 'yt-dlp.exe', size: 1024, format: 'exe' as const, target: 'windows-x64' as const, license: 'Unlicense', licenseUrl: 'https://unlicense.org/',
};

function api(overrides: Record<string, unknown> = {}) {
  return {
    exports: {
      inspect: vi.fn().mockResolvedValue({ ok: true, candidate }), start: vi.fn(), get: vi.fn(),
      list: vi.fn().mockResolvedValue({ ok: true, jobs: [] }), cancel: vi.fn(), save: vi.fn().mockResolvedValue({ ok: true }), onProgress: vi.fn().mockReturnValue(vi.fn()), ...overrides,
    },
    sourceBuilds: { settings: vi.fn().mockResolvedValue({ ok: true }), list: vi.fn().mockResolvedValue({ ok: true, jobs: [] }), refresh: vi.fn(), configure: vi.fn(), start: vi.fn(), cancel: vi.fn(), openRun: vi.fn(), saveWorkflow: vi.fn() },
  };
}

beforeEach(() => { vi.restoreAllMocks(); });

describe('ExportScreen', () => {
  it('ignores an inspect response after the repository input changes', async () => {
    let resolveInspect!: (value: unknown) => void;
    const inspect = vi.fn().mockReturnValue(new Promise((resolve) => { resolveInspect = resolve; }));
    window.electronAPI = api({ inspect }) as unknown as Window['electronAPI'];
    render(<ExportScreen />);
    const input = screen.getByLabelText('GitHub repository');
    fireEvent.change(input, { target: { value: 'other/project' } });
    await act(async () => resolveInspect({ ok: true, candidate }));
    expect(screen.queryByText('Review the release')).toBeNull();
  });

  it('does not let an old list response clobber newer progress', async () => {
    let resolveList!: (value: unknown) => void;
    const list = vi.fn().mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; })).mockResolvedValue({ ok: true, jobs: [] });
    const onProgress = vi.fn().mockReturnValue(vi.fn());
    window.electronAPI = api({ list, onProgress }) as unknown as Window['electronAPI'];
    render(<ExportScreen />);
    const progressJob = { jobId: 'j1', candidate, state: 'complete', sequence: 2, message: 'done', bytesDownloaded: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', verification: 'untested-on-windows' as const };
    await act(async () => onProgress.mock.calls[0][0](progressJob));
    await act(async () => resolveList({ ok: true, jobs: [{ ...progressJob, state: 'downloading', sequence: 1, updatedAt: '2026-01-01T00:00:00Z' }] }));
    expect(screen.getByText('complete')).toBeTruthy();
  });

  it('cleans up the progress listener on unmount and labels zip saves correctly', async () => {
    const cleanup = vi.fn();
    const zipJob = { jobId: 'j2', candidate: { ...candidate, format: 'zip' as const, assetName: 'tool.zip' }, state: 'complete', sequence: 1, message: 'ready', bytesDownloaded: 10, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', verification: 'untested-on-windows' as const };
    const onProgress = vi.fn().mockReturnValue(cleanup);
    window.electronAPI = api({ onProgress, list: vi.fn().mockResolvedValue({ ok: true, jobs: [zipJob] }) }) as unknown as Window['electronAPI'];
    const view = render(<ExportScreen />);
    await act(async () => {});
    expect(screen.getByText('Save ZIP')).toBeTruthy();
    view.unmount();
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
