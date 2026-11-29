import { describe, expect, it, vi } from 'vitest';
import { ReleaseArtifactResolver } from '../ReleaseArtifactResolver.js';

const jsonResponse = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

describe('ReleaseArtifactResolver', () => {
  it('selects only the registered stable asset and generates an id', async () => {
    const fetcher = vi.fn(async (url: string) => jsonResponse(url.includes('/latest') ? { draft: false, prerelease: false, tag_name: 'v1', html_url: 'https://github.com/yt-dlp/yt-dlp/releases/tag/v1', assets: [{ name: 'yt-dlp.exe', size: 10, browser_download_url: 'https://github.com/yt-dlp/yt-dlp/releases/download/v1/yt-dlp.exe', digest: 'sha256:' + 'a'.repeat(64) }] } : {})) as unknown as typeof fetch;
    const candidate = await new ReleaseArtifactResolver(fetcher).inspect('https://github.com/yt-dlp/yt-dlp.git');
    expect(candidate.public.candidateId).toMatch(/^[0-9a-f-]{36}$/); expect(candidate.public.format).toBe('exe');
  });

  it('rejects redirects outside the GitHub allowlist', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/latest') ? jsonResponse({ draft: false, prerelease: false, tag_name: 'v1', html_url: 'https://github.com/yt-dlp/yt-dlp/releases/tag/v1', assets: [{ name: 'yt-dlp.exe', size: 1, browser_download_url: 'https://github.com/yt-dlp/yt-dlp/releases/download/v1/yt-dlp.exe' }] }) : new Response(null, { status: 302, headers: { location: 'https://example.com/payload' } })) as unknown as typeof fetch;
    const candidate = await new ReleaseArtifactResolver(fetcher).inspect('yt-dlp/yt-dlp');
    await expect(candidate && new ReleaseArtifactResolver(fetcher).download(candidate, `/tmp/clui-test-${Date.now()}`, new AbortController().signal, () => {})).rejects.toThrow(/allowlist/);
  });
});
