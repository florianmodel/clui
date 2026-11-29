import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { dirname } from 'path';
import { sha256, MAX_ARTIFACT_BYTES, validatePeX64, validateZip } from './ArtifactValidation';
import { findArtifactSupport } from './ArtifactSupportRegistry';
import type { ExportCandidate } from '@gui-bridge/shared';

export interface ResolvedExportCandidate { public: ExportCandidate; downloadUrl: string; expectedExecutable: string }
type FetchLike = typeof fetch;
const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'api.github.com']);

export class ReleaseArtifactResolver {
  constructor(private readonly fetcher: FetchLike = fetch) {}

  async inspect(repository: string): Promise<ResolvedExportCandidate> {
    const entry = findArtifactSupport(repository); if (!entry) throw new Error('Repository is not supported for Windows x64 release export');
    const normalized = entry.repository;
    const [owner, repo] = normalized.split('/');
    const response = await this.fetcher(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'clui/1.0', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(10_000) });
    if (response.status === 403 || response.status === 429) throw new Error('GitHub rate limit exceeded');
    if (!response.ok) throw new Error(`GitHub release lookup failed: ${response.status}`);
    const release = await response.json() as { draft?: boolean; prerelease?: boolean; tag_name?: string; html_url?: string; assets?: Array<{ name?: string; size?: number; browser_download_url?: string; digest?: string }> };
    if (release.draft || release.prerelease || !release.tag_name || !release.html_url || !Array.isArray(release.assets)) throw new Error('GitHub returned invalid release metadata');
    const assets = release.assets.filter((a) => { const size = a.size; return typeof a.name === 'string' && entry.asset.test(a.name) && typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= MAX_ARTIFACT_BYTES && typeof a.browser_download_url === 'string'; });
    if (assets.length !== 1) throw new Error(assets.length ? 'Release has ambiguous supported assets' : 'Release has no supported Windows x64 asset');
    const asset = assets[0] as { name: string; size: number; browser_download_url: string; digest?: string }; if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(asset.browser_download_url)) throw new Error('Release asset URL is not an official GitHub download URL');
    if (asset.digest && !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) throw new Error('GitHub returned an invalid SHA-256 digest');
    const candidate: ExportCandidate = { candidateId: randomUUID(), repository: normalized, releaseTag: release.tag_name, releaseUrl: release.html_url, assetName: asset.name, size: asset.size, format: entry.format, target: 'windows-x64', upstreamDigest: asset.digest?.replace(/^sha256:/i, ''), license: entry.license, licenseUrl: entry.licenseUrl };
    return { public: candidate, downloadUrl: asset.browser_download_url, expectedExecutable: entry.expectedExecutable };
  }

  async download(candidate: ResolvedExportCandidate, destination: string, signal: AbortSignal, onBytes: (n: number) => void): Promise<{ sha256: string }> {
    const data = await this.fetchBytes(candidate.downloadUrl, signal, candidate.public.size, onBytes);
    const digest = sha256(data); if (candidate.public.upstreamDigest && digest.toLowerCase() !== candidate.public.upstreamDigest.toLowerCase()) throw new Error('Downloaded artifact SHA-256 does not match GitHub digest');
    if (signal.aborted) throw new Error('Artifact download canceled');
    if (candidate.public.format === 'exe') validatePeX64(data); else await validateZip(data, candidate.expectedExecutable);
    if (signal.aborted) throw new Error('Artifact download canceled');
    await fs.mkdir(dirname(destination), { recursive: true });
    if (signal.aborted) throw new Error('Artifact download canceled');
    await fs.writeFile(destination, data, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => { if (e.code === 'EEXIST') throw new Error('Destination already exists'); throw e; });
    return { sha256: digest };
  }

  private async fetchBytes(url: string, signal: AbortSignal, expectedSize: number, onBytes: (n: number) => void): Promise<Buffer> {
    let current = url;
    for (let i = 0; i < 5; i++) {
      const parsed = new URL(current); if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !HOSTS.has(parsed.hostname)) throw new Error('Download URL is outside the GitHub asset allowlist');
      const response = await this.fetcher(current, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), headers: { 'User-Agent': 'clui/1.0' } });
      if (response.status >= 300 && response.status < 400) { const location = response.headers.get('location'); if (!location) throw new Error('GitHub redirect has no location'); current = new URL(location, current).toString(); continue; }
      if (!response.ok || !response.body) throw new Error(`Artifact download failed: ${response.status}`);
      const length = Number(response.headers.get('content-length') ?? expectedSize); if (!Number.isSafeInteger(length) || length <= 0 || length !== expectedSize || length > MAX_ARTIFACT_BYTES) throw new Error('Artifact size does not match release metadata');
      const reader = response.body.getReader(); const chunks: Buffer[] = []; let total = 0;
      while (true) { if (signal.aborted) { await reader.cancel(); throw new Error('Artifact download canceled'); } const part = await reader.read(); if (part.done) break; total += part.value.byteLength; if (total > MAX_ARTIFACT_BYTES || total > expectedSize) { await reader.cancel(); throw new Error('Artifact exceeds declared size limit'); } chunks.push(Buffer.from(part.value)); onBytes(total); }
      if (total !== expectedSize) throw new Error('Downloaded artifact size does not match release metadata');
      return Buffer.concat(chunks);
    }
    throw new Error('Too many GitHub download redirects');
  }
}
