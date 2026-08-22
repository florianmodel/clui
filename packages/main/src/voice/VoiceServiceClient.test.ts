import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceServiceClient } from './VoiceServiceClient.js';

describe('VoiceServiceClient', () => {
  afterEach(() => vi.restoreAllMocks());

  it('rejects non-loopback service URLs', () => {
    expect(() => new VoiceServiceClient('http://0.0.0.0:8456')).toThrow('127.0.0.1');
    expect(() => new VoiceServiceClient('https://127.0.0.1:8456')).toThrow('127.0.0.1');
  });

  it('reports service health without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    await expect(new VoiceServiceClient().checkHealth()).resolves.toEqual({
      ok: true,
      serviceUrl: 'http://127.0.0.1:8456',
    });
  });

  it('validates job IDs before making a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(new VoiceServiceClient().getTranscription('../secret')).rejects.toThrow('Invalid');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
