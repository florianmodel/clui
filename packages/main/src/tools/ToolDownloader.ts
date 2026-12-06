import { createHash } from 'crypto';
import type { ManagedToolAsset } from './ManagedToolRegistry.js';
import { MAX_TOOL_DOWNLOAD_BYTES } from './ToolArchive.js';

type FetchLike = typeof fetch;

/**
 * GitHub release downloads redirect to these asset hosts; Node.js runtimes come
 * from nodejs.org. Nothing else is followed.
 */
const DOWNLOAD_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'nodejs.org']);
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

function assertAllowedUrl(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !DOWNLOAD_HOSTS.has(parsed.hostname)) {
    throw new Error('Tool download was redirected outside the allowed download hosts');
  }
}

/**
 * Download a pinned asset fully into memory and return it only if its size
 * and SHA-256 match the pins. Redirects are followed by hand so every hop is
 * checked against the host allowlist.
 */
export async function downloadPinnedAsset(
  asset: ManagedToolAsset,
  signal: AbortSignal,
  onBytes: (received: number, total: number) => void = () => {},
  fetcher: FetchLike = fetch,
): Promise<Buffer> {
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_TOOL_DOWNLOAD_BYTES) {
    throw new Error('Tool download has an invalid pinned size');
  }
  if (!/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('Tool download has an invalid pinned checksum');

  let current = asset.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertAllowedUrl(current);
    const response = await fetcher(current, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
      headers: { 'User-Agent': 'clui/1.0' },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Tool download redirect has no destination');
      current = new URL(location, current).toString();
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`Tool download failed (HTTP ${response.status})`);

    const declared = response.headers.get('content-length');
    if (declared !== null && Number(declared) !== asset.size) {
      throw new Error('Tool download size does not match the expected size');
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      if (signal.aborted) { await reader.cancel(); throw new Error('Tool download canceled'); }
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > asset.size) { await reader.cancel(); throw new Error('Tool download is larger than expected'); }
      chunks.push(Buffer.from(part.value));
      onBytes(total, asset.size);
    }
    if (total !== asset.size) throw new Error('Tool download is incomplete');

    const data = Buffer.concat(chunks);
    const digest = createHash('sha256').update(data).digest('hex');
    if (digest !== asset.sha256) throw new Error('Tool download failed its checksum — the file was not installed');
    return data;
  }
  throw new Error('Tool download redirected too many times');
}
