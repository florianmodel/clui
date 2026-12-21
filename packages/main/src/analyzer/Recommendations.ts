import type { GithubRecommendResponse } from '@gui-bridge/shared';

function validOwner(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(value) && !value.includes('--');
}

const ID = /^[A-Za-z0-9._-]{1,100}$/;

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value) && value !== '.' && value !== '..';
}

export function cleanExclusions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.slice(0, 100).filter((item): item is string => {
    if (typeof item !== 'string' || item.length > 141) return false;
    const split = item.indexOf('--');
    return split > 0 && validOwner(item.slice(0, split)) && validId(item.slice(split + 2));
  }).map(item => item.toLowerCase()))];
}

export function parseRecommendations(raw: string, excluded: string[]): NonNullable<GithubRecommendResponse['repos']> {
  if (typeof raw !== 'string' || raw.length > 32000) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  const repos = Array.isArray(parsed) ? parsed
    : parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).repos : undefined;
  if (!Array.isArray(repos)) return [];
  const blocked = new Set(cleanExclusions(excluded));
  const seen = new Set<string>();
  const result: NonNullable<GithubRecommendResponse['repos']> = [];
  for (const candidate of repos) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const item = candidate as Record<string, unknown>;
    const { owner, repo, description, why } = item;
    if (!validOwner(owner) || !validId(repo) || typeof description !== 'string' || typeof why !== 'string') continue;
    if (description.length > 500 || why.length > 500) continue;
    const key = `${owner}--${repo}`.toLowerCase();
    if (blocked.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push({ owner, repo, description, why });
    if (result.length === 3) break;
  }
  return result;
}
