import { describe, expect, it } from 'vitest';
import { classifyDiscoveryInput, parseGitHubRepositoryInput } from '@gui-bridge/shared';

describe('discovery input classification', () => {
  it('parses GitHub URLs and owner/repository slugs', () => {
    expect(parseGitHubRepositoryInput('https://github.com/0xnbk/localATS')).toEqual({ owner: '0xnbk', repo: 'localATS' });
    expect(parseGitHubRepositoryInput('0xnbk/localATS')).toEqual({ owner: '0xnbk', repo: 'localATS' });
  });

  it('treats project names with or without spaces as repository searches', () => {
    expect(classifyDiscoveryInput('localATS')).toBe('repository');
    expect(classifyDiscoveryInput('local ATS')).toBe('repository');
  });

  it('keeps action-oriented descriptions in task recommendation mode', () => {
    expect(classifyDiscoveryInput('Compress a video for the web')).toBe('task');
    expect(classifyDiscoveryInput('resize PNG images')).toBe('task');
  });
});
