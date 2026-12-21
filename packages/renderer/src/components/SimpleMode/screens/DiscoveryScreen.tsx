import { ReportProblem } from '../../common/FeedbackSection.js';
import { useEffectEvent, useState, useEffect, useRef } from 'react';
import {
  classifyDiscoveryInput,
  parseGitHubRepositoryInput,
  type ProjectMeta,
  type SearchResult,
  type Workflow,
  findCuratedToolMatches,
  friendlyProjectName,
  matchCatalogJob,
} from '@gui-bridge/shared';
import { BackButton, Button, Disclosure, Icon, Notice, Progress, iconForText } from '../../ui/index.js';
import { isMissingKeyError, isRateLimitError } from './flowUtils.js';
import { getLanguage, t as translateNow, useT } from '../../../i18n/index.js';
import './ProjectFlow.css';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  intent: string;
  /** What the person wants, in their own words (from the voice plan). Shown instead of the search words. */
  goal?: string;
  installedProjects: ProjectMeta[];
  exclude?: string[];
  /** A confirmed voice plan or an explicit request to find an alternative. */
  immediate?: boolean;
  onInstall: (owner: string, repo: string, name: string, searchResult: SearchResult, task: string) => void;
  onOpenProject: (projectId: string, workflowId?: string) => void;
  onBack: () => void;
  onNeedKey: () => void;
}

type State = 'review' | 'loading' | 'results' | 'empty' | 'error';

interface ResultCard {
  owner: string;
  repo: string;
  description: string;
  why: string;
  searchResult: SearchResult;
}

const VISIBLE_RESULTS = 5;

/** Compare executable behavior before opening a saved job with a catalog id. */
function sameCatalogJob(saved: Workflow, expected: Workflow): boolean {
  const behavior = (job: Workflow) => {
    const e = job.execute;
    return {
      steps: job.steps.map(s => ({
        id: s.id, type: s.type, required: s.required, accept: s.accept ?? null,
        multiple: s.multiple ?? false, default: s.default ?? null, showIf: s.showIf ?? null,
        options: s.options ?? null, validation: s.validation ?? null,
      })),
      executable: e.executable ?? null, args: e.args ?? null, shellScript: e.shellScript ?? null,
      command: e.command ?? null, outputDir: e.outputDir, outputPattern: e.outputPattern ?? null,
      result: e.result ?? 'files', network: e.network ?? false,
      checks: [e.outputChecks?.minBytes ?? null, e.outputChecks?.magicHex ?? null, e.outputChecks?.perInput ?? null],
    };
  };
  try { return JSON.stringify(behavior(saved)) === JSON.stringify(behavior(expected)); }
  catch { return false; }
}

function sentenceCase(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '');
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function headingFor(intent: string): string {
  const text = intent.trim().replace(/\s+/g, ' ');
  if (text.length <= 60) return translateNow('setup.discovery.resultsFor', { query: text });
  const cut = text.slice(0, 60);
  const lastSpace = cut.lastIndexOf(' ');
  const short = (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:]+$/, '');
  return translateNow('setup.discovery.resultsFor', { query: `${short}\u2026` });
}

export function DiscoveryScreen({ intent, goal, installedProjects, exclude, immediate, onInstall, onOpenProject, onBack, onNeedKey }: Props) {
  const t = useT();
  const [query, setQuery] = useState(intent);
  const [state, setState] = useState<State>(exclude && !immediate ? 'review' : 'loading');
  const [results, setResults] = useState<ResultCard[]>([]);
  const [source, setSource] = useState<'local' | 'github' | 'llm'>('local');
  const [error, setError] = useState('');
  const [errorKind, setErrorKind] = useState<'generic' | 'rate' | 'offline' | 'key'>('generic');
  const [showAll, setShowAll] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pending, setPending] = useState<ResultCard | null>(null);
  const [planning, setPlanning] = useState(false);
  const searchSeq = useRef(0);
  const skippedSuggestion = useRef<string | undefined>(undefined);
  const [hasKey, setHasKey] = useState(false);

  useEffect(() => {
    window.electronAPI.config.get()
      .then((res) => setHasKey(res.hasApiKey || !!res.config.mockMode))
      .catch(() => setHasKey(true));
  }, []);

  const searchIntent = useEffectEvent(() => { void search(); });
  useEffect(() => {
    skippedSuggestion.current = undefined;
    if (exclude && !immediate) {
      setQuery(intent);
      setState('review');
    } else {
      // Defer until committed so a development StrictMode remount cannot double-bill.
      let active = true;
      queueMicrotask(() => { if (active) searchIntent(); });
      return () => { active = false; searchSeq.current += 1; };
    }
    return () => { searchSeq.current += 1; };
  }, [intent, exclude, immediate]);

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
    setPending(null);
    setPlanning(false);
    setError('');
    setErrorKind('generic');
    setShowAll(false);

    // Exact local jobs can be set up and opened without contacting a service.
    // An explicit alternative search must continue through its own flow.
    const catalog = !exclude && !skippedSuggestion.current ? matchCatalogJob(intent) : undefined;
    if (catalog) {
      const [owner, repo] = catalog.projectId.split('--');
      setResults([{
        owner, repo, description: catalog.workflow.description,
        why: '',
        searchResult: {
          owner, repo, fullName: `${owner}/${repo}`, description: catalog.workflow.description,
          stars: 0, language: 'Unknown', topics: [], lastUpdated: '',
          htmlUrl: `https://github.com/${owner}/${repo}`,
        },
      }]);
      setSource('local');
      setState('results');
      return;
    }

    const directional = /(?:→|->|\b(?:to|into|nach|zu|in|vers|en|para)\b)/i.test(intent);
    const inputKind = directional && !parseGitHubRepositoryInput(intent) ? 'task' : classifyDiscoveryInput(intent);
    if (!immediate && !exclude && inputKind === 'repository') {
      setSource('github');
      if (!navigator.onLine) { failWith(t('setup.discovery.errorOffline')); return; }
      try {
        const res = await window.electronAPI.github.search({ query: intent });
        if (stale()) return;
        if (!res.ok) {
          failWith(res.error ?? t('setup.discovery.searchFailed'), !!res.rateLimited);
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
          description: item.description || t('setup.discovery.noDescription'),
          why: exactRef ? t('setup.discovery.whyAddress') : t('setup.discovery.whyName'),
          searchResult: item,
        })));
        setSource('github');
        setState('results');
        return;
      } catch (err) {
        if (stale()) return;
        failWith(err instanceof Error ? err.message : t('setup.discovery.searchFailed'));
        return;
      }
    }

    // Task descriptions keep the curated, task-oriented recommendation flow.
    const localMatches = immediate || exclude || skippedSuggestion.current ? [] : findCuratedToolMatches(intent).filter(tool => {
      const project = installedProjects.find(p => p.projectId === tool.owner + '--' + tool.repo);
      return !project || (project.status !== 'unsupported' && !project.verification?.checks.some(check =>
        check.id.startsWith('smoke:') && check.status === 'failed' &&
        project.verification?.checks.some(active => active.id === 'workflow:' + check.id.slice(6))));
    });
    // An installed tool is a candidate for a new job, never proof that
    // its first saved job implements a new request.
    const first = localMatches[0];
    const localReady = first && installedProjects.some(p =>
      p.status === 'ready' && p.projectId === first.owner + '--' + first.repo);
    const checkDirection = directional && !localReady && navigator.onLine && localMatches.length > 0 &&
      await window.electronAPI.config.get().then(res => res.hasApiKey).catch(() => false);
    if (stale()) return;
    if (localMatches.length > 0 && !checkDirection) {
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

    if (!navigator.onLine) { failWith(t('setup.discovery.errorOffline')); return; }
    setSource('llm');
    const timer = setTimeout(() => {
      if (stale()) return;
      searchSeq.current++;
      failWith(t('setup.discovery.searchFailed'));
    }, 25_000);
    try {
      const res = await window.electronAPI.github.recommend({ description: exclude ? query.trim() : intent });
      if (stale()) return;
      if (!res.ok) {
        failWith(res.error ?? t('setup.discovery.searchFailed'), !!(res as { rateLimited?: boolean }).rateLimited);
        return;
      }
      const rejected = new Set((exclude ?? []).map(id => id.toLowerCase()));
      if (skippedSuggestion.current) rejected.add(skippedSuggestion.current);
      for (const project of installedProjects) {
        if (project.status === 'unsupported' || project.verification?.checks.some(c => c.id.startsWith('smoke:') && c.status === 'failed')) {
          rejected.add(project.projectId.toLowerCase());
        }
      }
      const suggestions = (res.repos ?? []).filter(card => {
        if (!card || typeof card.owner !== 'string' || typeof card.repo !== 'string') return false;
        if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(card.owner) || !/^[a-z0-9_.-]+$/i.test(card.repo) || /^\.{1,2}$/.test(card.repo)) return false;
        const id = (card.owner + '--' + card.repo).toLowerCase();
        if (rejected.has(id) || (exclude && installedProjects.some(p => p.projectId.toLowerCase() === id))) return false;
        rejected.add(id);
        return true;
      });
      if (!suggestions.length) {
        setState('empty');
        return;
      }
      const cards = suggestions.slice(0, 3).map((s) => ({
        owner: s.owner,
        repo: s.repo,
        description: typeof s.description === 'string' ? s.description : '',
        why: typeof s.why === 'string' ? s.why : '',
        searchResult: {
          owner: s.owner,
          repo: s.repo,
          fullName: `${s.owner}/${s.repo}`,
          description: typeof s.description === 'string' ? s.description : '',
          stars: 0,
          language: 'Unknown',
          topics: [],
          lastUpdated: '',
          htmlUrl: `https://github.com/${s.owner}/${s.repo}`,
        },
      }));
      setResults(cards);
      setSource('llm');
      // Speech approval authorizes discovery only. Keep the explicit setup decision.
      if (immediate) {
        clearTimeout(timer);
        const opened = await handleUse(cards[0], true);
        if (opened || stale()) return;
      }
      setState('results');
    } catch (err) {
      if (stale()) return;
      failWith(err instanceof Error ? err.message : t('setup.discovery.searchFailed'));
    } finally {
      clearTimeout(timer);
    }
  }

  async function handleUse(card: ResultCard, confirmSuggestion = false) {
    const seq = searchSeq.current;
    const projectId = `${card.owner}--${card.repo}`;
    const existing = installedProjects.find((p) => p.projectId.toLowerCase() === projectId.toLowerCase());
    const catalog = !exclude && !skippedSuggestion.current ? matchCatalogJob(intent) : undefined;

    if (catalog && catalog.projectId.toLowerCase() === projectId.toLowerCase() && existing?.status === 'ready') {
      setPlanning(true);
      setState('loading');
      try {
        const saved = await window.electronAPI.projects.get({ projectId: existing.projectId });
        if (seq !== searchSeq.current) return true;
        // A failed lookup follows the normal project-open path, which can recover.
        if (!saved.ok) { onOpenProject(existing.projectId); return true; }
        if (!saved.schema) {
          failWith(t('setup.install.failed'));
          return true;
        }
        if (saved.schema.workflows.some(w => w.id === catalog.workflow.id && sameCatalogJob(w, catalog.workflow))) {
          onOpenProject(existing.projectId, catalog.workflow.id);
          return true;
        }
        const result = await window.electronAPI.projects.addWorkflow({
          projectId: existing.projectId, description: intent, currentSchema: saved.schema,
        });
        if (seq !== searchSeq.current) return true;
        if (result.ok && result.workflowId) onOpenProject(existing.projectId, result.workflowId);
        else failWith(result.infeasible || result.error || t('setup.install.failed'));
      } catch (error) {
        if (seq === searchSeq.current) failWith(error instanceof Error ? error.message : t('setup.install.failed'));
      } finally {
        if (seq === searchSeq.current) setPlanning(false);
      }
      return true;
    }
    if (existing?.status === 'no-schema') {
      install(card, friendlyProjectName(card.repo));
      return true;
    }

    if (existing?.status === 'ready' || existing?.status === 'unsupported') {
      if (existing.status === 'ready' && existing.projectType !== 'web-app' &&
          (confirmSuggestion || source === 'llm' || (source === 'local' && hasKey && navigator.onLine))) {
        setPlanning(true);
        setState('loading');
        try {
          const saved = await window.electronAPI.projects.get({ projectId: existing.projectId });
          if (seq !== searchSeq.current) return true;
          if (!saved.ok || !saved.schema) throw new Error(t('setup.install.failed'));
          const result = await window.electronAPI.projects.addWorkflow({
            projectId: existing.projectId, description: exclude ? query.trim() : intent, currentSchema: saved.schema,
          });
          if (seq !== searchSeq.current) return true;
          if (result.ok && result.workflowId) {
            onOpenProject(existing.projectId, result.workflowId);
          } else if (result.infeasible && source === 'local' && !confirmSuggestion) {
            skippedSuggestion.current = projectId.toLowerCase();
            await search();
          } else {
            failWith(result.infeasible || result.error || t('setup.install.failed'));
          }
        } catch (error) {
          if (seq === searchSeq.current) failWith(error instanceof Error ? error.message : t('setup.install.failed'));
        } finally {
          if (seq === searchSeq.current) setPlanning(false);
        }
        return true;
      }
      onOpenProject(existing.projectId);
      return true;
    }

    if (!navigator.onLine) { failWith(t('setup.discovery.errorOffline')); return true; }
    const name = friendlyProjectName(card.repo);
    if (confirmSuggestion || source !== 'local') {
      setPending(card);
      setState('results');
      return true;
    }
    install(card, name);
    return true;
  }

  function install(card: ResultCard, name: string) {
    if (installingId) return;
    const projectId = `${card.owner}--${card.repo}`;
    setInstallingId(projectId);
    onInstall(card.owner, card.repo, name, card.searchResult, exclude ? query.trim() : intent);
  }

  const isRepoInput = !immediate && !exclude && source === 'github';
  const visible = showAll ? results : results.slice(0, VISIBLE_RESULTS);
  // A described task gets one recommended way, in terms of the result; the
  // tools behind it stay out of the way. Repository searches keep the list.
  const guided = !isRepoInput && state === 'results' && results.length > 0;
  const best = results[0];
  const bestInstalled = best ? installedProjects.find((p) => p.projectId.toLowerCase() === `${best.owner}--${best.repo}`.toLowerCase())?.status === 'ready' : false;

  if (pending) {
    const name = friendlyProjectName(pending.repo);
    return (
      <div className="ui-page ui-page--narrow">
        <h1 className="ui-h1">{t('setup.discovery.confirmTitle', { name })}</h1>
        <div className="ui-card ui-stack">
          <strong>{pending.owner}/{pending.repo}</strong>
          <p>{t('setup.discovery.confirmMessage')}</p>
          <p className="ui-small ui-muted">{t('setup.discovery.confirmDetail')}</p>
          <div className="ui-row">
            <Button variant="primary" loading={!!installingId} onClick={() => install(pending, name)}>{t('setup.discovery.confirmLabel')}</Button>
            <Button variant="secondary" onClick={() => setPending(null)}>{t('common.cancel')}</Button>
          </div>
        </div>
      </div>
    );
  }

  if (state === 'review') {
    return (
      <div className="ui-page ui-page--narrow">
        <BackButton onClick={onBack} />
        <h1 className="ui-h1">{t('jobs.task.alternative')}</h1>
        <form className="ui-stack" onSubmit={(event) => { event.preventDefault(); if (query.trim()) void search(); }}>
          <input className="ui-input" aria-label={t('jobs.task.alternative')} value={query} maxLength={300} onChange={(event) => setQuery(event.target.value)} />
          <p className="ui-small ui-muted">{t('jobs.task.privacy')}</p>
          <div className="ui-row">
            <Button type="submit" variant="primary" disabled={!query.trim()}>{t('jobs.task.searchAI')}</Button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} />
      {state === 'results' && (
        <h1 className="ui-h1">{immediate ? goal || t('setup.discovery.suggestedByAI') : guided ? sentenceCase(intent) : headingFor(intent)}</h1>
      )}

      {guided && best && (
        <>
          <div className="ui-card pf-card pf-card--recommended">
            <span className="pf-card__icon"><Icon name={iconForText(`${goal ?? intent} ${best.description}`)} size={20} /></span>
            <div className="pf-card__body">
              <h2 className="pf-card__title">{bestInstalled ? friendlyProjectName(best.repo) : t('jobs.task.candidate', { tool: friendlyProjectName(best.repo) })}</h2>
              {!bestInstalled && <p className="pf-card__desc">{t('jobs.task.check')}</p>}
            </div>
            <Button
              className="pf-card__action"
              variant="primary"
              size="lg"
              loading={installingId === `${best.owner}--${best.repo}`}
              onClick={() => void handleUse(best)}
            >
              {bestInstalled ? t(hasKey && navigator.onLine ? 'setup.discovery.plan' : 'setup.discovery.start') : t('setup.discovery.setItUp')}
            </Button>
          </div>
          {results.length > 1 && (
            <Disclosure label={t('setup.discovery.otherWays')}>
              <ul className="ui-stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {results.slice(1, VISIBLE_RESULTS).map((card) => {
                  const projectId = `${card.owner}--${card.repo}`;
                  const isInstalled = installedProjects.find((p) => p.projectId === projectId)?.status === 'ready';
                  const name = friendlyProjectName(card.repo);
                  return (
                    <li key={projectId} className="ui-card pf-card">
                      <div className="pf-card__body">
                        <h3 className="pf-card__title">{name}</h3>
                        {(source === 'llm' || getLanguage() === 'en') && <p className="pf-card__desc">{card.description}</p>}
                      </div>
                      <Button className="pf-card__action" variant="secondary" loading={installingId === projectId} onClick={() => void handleUse(card)}>
                        {isInstalled ? t('setup.open') : t('setup.discovery.useThis')}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          )}
          <div className="ui-row">
            {source === 'local' && hasKey && navigator.onLine
              ? <Button variant="ghost" size="sm" onClick={() => {
                  skippedSuggestion.current = (best.owner + '--' + best.repo).toLowerCase();
                  void search();
                }}>{t('jobs.task.searchAI')}</Button>
              : <Button variant="ghost" size="sm" onClick={onBack}>{t('setup.discovery.notWhatINeed')}</Button>}
          </div>
        </>
      )}

      {state === 'loading' && (
        <div className="pf-center" role="status">
          <Progress label={t('setup.discovery.searching')} />
          <p className="ui-muted">{t(planning ? 'setup.install.stageGenerating' : 'setup.discovery.finding')}</p>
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
                    {(source === 'llm' || getLanguage() === 'en') && <p className="pf-card__desc">{card.description}</p>}
                    {card.why && (source === 'llm' || getLanguage() === 'en') && <p className="pf-card__why">{card.why}</p>}
                    {source === 'llm' && <p className="pf-card__why">{t('setup.discovery.suggestedByAI')}</p>}
                  </div>
                  <Button
                    className="pf-card__action"
                    variant={index === 0 && !isInstalled ? 'primary' : 'secondary'}
                    loading={isInstalling}
                    onClick={() => void handleUse(card)}
                    aria-label={t('setup.discovery.actionFor', { action: isInstalled ? t('setup.open') : t('setup.discovery.useThis'), name })}
                  >
                    {isInstalled ? t('setup.open') : t('setup.discovery.useThis')}
                  </Button>
                </li>
              );
            })}
          </ul>
          <div className="ui-row">
            {!showAll && results.length > VISIBLE_RESULTS && (
              <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>{t('setup.discovery.showMore')}</Button>
            )}
            <Button variant="ghost" size="sm" onClick={exclude && !immediate ? () => setState('review') : onBack}>{t('setup.discovery.differentWords')}</Button>
          </div>
          {!hasKey && (
            <Notice action={<Button size="sm" onClick={onNeedKey}>{t('setup.discovery.connect')}</Button>}>
              {t('setup.discovery.nameMatchesNotice')}
            </Notice>
          )}
        </>
      )}

      {state === 'empty' && (
        <div className="pf-center">
          <h2 className="ui-h2">{t(isRepoInput ? 'setup.discovery.nothingFound' : 'setup.discovery.noEvidence')}</h2>
          <p className="ui-muted">
            {isRepoInput
              ? t('setup.discovery.emptyRepoHint')
              : t('setup.discovery.emptyTaskHint')}
          </p>
          <div><Button variant="secondary" onClick={exclude && !immediate ? () => setState('review') : onBack}>{t('setup.discovery.differentWords')}</Button></div>
        </div>
      )}

      {state === 'error' && (
        <div className="pf-center" role="alert">
          <h2 className="ui-h2">
            {errorKind === 'key'
              ? t('setup.discovery.errorKey')
              : errorKind === 'offline'
                ? t('setup.discovery.errorOffline')
                : errorKind === 'rate'
                  ? t('setup.discovery.errorRate')
                  : t('setup.discovery.errorGeneric')}
          </h2>
          <div className="ui-row">
            {errorKind === 'key'
              ? <Button variant="primary" onClick={onNeedKey}>{t('setup.discovery.connect')}</Button>
              : <Button variant="primary" onClick={() => void search()}>{t('common.tryAgain')}</Button>}
            <Button variant="secondary" onClick={onBack}>{t('common.back')}</Button>
          </div>
          <ReportProblem area="search" error={error} />
          {error && errorKind !== 'key' && (
            <Disclosure label={t('setup.details')}><div className="ui-small ui-muted ui-mono">{error}</div></Disclosure>
          )}
        </div>
      )}
    </div>
  );
}
