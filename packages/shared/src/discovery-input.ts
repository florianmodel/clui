export interface GitHubRepositoryRef {
  owner: string;
  repo: string;
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]+$/;

export function normalizeRepositoryName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Parse a GitHub URL or an explicit owner/repository slug. */
export function parseGitHubRepositoryInput(input: string): GitHubRepositoryRef | null {
  const trimmed = input.trim();
  let candidate = trimmed;

  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    if (url.hostname.toLowerCase() === 'github.com' || url.hostname.toLowerCase() === 'www.github.com') {
      candidate = url.pathname.replace(/^\/+|\/+$/g, '').split('/').slice(0, 2).join('/');
    }
  } catch {
    // The input may still be an owner/repository slug.
  }

  const parts = candidate.replace(/\.git$/i, '').split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo };
}

const TASK_VERBS = new Set([
  'add', 'analyze', 'batch', 'compress', 'convert', 'create', 'edit', 'extract',
  'find', 'generate', 'make', 'merge', 'open', 'optimize', 'process', 'remove',
  'resize', 'scan', 'split', 'transcribe', 'transform', 'turn', 'use', 'view',
]);

/**
 * Distinguish a project name from a task description. This intentionally favors
 * repository search for short noun-like inputs such as "local ATS".
 */
export function classifyDiscoveryInput(input: string): 'repository' | 'task' {
  if (parseGitHubRepositoryInput(input)) return 'repository';

  const words = input.trim().toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length === 0) return 'task';
  if (words.length === 1) return 'repository';
  if (TASK_VERBS.has(words[0] ?? '')) return 'task';
  if (words.length <= 3 && !words.some((word) => ['my', 'a', 'an', 'the', 'to', 'from', 'into'].includes(word))) {
    return 'repository';
  }
  return 'task';
}
