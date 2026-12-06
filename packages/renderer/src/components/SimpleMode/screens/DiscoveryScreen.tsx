import { useState, useEffect, useRef } from 'react';
import {
  classifyDiscoveryInput,
  parseGitHubRepositoryInput,
  type ProjectMeta,
  type SearchResult,
  findCuratedToolMatches,
  friendlyProjectName,
} from '@gui-bridge/shared';
import { BackButton, Button, Disclosure, Icon, Notice, Progress, iconForText } from '../../ui/index.js';
import { isMissingKeyError, isRateLimitError } from './flowUtils.js';
import './ProjectFlow.css';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  intent: string;
  /** What the person wants, in their own words (from the voice plan). Shown instead of the search words. */
  goal?: string;
  installedProjects: ProjectMeta[];
  onInstall: (owner: string, repo: string, name: string, searchResult: SearchResult) => void;
  onOpenProject: (projectId: string) => void;
  onBack: () => void;
  onNeedKey: () => void;
}

type State = 'loading' | 'results' | 'empty' | 'error';

interface ResultCard {
  owner: string;
  repo: string;
  description: string;
  why: string;
  searchResult: SearchResult;
}

const VISIBLE_RESULTS = 5;

function sentenceCase(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '');
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function headingFor(intent: string): string {
  const text = intent.trim().replace(/\s+/g, ' ');
  if (text.length <= 60) return `Results for \u201c${text}\u201d`;
  const cut = text.slice(0, 60);
  const lastSpace = cut.lastIndexOf(' ');
  const short = (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:]+$/, '');
  return `Results for \u201c${short}\u2026\u201d`;
}

export function DiscoveryScreen({ intent, goal, installedProjects, onInstall, onOpenProject, onBack, onNeedKey }: Props) {
  const [state, setState] = useState<State>('loading');
  const [results, setResults] = useState<ResultCard[]>([]);
  const [source, setSource] = useState<'local' | 'github' | 'llm'>('local');
  const [error, setError] = useState('');
  const [errorKind, setErrorKind] = useState<'generic' | 'rate' | 'offline' | 'key'>('generic');
  const [showAll, setShowAll] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const searchSeq = useRef(0);
  const [hasKey, setHasKey] = useState(true);

  useEffect(() => {
    window.electronAPI.config.get()
      .then((res) => setHasKey(res.hasApiKey || !!res.config.mockMode))
      .catch(() => setHasKey(true));
  }, []);

  useEffect(() => {
    void search();
  }, [intent]);

  function failWith(message: string, rateLimited = false) {
    setError(message);
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const keyMissing = isMissingKeyError(message);
    setErrorKind(keyMissing ? 'key' : offline ? 'offline' : rateLimited || isRateLimitError(message) ? 'rate' : 'generic');
    setState('error');
    if (keyMissing) onNeedKey();
  }

  async function search() {
    // Superseded searches (intent changed mid-flight) must not clobber the
    // results of the newer one.
    const seq = ++searchSeq.current;
    const stale = () => seq !== searchSeq.current;

    setState('loading');
    setResults([]);
    setError('');
    setErrorKind('generic');
    setShowAll(false);

    const inputKind = classifyDiscoveryInput(intent);
    if (inputKind === 'repository') {
      try {
        const res = await window.electronAPI.github.search({ query: intent });
        if (stale()) return;
        if (!res.ok) {
          failWith(res.error ?? 'Search failed', !!res.rateLimited);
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
          description: item.description || 'No description provided.',
          why: exactRef ? 'Matches the address you entered' : 'The name matches your search',
          searchResult: item,
        })));
        setSource('github');
        setState('results');
        return;
      } catch (err) {
        if (stale()) return;
        failWith(err instanceof Error ? err.message : 'Search failed');
        return;
      }
    }

    // Task descriptions keep the curated, task-oriented recommendation flow.
    const localMatches = findCuratedToolMatches(intent);
    if (localMatches.length > 0) {
      setResults(localMatches.map((t) => ({
        owner: t.owner,
        repo: t.repo,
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
      if (!res.ok) {
        failWith(res.error ?? 'Search failed', !!(res as { rateLimited?: boolean }).rateLimited);
        return;
      }
      if (!res.repos || res.repos.length === 0) {
        setState('empty');
        return;
      }
      setResults(res.repos.slice(0, 3).map((s) => ({
        owner: s.owner,
        repo: s.repo,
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
      failWith(err instanceof Error ? err.message : 'Search failed');
    }
  }

  async function handleUse(card: ResultCard) {
    const projectId = `${card.owner}--${card.repo}`;
    const existing = installedProjects.find((p) => p.projectId === projectId);

    if (existing?.status === 'ready' || existing?.status === 'unsupported') {
      onOpenProject(projectId);
      return;
    }

    const name = friendlyProjectName(card.repo);
    if (source !== 'local') {
      const confirmation = await window.electronAPI.dialog.confirm({
        title: `Set up ${name}?`,
        message: "CLUI hasn't tested this one yet. It will download it and check that it works on this Mac.",
        detail: 'If it is a web app, its setup scripts run on this Mac with your user permissions.',
        confirmLabel: 'Set up',
      });
      if (!confirmation.confirmed) return;
    }
    setInstallingId(projectId);
    onInstall(card.owner, card.repo, name, card.searchResult);
  }

  const isRepoInput = classifyDiscoveryInput(intent) === 'repository';
  const visible = showAll ? results : results.slice(0, VISIBLE_RESULTS);
  // A described task gets one recommended way, in terms of the result; the
  // tools behind it stay out of the way. Repository searches keep the list.
  const guided = !isRepoInput && state === 'results' && results.length > 0;
  const best = results[0];
  const bestInstalled = best ? installedProjects.find((p) => p.projectId === `${best.owner}--${best.repo}`)?.status === 'ready' : false;

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} />
      <h1 className="ui-h1">{guided || goal ? sentenceCase(goal ?? intent) : headingFor(intent)}</h1>

      {guided && best && (
        <>
          <div className="ui-card pf-card pf-card--recommended">
            <span className="pf-card__icon"><Icon name={iconForText(`${goal ?? intent} ${best.description}`)} size={20} /></span>
            <div className="pf-card__body">
              <h2 className="pf-card__title">{bestInstalled ? 'Ready when you are' : 'CLUI can do this for you'}</h2>
              <p className="pf-card__desc">
                {bestInstalled
                  ? 'Everything is set up. Choose your file and go.'
                  : 'It gets set up once on your Mac, in about a minute. Then you choose your file.'}
              </p>
            </div>
            <Button
              className="pf-card__action"
              variant="primary"
              size="lg"
              loading={installingId === `${best.owner}--${best.repo}`}
              onClick={() => void handleUse(best)}
            >
              {bestInstalled ? 'Start' : 'Set it up'}
            </Button>
          </div>
          {results.length > 1 && (
            <Disclosure label="Other ways to do it">
              <ul className="ui-stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {results.slice(1, VISIBLE_RESULTS).map((card) => {
                  const projectId = `${card.owner}--${card.repo}`;
                  const isInstalled = installedProjects.find((p) => p.projectId === projectId)?.status === 'ready';
                  const name = friendlyProjectName(card.repo);
                  return (
                    <li key={projectId} className="ui-card pf-card">
                      <div className="pf-card__body">
                        <h3 className="pf-card__title">{name}</h3>
                        <p className="pf-card__desc">{card.description}</p>
                      </div>
                      <Button className="pf-card__action" variant="secondary" loading={installingId === projectId} onClick={() => void handleUse(card)}>
                        {isInstalled ? 'Open' : 'Use this'}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          )}
          <div className="ui-row">
            <Button variant="ghost" size="sm" onClick={onBack}>That’s not what I need</Button>
          </div>
        </>
      )}

      {state === 'loading' && (
        <div className="pf-center" role="status">
          <Progress label="Searching" />
          <p className="ui-muted">Finding the best way to do this…</p>
        </div>
      )}

      {state === 'results' && !guided && (
        <>
          <ul className="ui-stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {visible.map((card, index) => {
              const projectId = `${card.owner}--${card.repo}`;
              const existing = installedProjects.find((p) => p.projectId === projectId);
              const isInstalled = existing?.status === 'ready';
              const isInstalling = installingId === projectId;
              const name = friendlyProjectName(card.repo);
              return (
                <li key={projectId} className="ui-card pf-card">
                  <span className="pf-card__icon"><Icon name={iconForText(`${name} ${card.description}`)} size={20} /></span>
                  <div className="pf-card__body">
                    <h2 className="pf-card__title">{name}</h2>
                    <p className="pf-card__desc">{card.description}</p>
                    {card.why && <p className="pf-card__why">{card.why}</p>}
                    {source === 'llm' && <p className="pf-card__why">Suggested by AI</p>}
                  </div>
                  <Button
                    className="pf-card__action"
                    variant={index === 0 && !isInstalled ? 'primary' : 'secondary'}
                    loading={isInstalling}
                    onClick={() => void handleUse(card)}
                    aria-label={`${isInstalled ? 'Open' : 'Use this'}: ${name}`}
                  >
                    {isInstalled ? 'Open' : 'Use this'}
                  </Button>
                </li>
              );
            })}
          </ul>
          <div className="ui-row">
            {!showAll && results.length > VISIBLE_RESULTS && (
              <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>Show more</Button>
            )}
            <Button variant="ghost" size="sm" onClick={onBack}>Try different words</Button>
          </div>
          {!hasKey && (
            <Notice action={<Button size="sm" onClick={onNeedKey}>Connect</Button>}>
              These are matches by name. Connect an AI service and CLUI can understand what you described.
            </Notice>
          )}
        </>
      )}

      {state === 'empty' && (
        <div className="pf-center">
          <h2 className="ui-h2">Nothing found for that</h2>
          <p className="ui-muted">
            {isRepoInput
              ? 'Check the spelling, or paste the full address of the project.'
              : 'Try saying what kind of file you have, for example “compress a video” or “resize photos”.'}
          </p>
          <div><Button variant="secondary" onClick={onBack}>Try different words</Button></div>
        </div>
      )}

      {state === 'error' && (
        <div className="pf-center" role="alert">
          <h2 className="ui-h2">
            {errorKind === 'key'
              ? 'Connect an AI service to find new tools.'
              : errorKind === 'offline'
                ? "You\u2019re offline. Finding new tools needs the internet."
                : errorKind === 'rate'
                  ? 'Too many searches in a short time. Try again in a minute.'
                  : "CLUI couldn\u2019t search right now. Check your connection and try again."}
          </h2>
          <div className="ui-row">
            {errorKind === 'key'
              ? <Button variant="primary" onClick={onNeedKey}>Connect</Button>
              : <Button variant="primary" onClick={() => void search()}>Try again</Button>}
            <Button variant="secondary" onClick={onBack}>Back</Button>
          </div>
          {error && errorKind !== 'key' && (
            <Disclosure label="Details"><div className="ui-small ui-muted ui-mono">{error}</div></Disclosure>
          )}
        </div>
      )}
    </div>
  );
}
