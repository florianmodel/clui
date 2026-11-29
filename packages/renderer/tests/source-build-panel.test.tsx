import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { SourceBuildPanel } from '../src/components/SimpleMode/screens/SourceBuildPanel.js';

function setup(overrides: Record<string, unknown> = {}) {
  const sourceBuilds = {
    settings: vi.fn().mockResolvedValue({ ok: true, settings: { repository: 'me/builds', ref: 'main', hasToken: true } }),
    list: vi.fn().mockResolvedValue({ ok: true, jobs: [{ jobId: 'b1', recipe: 'yt-dlp', repository: 'me/builds', commit: 'a'.repeat(40), state: 'running', message: 'queued', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }] }),
    refresh: vi.fn().mockResolvedValue({ ok: true, job: { jobId: 'b1', recipe: 'yt-dlp', repository: 'me/builds', commit: 'a'.repeat(40), state: 'running', message: 'still running', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z' } }),
    configure: vi.fn(), start: vi.fn(), cancel: vi.fn(), openRun: vi.fn(), saveWorkflow: vi.fn(), ...overrides,
  };
  window.electronAPI = { sourceBuilds, exports: { list: vi.fn().mockResolvedValue({ ok: true, jobs: [] }), onProgress: vi.fn().mockReturnValue(vi.fn()) } } as unknown as Window['electronAPI'];
  return sourceBuilds;
}

beforeEach(() => { vi.restoreAllMocks(); });

describe('SourceBuildPanel', () => {
  it('refreshes active jobs through the backend and handles a failed refresh', async () => {
    const sourceBuilds = setup({ refresh: vi.fn().mockRejectedValue(new Error('temporary outage')) });
    render(<SourceBuildPanel />);
    await act(async () => {});
    expect(sourceBuilds.refresh).toHaveBeenCalledWith({ jobId: 'b1' });
    expect(screen.getByText('running')).toBeTruthy();
  });

  it('treats unavailable first-run settings as normal', async () => {
    const sourceBuilds = setup({ settings: vi.fn().mockResolvedValue({ ok: true }), list: vi.fn().mockResolvedValue({ ok: true, jobs: [] }) });
    render(<SourceBuildPanel />);
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sourceBuilds.settings).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Save clui-windows-build.yml' }));
  });
});
