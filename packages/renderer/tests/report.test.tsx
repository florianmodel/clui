import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FeedbackSection, ReportProblem } from '../src/components/common/FeedbackSection.js';
import { t } from '../src/i18n/index.js';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const write = vi.fn();
  const openExternal = vi.fn();
  const get = vi.fn().mockResolvedValue({
    runtime: { version: '2.0.0', platform: 'darwin', arch: 'arm64' },
    logPath: '/Users/private',
    records: [{ category: 'install-error', message: 'private', detail: 'private',
      metadata: { signals: ['timeout', 'private'], exitCode: 7 } }],
  });
  vi.stubGlobal('electronAPI', { app: { openExternal }, clipboard: { write }, errorLog: { get } });
  return { write, openExternal, get };
}

it('opens only a reviewed draft and never attaches raw errors or unrelated history', async () => {
  const api = fixture();
  render(<ReportProblem area="command" error="permission denied /Users/private/token" exitCode={3} />);
  expect(api.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(t('feedback.report')));
  await screen.findByText(/darwin/);
  expect(api.openExternal).not.toHaveBeenCalled();
  expect(screen.getByText(t('feedback.privacy'))).toBeTruthy();
  fireEvent.click(screen.getByText(t('feedback.email')));
  const url = new URL(api.openExternal.mock.calls[0][0]);
  expect(url.protocol).toBe('mailto:');
  expect(url.pathname).toBe('support@clui.ai');
  expect(url.searchParams.get('subject')).toBe('CLUI · command');
  expect(url.searchParams.get('body')).toContain('exit=3\r\npermission-denied');
  expect(url.href).not.toMatch(/private|timeout|token/);
});

it('keeps a safe copy available when opening the draft fails', async () => {
  const api = fixture();
  api.openExternal.mockRejectedValue(new Error('private'));
  render(<FeedbackSection />);
  await screen.findByText(/darwin/);
  fireEvent.click(screen.getByText(t('feedback.email')));
  await screen.findByText(t('feedback.unavailable'));
  fireEvent.click(screen.getByText(t('setup.copy')));
  await waitFor(() => expect(api.write).toHaveBeenCalledWith('CLUI 2.0.0 · darwin arm64\ngeneral\ninstall-error · timeout · exit=7'));
});
