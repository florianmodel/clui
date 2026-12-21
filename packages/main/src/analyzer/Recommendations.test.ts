import { describe, expect, it } from 'vitest';
import { cleanExclusions, parseRecommendations } from './Recommendations.js';

describe('recommendations', () => {
  it('filters malformed, excluded, duplicate and extra fields; limits to three', () => {
    const repos = parseRecommendations(JSON.stringify([
      { owner: 'Foo', repo: 'Bar', description: 'd', why: 'w', unsafe: true },
      { owner: 'foo', repo: 'bar', description: 'dup', why: 'w' },
      { owner: 'bad/name', repo: 'x', description: 'd', why: 'w' },
      ...['a', 'b', 'c', 'd'].map(repo => ({ owner: 'ok', repo, description: 'd', why: 'w' })),
    ]), ['OK--a']);
    expect(repos).toEqual([
      { owner: 'Foo', repo: 'Bar', description: 'd', why: 'w' },
      { owner: 'ok', repo: 'b', description: 'd', why: 'w' },
      { owner: 'ok', repo: 'c', description: 'd', why: 'w' },
    ]);
    expect(Object.keys(repos[0])).toEqual(['owner', 'repo', 'description', 'why']);
  });
  it('fails closed and cleans only valid exclusions', () => {
    expect(parseRecommendations('{bad', [])).toEqual([]);
    expect(cleanExclusions(['Owner--repo--name', '../--x', 'bad/name--x', 'Ok--Repo', 4, ...Array.from({ length: 101 }, (_, i) => `later${i}--repo`)])).toEqual(['owner--repo--name', 'ok--repo', ...Array.from({ length: 95 }, (_, i) => `later${i}--repo`)]);
  });
});
