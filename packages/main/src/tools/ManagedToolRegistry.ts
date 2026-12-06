/**
 * Tools CLUI can download and run by itself, without Homebrew or Docker.
 *
 * Every asset is pinned: exact URL, byte size, and SHA-256. Nothing here is
 * resolved at runtime ("latest" is never followed), and none of it is
 * renderer-supplied. To update a tool, change the version and all three
 * pins together.
 */
export type ToolTarget = 'darwin-arm64' | 'darwin-x64' | 'linux-x64';

export type ToolAssetFormat = 'binary' | 'tar.gz' | 'zip';

export interface ManagedToolAsset {
  url: string;
  size: number;
  sha256: string;
  /** 'binary' = the download is the executable itself; otherwise it is extracted from the archive. */
  format: ToolAssetFormat;
}

export interface ManagedToolEntry {
  /** Same key as KnownToolRegistry (`owner--repo`, lowercase). */
  projectKey: string;
  /** Folder name under the tools directory. */
  name: string;
  /** Executable file name (what lands on PATH). */
  binary: string;
  version: string;
  license: string;
  assets: Partial<Record<ToolTarget, ManagedToolAsset>>;
}

const YT_DLP_MACOS: ManagedToolAsset = {
  url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.10.26/yt-dlp_macos',
  size: 37466304,
  sha256: '0f922c15ccc0b83eefa1c8bc9104e434318c4bf16e408e1ee93b7745a6efe0aa',
  format: 'binary',
};

export const MANAGED_TOOLS: readonly ManagedToolEntry[] = [
  {
    projectKey: 'yt-dlp--yt-dlp',
    name: 'yt-dlp',
    binary: 'yt-dlp',
    version: '2026.10.26',
    license: 'Unlicense',
    assets: {
      // Universal binary: one file serves both Mac architectures.
      'darwin-arm64': YT_DLP_MACOS,
      'darwin-x64': YT_DLP_MACOS,
      'linux-x64': {
        url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.10.26/yt-dlp_linux',
        size: 41166968,
        sha256: '767ba9dce7052aa196f8b12652f433d76de128ba168966fa84b6394d5e6c6795',
        format: 'binary',
      },
    },
  },
  {
    projectKey: 'jgm--pandoc',
    name: 'pandoc',
    binary: 'pandoc',
    version: '3.13',
    license: 'GPL-2.0-or-later',
    assets: {
      'darwin-arm64': {
        url: 'https://github.com/jgm/pandoc/releases/download/3.13/pandoc-3.13-arm64-macOS.zip',
        size: 43148194,
        sha256: 'f436d18bebbfb3ddd326597686dacab9fac5dc23bd060495020f35a28a43a7c3',
        format: 'zip',
      },
      'darwin-x64': {
        url: 'https://github.com/jgm/pandoc/releases/download/3.13/pandoc-3.13-x86_64-macOS.zip',
        size: 26891866,
        sha256: '1823278715aa405aaf21b59cde5dc789346aa8d4fc307467f9a9ee84162bedc5',
        format: 'zip',
      },
      'linux-x64': {
        url: 'https://github.com/jgm/pandoc/releases/download/3.13/pandoc-3.13-linux-amd64.tar.gz',
        size: 36101020,
        sha256: '38aa33b325a2bc96a4c39409631212db55702f564250bcdbead180b3bf646389',
        format: 'tar.gz',
      },
    },
  },
  {
    projectKey: 'burntsushi--ripgrep',
    name: 'ripgrep',
    binary: 'rg',
    version: '15.2.0',
    license: 'MIT OR Unlicense',
    assets: {
      'darwin-arm64': {
        url: 'https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-aarch64-apple-darwin.tar.gz',
        size: 1764284,
        sha256: '3750b2e93f37e0c692657da574d7019a101c0084da05a790c83fd335bad973e4',
        format: 'tar.gz',
      },
      'darwin-x64': {
        url: 'https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-x86_64-apple-darwin.tar.gz',
        size: 1878284,
        sha256: 'af7825fcc69a2afc7a7aea55fc9af90e26421d8f20fe59df32e233c0b8a231c1',
        format: 'tar.gz',
      },
      'linux-x64': {
        url: 'https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz',
        size: 2265718,
        sha256: '33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c',
        format: 'tar.gz',
      },
    },
  },
];

/**
 * `uv` — the Python tool manager CLUI uses to install Python-based tools
 * without a system Python or pip. It is a runtime for installs only and is
 * never put on the PATH of tool runs.
 */
export const UV_RUNTIME: ManagedToolEntry = {
  projectKey: '',
  name: 'uv',
  binary: 'uv',
  version: '0.13.10',
  license: 'MIT OR Apache-2.0',
  assets: {
    'darwin-arm64': {
      url: 'https://github.com/astral-sh/uv/releases/download/0.13.10/uv-aarch64-apple-darwin.tar.gz',
      size: 14700626,
      sha256: 'e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d',
      format: 'tar.gz',
    },
    'darwin-x64': {
      url: 'https://github.com/astral-sh/uv/releases/download/0.13.10/uv-x86_64-apple-darwin.tar.gz',
      size: 17489953,
      sha256: '153e03197588204c04fc4c81cc4bafbfa4280222a385e4ee36a87aeec0ae63b4',
      format: 'tar.gz',
    },
    'linux-x64': {
      url: 'https://github.com/astral-sh/uv/releases/download/0.13.10/uv-x86_64-unknown-linux-musl.tar.gz',
      size: 18964884,
      sha256: '5597970380083a340b7983af05a84824b4db1c62b7059c796935b7fd6dc95fd2',
      format: 'tar.gz',
    },
  },
};

/** A Python package CLUI installs through `uv tool install`, at an exact version. */
export interface ManagedPythonTool {
  /** Same key as KnownToolRegistry (`owner--repo`, lowercase). */
  projectKey: string;
  /** PyPI package name. */
  package: string;
  /** Exact PyPI version. Dependencies are resolved by uv at install time and are not individually pinned. */
  version: string;
  /** Console script the package provides (what lands on PATH). */
  binary: string;
  /** Python version uv downloads for this tool. */
  python: string;
  license: string;
}

export const MANAGED_PYTHON_TOOLS: readonly ManagedPythonTool[] = [
  {
    projectKey: 'saulpw--visidata',
    package: 'visidata',
    version: '3.5',
    binary: 'vd',
    python: '3.12',
    license: 'GPL-3.0-only',
  },
];

export function findManagedPythonTool(projectKey: string): ManagedPythonTool | null {
  const key = projectKey.toLowerCase();
  return MANAGED_PYTHON_TOOLS.find((tool) => tool.projectKey === key) ?? null;
}

/** The download target for this machine, or null when managed tools are not offered here. */
export function currentToolTarget(platform: string = process.platform, arch: string = process.arch): ToolTarget | null {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  return null;
}

export function findManagedTool(projectKey: string): ManagedToolEntry | null {
  const key = projectKey.toLowerCase();
  return MANAGED_TOOLS.find((entry) => entry.projectKey === key) ?? null;
}
