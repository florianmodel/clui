export interface ArtifactSupportEntry {
  repository: string;
  license: string;
  licenseUrl: string;
  asset: RegExp;
  format: 'exe' | 'zip';
  expectedExecutable: string;
}

/** Explicit allowlist: filenames never establish support by themselves. */
export const ARTIFACT_SUPPORT_REGISTRY: readonly ArtifactSupportEntry[] = [
  {
    repository: 'yt-dlp/yt-dlp', license: 'Unlicense (release executables also contain GPLv3+ components)',
    licenseUrl: 'https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE', asset: /^yt-dlp\.exe$/i,
    format: 'exe', expectedExecutable: 'yt-dlp.exe',
  },
  {
    repository: 'burntsushi/ripgrep', license: 'MIT',
    licenseUrl: 'https://github.com/BurntSushi/ripgrep/blob/master/COPYING', asset: /^ripgrep-\d+(?:\.\d+)*-x86_64-pc-windows-msvc\.zip$/i,
    format: 'zip', expectedExecutable: 'rg.exe',
  },
];

export function findArtifactSupport(repository: string): ArtifactSupportEntry | undefined {
  const normalized = repository.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/$/, '').toLowerCase();
  return ARTIFACT_SUPPORT_REGISTRY.find((entry) => entry.repository.toLowerCase() === normalized);
}
