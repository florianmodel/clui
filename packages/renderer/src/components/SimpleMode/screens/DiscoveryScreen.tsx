import { useState, useEffect, useRef } from 'react';
import {
  classifyDiscoveryInput,
  parseGitHubRepositoryInput,
  type ProjectMeta,
  type SearchResult,
  findCuratedToolMatches,
  friendlyProjectName,
  getToolIconForRepo,
} from '@gui-bridge/shared';
import { SupportBadge } from '../../common/SupportBadge.js';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  intent: string;
  installedProjects: ProjectMeta[];
  onInstall: (owner: string, repo: string, name: string, searchResult: SearchResult) => void;
  onOpenProject: (projectId: string) => void;
  onBack: () => void;
}

type State = 'loading' | 'results' | 'empty' | 'error';

// Unified result card data — local and LLM results share the same shape
interface ResultCard {
  owner: string;
  repo: string;
  icon: string;
  description: string;
  why: string;
  searchResult: SearchResult;
}

function meaningfulIcon(repo: string): string {
  const icon = getToolIconForRepo(repo);
  return icon === '⚙️' ? '' : icon;
}

function formatStars(stars: number): string {
  if (stars < 1_000) return stars.toLocaleString();
  if (stars < 1_000_000) return `${(stars / 1_000).toFixed(stars < 10_000 ? 1 : 0)}k`;
  return `${(stars / 1_000_000).toFixed(1)}m`;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function DiscoveryScreen({ intent, installedProjects, onInstall, onOpenProject, onBack }: Props) {
  const [state, setState] = useState<State>('loading');
  const [results, setResults] = useState<ResultCard[]>([]);
  const [source, setSource] = useState<'local' | 'github' | 'llm'>('local');
  const [error, setError] = useState('');
  const [installingId, setInstallingId] = useState<string | null>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    void search();
  }, [intent]);

  async function search() {
    // Superseded searches (intent changed mid-flight) must not clobber the
    // results of the newer one.
    const seq = ++searchSeq.current;
    const stale = () => seq !== searchSeq.current;

    setState('loading');
    setResults([]);
    setError('');

    const inputKind = classifyDiscoveryInput(intent);
    if (inputKind === 'repository') {
      try {
        const res = await window.electronAPI.github.search({ query: intent });
        if (stale()) return;
        if (!res.ok) {
          setError(res.rateLimited
            ? 'GitHub search is temporarily rate-limited. Paste the full owner/repository URL to retry later.'
            : (res.error ?? 'GitHub search failed.'));
          setState('error');
          return;
        }
        const exactRef = parseGitHubRepositoryInput(intent);
        const githubResults = exactRef ? (res.results ?? []).slice(0, 1) : (res.results ?? []).slice(0, 8);
        if (githubResults.length === 0) {
          setState('empty');
          return;
        }
        setResults(githubResults.map((item) => ({
          owner: item.owner,
          repo: item.repo,
          icon: meaningfulIcon(item.repo),
          description: item.description || 'No repository description provided.',
          why: exactRef ? 'Exact GitHub repository' : 'Repository name match on GitHub',
          searchResult: item,
        })));
        setSource('github');
        setState('results');
        return;
      } catch (err) {
        if (stale()) return;
        setError(err instanceof Error ? err.message : 'GitHub search failed');
        setState('error');
        return;
      }
    }

    // Task descriptions keep the curated, task-oriented recommendation flow.
    const localMatches = findCuratedToolMatches(intent);
    if (localMatches.length > 0) {
      setResults(localMatches.map((t) => ({
        owner: t.owner,
        repo: t.repo,
        icon: t.icon,
        description: t.description,
        why: t.why,
        searchResult: {
          owner: t.owner,
          repo: t.repo,
          fullName: `${t.owner}/${t.repo}`,
          description: t.description,
          stars: 0,
          language: 'Unknown',
          topics: [],
          lastUpdated: '',
          htmlUrl: `https://github.com/${t.owner}/${t.repo}`,
        },
      })));
      setSource('local');
      setState('results');
      return;
    }

    // 2. Fall back to LLM-powered GitHub recommendation
    try {
      const res = await window.electronAPI.github.recommend({ description: intent });
      if (stale()) return;
      if (!res.ok || !res.repos || res.repos.length === 0) {
        setState('empty');
        return;
      }
      setResults(res.repos.slice(0, 3).map((s) => ({
        owner: s.owner,
        repo: s.repo,
        icon: meaningfulIcon(s.repo),
        description: s.description,
        why: s.why,
        searchResult: {
          owner: s.owner,
          repo: s.repo,
          fullName: `${s.owner}/${s.repo}`,
          description: s.description,
          stars: 0,
          language: 'Unknown',
          topics: [],
          lastUpdated: '',
          htmlUrl: `https://github.com/${s.owner}/${s.repo}`,
        },
      })));
      setSource('llm');
      setState('results');
    } catch (err) {
      if (stale()) return;
      setError(err instanceof Error ? err.message : 'Search failed');
      setState('error');
    }
  }

  async function handleUse(card: ResultCard) {
    const projectId = `${card.owner}--${card.repo}`;
    const existing = installedProjects.find((p) => p.projectId === projectId);

    if (existing?.status === 'ready') {
      onOpenProject(projectId);
      return;
    }
    if (existing?.status === 'unsupported') {
      onOpenProject(projectId);
      return;
    }

    if (source !== 'local') {
      const confirmation = await window.electronAPI.dialog.confirm({
        title: 'Install this GitHub project?',
        message: `${card.owner}/${card.repo} is not in CLUI's curated library yet.`,
        detail: 'CLUI will clone and inspect it. If it is a web app, its package installation and setup scripts run locally with your user permissions. Otherwise CLUI will test CLI compatibility.',
        confirmLabel: 'Install and inspect',
      });
      if (!confirmation.confirmed) return;
    }
    setInstallingId(projectId);
    onInstall(card.owner, card.repo, friendlyProjectName(card.repo), card.searchResult);
  }

  return (
    <div style={styles.root}>
      <div style={styles.content}>
        {/* Back + intent display */}
        <div style={styles.topRow}>
          <button type="button" style={styles.backBtn} onClick={onBack}>← Back</button>
          <div style={styles.intentBubble}>"{intent}"</div>
        </div>

        {state === 'loading' && (
          <div style={styles.loadingBlock}>
            <div style={styles.loadingDots}>
              <span style={{ ...styles.dot, animationDelay: '0ms' }} />
              <span style={{ ...styles.dot, animationDelay: '200ms' }} />
              <span style={{ ...styles.dot, animationDelay: '400ms' }} />
            </div>
            <div style={styles.loadingText}>Finding the right tool for you…</div>
          </div>
        )}

        {state === 'results' && (
          <>
            <div style={styles.sectionTitle}>
              {source === 'llm' ? 'AI suggestion' : source === 'github' ? 'GitHub repositories' : 'Best matches'}
            </div>
            <div style={styles.cards}>
              {results.map((card) => {
                const projectId = `${card.owner}--${card.repo}`;
                const existing = installedProjects.find((p) => p.projectId === projectId);
                const isInstalled = existing?.status === 'ready';
                const isInstalling = installingId === projectId;

                return (
                  <div key={projectId} style={styles.card}>
                    <div style={styles.cardHeader}>
                      {card.icon && <span style={styles.cardIcon}>{card.icon}</span>}
                      <div style={styles.cardMeta}>
                        <div style={styles.cardName}>{friendlyProjectName(card.repo)}</div>
                        <div style={styles.cardSubline}>
                          <span style={styles.cardSlug}>{card.owner}/{card.repo}</span>
                          {source === 'github' && (
                            <span style={styles.cardStars} title={`${card.searchResult.stars.toLocaleString()} GitHub stars`}>
                              ★ {formatStars(card.searchResult.stars)}
                            </span>
                          )}
                        </div>
                      </div>
                      {isInstalled && <span style={styles.installedBadge}>Installed</span>}
                      <SupportBadge
                        tier={existing?.supportTier ?? (source === 'local' ? 'compatible' : 'experimental')}
                        title={existing?.supportReason ?? (source === 'local' ? 'Curated recommendation with a known installation recipe.' : 'GitHub project; compatibility is checked during setup.')}
                      />
                    </div>
                    <div style={styles.cardDesc}>{card.description}</div>
                    {card.why && (
                      <div style={styles.cardWhy}>
                        <span style={styles.cardWhyIcon}>✓</span> {card.why}
                      </div>
                    )}
                    <button
                      type="button"
                      style={{ ...styles.useBtn, opacity: isInstalling ? 0.6 : 1 }}
                      onClick={() => handleUse(card)}
                      disabled={isInstalling}
                    >
                      {isInstalled ? 'Open →' : isInstalling ? 'Setting up…' : 'Use this tool →'}
                    </button>
                  </div>
                );
              })}
            </div>
            <button type="button" style={styles.tryAgainBtn} onClick={onBack}>
              Try different words
            </button>
          </>
        )}

        {state === 'empty' && (
          <div style={styles.emptyBlock}>
            <div style={styles.emptyIcon}>🔍</div>
            <div style={styles.emptyTitle}>{classifyDiscoveryInput(intent) === 'repository' ? 'Repository not found' : 'No tools found for that'}</div>
            <div style={styles.emptyDesc}>
              {classifyDiscoveryInput(intent) === 'repository'
                ? 'Check the spelling, or paste the full GitHub URL (for example, https://github.com/owner/repository).'
                : 'Try describing what file type you are working with, like "compress MP4 video" or "resize PNG images".'}
            </div>
            <button type="button" style={styles.primaryBtn} onClick={onBack}>
              Try again
            </button>
          </div>
        )}

        {state === 'error' && (
          <div style={styles.emptyBlock}>
            <div style={styles.emptyIcon}>⚠️</div>
            <div style={styles.emptyTitle}>Something went wrong</div>
            <div style={styles.emptyDesc}>{error}</div>
            <div style={styles.btnRow}>
              <button type="button" style={styles.primaryBtn} onClick={() => void search()}>Retry</button>
              <button type="button" style={styles.secondaryBtn} onClick={onBack}>Go back</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { flex: 1, display: 'flex', justifyContent: 'center', padding: '32px 24px' },
  content: { width: '100%', maxWidth: 540, display: 'flex', flexDirection: 'column', gap: 20 },
  topRow: { display: 'flex', alignItems: 'center', gap: 12 },
  backBtn: {
    background: 'transparent', border: 'none',
    color: 'var(--text-muted)', fontSize: 13, cursor: 'pointer', padding: '4px 0',
    fontFamily: 'inherit',
  },
  intentBubble: {
    flex: 1, padding: '6px 14px',
    background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20,
    fontSize: 13, color: 'var(--text)', fontStyle: 'italic',
  },
  loadingBlock: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, marginTop: 60 },
  loadingDots: { display: 'flex', gap: 8 },
  dot: {
    width: 10, height: 10, borderRadius: '50%', background: 'var(--accent)',
    animation: 'bounce 1.2s infinite',
    display: 'inline-block',
  },
  loadingText: { fontSize: 14, color: 'var(--text-muted)' },
  sectionTitle: {
    fontSize: 13, fontWeight: 700, color: 'var(--text-muted)',
    textTransform: 'uppercase' as const, letterSpacing: '0.06em',
  },
  cards: { display: 'flex', flexDirection: 'column', gap: 10 },
  card: {
    padding: '16px 18px', borderRadius: 12,
    border: '1px solid var(--border)', background: 'var(--surface)',
    display: 'flex', flexDirection: 'column', gap: 10,
  },
  cardHeader: { display: 'flex', alignItems: 'center', gap: 10 },
  cardIcon: { fontSize: 24, flexShrink: 0 },
  cardMeta: { flex: 1 },
  cardName: { fontSize: 15, fontWeight: 700, color: 'var(--text)' },
  cardSubline: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 1 },
  cardSlug: { fontSize: 11, color: 'var(--text-muted)' },
  cardStars: { fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' },
  installedBadge: {
    fontSize: 10, fontWeight: 700, padding: '2px 8px',
    background: 'rgba(34,197,94,0.15)', color: 'var(--green)',
    borderRadius: 10, border: '1px solid rgba(34,197,94,0.2)',
  },
  cardDesc: { fontSize: 12, color: 'var(--text)', lineHeight: 1.5 },
  cardWhy: {
    display: 'flex', alignItems: 'flex-start', gap: 6,
    fontSize: 12, color: 'var(--text-muted)',
    background: 'var(--surface-2)', borderRadius: 8, padding: '8px 10px',
  },
  cardWhyIcon: { color: 'var(--green)', flexShrink: 0 },
  useBtn: {
    padding: '10px 16px', borderRadius: 8, border: 'none',
    background: 'var(--accent)', color: 'var(--bg)',
    fontSize: 13, fontWeight: 700, cursor: 'pointer',
    alignSelf: 'flex-start' as const,
    transition: 'opacity 0.15s',
    fontFamily: 'inherit',
  },
  tryAgainBtn: {
    background: 'transparent', border: 'none',
    color: 'var(--text-muted)', fontSize: 12, cursor: 'pointer',
    textAlign: 'center' as const, textDecoration: 'underline',
    fontFamily: 'inherit',
  },
  emptyBlock: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14,
    marginTop: 60, textAlign: 'center' as const,
  },
  emptyIcon: { fontSize: 40 },
  emptyTitle: { fontSize: 18, fontWeight: 700, color: 'var(--text)' },
  emptyDesc: { fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.6, maxWidth: 360 },
  primaryBtn: {
    padding: '10px 20px', borderRadius: 10, border: 'none',
    background: 'var(--accent)', color: 'var(--bg)',
    fontSize: 13, fontWeight: 700, cursor: 'pointer',
    fontFamily: 'inherit',
  },
  secondaryBtn: {
    padding: '10px 20px', borderRadius: 10,
    border: '1px solid var(--border)', background: 'transparent',
    color: 'var(--text)', fontSize: 13, fontWeight: 600, cursor: 'pointer',
    fontFamily: 'inherit',
  },
  btnRow: { display: 'flex', gap: 10 },
};
