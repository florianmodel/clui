import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AssistantScreen } from '../src/components/SimpleMode/screens/AssistantScreen.js';
import { t } from '../src/i18n/index.js';

vi.mock('../src/components/SimpleMode/components/VoiceOrb.js', () => ({ VoiceOrb: () => null }));
afterEach(() => vi.unstubAllGlobals());

it('opens a silent listening session on entry and releases the mic on exit', async () => {
  const stop = vi.fn();
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('AudioContext', class {
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
    async close() {}
  });
  vi.stubGlobal('MediaRecorder', class {
    static isTypeSupported() { return true; }
    start() {}
    stop() {}
  });
  const turn = vi.fn().mockResolvedValue({ ok: true, sessionId: 'session' });
  const end = vi.fn().mockResolvedValue({});
  vi.stubGlobal('electronAPI', { assistant: { turn, end } });
  const { unmount } = render(<AssistantScreen autoStart onFindTool={vi.fn()} onOpenPage={vi.fn()}
    onTypeInstead={vi.fn()} onNeedKey={vi.fn()} onCreated={vi.fn()} />);
  await screen.findByText(t('assistant.status.listening'));
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(turn).toHaveBeenCalledExactlyOnceWith({});
  unmount();
  expect(stop).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledWith({ sessionId: 'session' });
});
