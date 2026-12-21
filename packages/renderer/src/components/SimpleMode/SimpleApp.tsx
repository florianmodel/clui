import { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react';
import type { ProjectMeta, SearchResult, UISchema, ExecLogEvent, Creation } from '@gui-bridge/shared';

import { HomeScreen } from './screens/HomeScreen.js';
import { fileInputPaths } from './screens/resultSizes.js';
import { Sidebar } from './components/Sidebar.js';
import { SimpleSettings } from './components/SimpleSettings.js';
import { ConnectAIDialog } from './components/ConnectAIDialog.js';
import { testedAlternative, transferFiles } from './alternatives.js';
import { matchCatalogJob, sampleFailure } from '@gui-bridge/shared';
import { thingsFromCreations, thingsFromProjects, taskTitle, needsDocker } from './things.js';
import type { Thing } from './things.js';
import { t as tr, useT } from '../../i18n/index.js';

const AssistantScreen = lazy(async () => ({ default: (await import('./screens/AssistantScreen.js')).AssistantScreen }));
const DiscoveryScreen = lazy(async () => ({ default: (await import('./screens/DiscoveryScreen.js')).DiscoveryScreen }));
const InstallingScreen = lazy(async () => ({ default: (await import('./screens/InstallingScreen.js')).InstallingScreen }));
const GuidedForm = lazy(async () => ({ default: (await import('./screens/GuidedForm.js')).GuidedForm }));
const ResultScreen = lazy(async () => ({ default: (await import('./screens/ResultScreen.js')).ResultScreen }));
const FinderHomeScreen = lazy(async () => ({ default: (await import('./screens/FinderHomeScreen.js')).FinderHomeScreen }));
const FinderFolderScreen = lazy(async () => ({ default: (await import('./screens/FinderFolderScreen.js')).FinderFolderScreen }));
const FinderFileScreen = lazy(async () => ({ default: (await import('./screens/FinderFileScreen.js')).FinderFileScreen }));
const CompatibilityScreen = lazy(async () => ({ default: (await import('./screens/CompatibilityScreen.js')).CompatibilityScreen }));
const WebAppScreen = lazy(async () => ({ default: (await import('./screens/WebAppScreen.js')).WebAppScreen }));
const PageScreen = lazy(async () => ({ default: (await import('./screens/PageScreen.js')).PageScreen }));

// ── Types ─────────────────────────────────────────────────────────────────────

type BackTarget =
  | { type: 'home'; query?: string }
  | { type: 'finderHome' }
  | { type: 'finderFolder'; folderPath: string }
  | { type: 'finderFile'; filePath: string };

interface Recovery {
  original?: GuidedState;
  paths: string[];
  excluded: string[];
}

interface OpenProjectOptions {
  recovery?: Recovery;
  task?: string;
  workflowId?: string;
  sourceFilePath?: string;
  backTo?: BackTarget;
}

type GuidedState = {
  task?: string;
  sampleError?: string;
  excluded?: string[];
  initialDestination?: string;
  projectId: string;
  workflowId?: string;
  schema: UISchema;
  schemaSource?: string;
  initialValues?: Record<string, unknown>;
  contextHint?: { title: string; description: string };
  backTo?: BackTarget;
};

type Screen =
  | { type: 'home'; query?: string }
  | { type: 'voice' }
  | { type: 'page'; creationId: string }
  | { type: 'discovery'; intent: string; goal?: string; recovery?: Recovery }
  | { type: 'finderHome'; backTo?: BackTarget }
  | { type: 'finderFolder'; folderPath: string; backTo?: BackTarget }
  | { type: 'finderFile'; filePath: string; backTo?: BackTarget }
  | { type: 'installing'; owner: string; repo: string; projectName: string; searchResult?: SearchResult; intent?: string; goal?: string; backTo?: BackTarget; launchFilePath?: string; recovery?: Recovery }
  | { type: 'compatibility'; project: ProjectMeta; backTo?: BackTarget; task?: string; recovery?: Recovery }
  | { type: 'web-app'; project: ProjectMeta; url: string; backTo?: BackTarget }
  | ({ type: 'guided' } & GuidedState)
  | ({ type: 'result'; outputFiles: string[]; outputDir: string; logs: ExecLogEvent[]; lastValues: Record<string, unknown> } & GuidedState);

interface Props {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onSwitchToClassic: () => void;
}

function getAutoFillStep(schema: UISchema, workflowId?: string): UISchema['workflows'][number]['steps'][number] | null {
  const workflow = schema.workflows.find((w) => w.id === workflowId) ?? schema.workflows[0];
  if (!workflow) return null;
  const visibleSteps = workflow.steps.filter((step) => !step.advanced || step.required);
  const fileSteps = visibleSteps.filter((step) => step.type === 'file_input');
  return fileSteps.length === 1 ? fileSteps[0] : null;
}

function buildFileLaunchOptions(schema: UISchema, filePath: string, workflowId?: string): Pick<GuidedState, 'initialValues' | 'contextHint'> {
  const fileStep = getAutoFillStep(schema, workflowId);
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath;
  if (!fileStep) {
    return { contextHint: { title: fileName, description: tr('shell.fileHint') } };
  }
  return { initialValues: { [fileStep.id]: fileStep.multiple ? [filePath] : filePath } };
}

function workflowTitle(schema: UISchema, workflowId?: string): string {
  const wf = schema.workflows.find((w) => w.id === workflowId) ?? schema.workflows[0];
  return wf ? taskTitle(wf) : schema.projectName;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function SimpleApp({ theme, onToggleTheme, onSwitchToClassic }: Props) {
  const t = useT();
  const [screen, setScreen] = useState<Screen>({ type: 'home' });
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [schemas, setSchemas] = useState<Map<string, UISchema>>(new Map());
  const [creations, setCreations] = useState<Creation[]>([]);
  const [dockerRunning, setDockerRunning] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [settings, setSettings] = useState<'general' | 'docker' | null>(null);
  const showSettings = settings !== null;
  const [keyPrompt, setKeyPrompt] = useState<{ reason?: string } | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<{ ok: boolean; detail?: string } | null>(null);
  const [navigationError, setNavigationError] = useState(false);
  const restoring = useRef(false);
  // Bumped after an AI key is connected so the screen that needed it retries.
  const [retryKey, setRetryKey] = useState(0);

  // A job that is running right now (null when idle). Leaving its screen stops it.
  const runningJob = useRef<string | null>(null);
  // Same fact for the sidebar: which row to mark as running, and its name.
  const [running, setRunning] = useState<{ key?: string; title: string } | null>(null);
  // Every navigation bumps this; slow async opens check it before switching.
  const navSeq = useRef(0);

  // ── Data ──────────────────────────────────────────────────────────────
  const refreshRevision = useRef(0);
  const refreshProjects = useCallback(async () => {
    const revision = ++refreshRevision.current;
    let res;
    try {
      res = await window.electronAPI.projects.list();
    } catch {
      if (revision === refreshRevision.current) setNavigationError(true);
      return;
    }
    if (revision !== refreshRevision.current) return;
    const ready = res.projects.filter((p) => p.status === 'ready' && p.projectType !== 'web-app');
    const entries = await Promise.all(ready.map(async (p) => {
      const got = await window.electronAPI.projects.get({ projectId: p.projectId }).catch(() => null);
      return got?.ok && got.schema ? [p.projectId, got.schema] as const : null;
    }));
    if (revision !== refreshRevision.current) return;
    setProjects(res.projects);
    setNavigationError(false);
    setSchemas(new Map(entries.filter((e): e is readonly [string, UISchema] => e !== null)));
  }, []);

  const refreshCreations = useCallback(async () => {
    try {
      setCreations(await window.electronAPI.creations.list());
    } catch {
      setCreations([]);
    }
  }, []);

  useEffect(() => {
    void refreshProjects();
    void refreshCreations();
    window.electronAPI.docker.checkHealth().then((res) => setDockerRunning(res.ok)).catch(() => setDockerRunning(false));
    const cleanupDocker = window.electronAPI.on.dockerStatus((ev) => setDockerRunning(ev.running));
    // A setup can finish after the person left its screen; keep Your things current.
    const cleanupInstall = window.electronAPI.on.installProgress((ev) => {
      if (ev.stage === 'complete' || ev.stage === 'error') void refreshProjects();
    });

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      cleanupDocker();
      cleanupInstall();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshProjects, refreshCreations]);

  const things: Thing[] = [
    ...thingsFromProjects(projects, schemas, dockerRunning),
    ...thingsFromCreations(creations),
  ];

  const needKey = useCallback((reason?: string) => setKeyPrompt({ reason }), []);

  // ── Navigation ────────────────────────────────────────────────────────

  /** Asks before leaving a running job. Resolves true when it's fine to leave. */
  async function confirmLeave(): Promise<boolean> {
    if (!runningJob.current) return true;
    const res = await window.electronAPI.dialog.confirm({
      title: t('shell.leave.title'),
      message: t('shell.leave.message', { name: runningJob.current }),
      detail: t('shell.leave.detail'),
      confirmLabel: t('shell.leave.confirm'),
    });
    // The form stops its run when it unmounts.
    if (res.confirmed) { runningJob.current = null; setRunning(null); }
    return res.confirmed;
  }

  async function go(next: Screen) {
    if (!(await confirmLeave())) return;
    navSeq.current += 1;
    setScreen(next);
  }

  function navigateTo(target?: BackTarget) {
    if (!target || target.type === 'home') { void go({ type: 'home', query: target?.query }); return; }
    if (target.type === 'finderHome') { void go({ type: 'finderHome' }); return; }
    if (target.type === 'finderFolder') { void go({ type: 'finderFolder', folderPath: target.folderPath }); return; }
    void go({ type: 'finderFile', filePath: target.filePath });
  }

  const openProject = useCallback(async (projectId: string, options?: OpenProjectOptions) => {
    if (!(await confirmLeave())) return;
    const seq = ++navSeq.current;
    const stale = () => seq !== navSeq.current;
    const backTo = options?.backTo ?? { type: 'home' as const };

    let res;
    try {
      res = await window.electronAPI.projects.get({ projectId });
    } catch {
      if (!stale()) setNavigationError(true);
      return;
    }
    if (stale()) return;
    const meta = res.meta;
    const catalog = matchCatalogJob(options?.task ?? '');
    const workflowId = options?.workflowId ?? (catalog?.projectId.toLowerCase() === projectId.toLowerCase() ? catalog.workflow.id : undefined);

    if (res.ok && meta?.projectType === 'web-app' && workflowId === undefined) {
      let launched;
      try {
        launched = await window.electronAPI.projects.launch({ projectId });
      } catch {
        if (!stale()) setNavigationError(true);
        return;
      }
      if (stale()) return;
      if (launched.ok && launched.url) setScreen({ type: 'web-app', project: meta, url: launched.url, backTo });
      else setScreen({ type: 'compatibility', project: { ...meta, supportReason: launched.error ?? meta.supportReason }, backTo, task: options?.task, recovery: options?.recovery });
      return;
    }
    const selected = workflowId !== undefined ? res.schema?.workflows.find(w => w.id === workflowId) : res.schema?.workflows[0];
    if (workflowId !== undefined && !selected && res.schema) {
      if (meta) setScreen({ type: 'compatibility', project: { ...meta, supportReason: t('shell.navigation.failed') }, backTo, task: options?.task, recovery: options?.recovery });
      else setNavigationError(true);
      return;
    }
    const sample = selected && sampleFailure(meta?.verification, selected.id);
    if (res.ok && meta && !sample && (meta.status === 'unsupported' || meta.status === 'error')) {
      setScreen({ type: 'compatibility', project: meta, backTo, task: options?.task, recovery: options?.recovery });
      return;
    }
    // An unavailable Docker daemon does not invalidate an installed job.
    const dockerOnly = !sample && !!meta && needsDocker(meta) && !(await window.electronAPI.docker.checkHealth().then((h) => h.ok).catch(() => false));
    if (stale()) return;
    if (dockerOnly) {
      setSettings('docker');
      return;
    }
    if (!res.ok || !res.schema) {
      if (meta) {
        setScreen({ type: 'compatibility', project: { ...meta, supportReason: res.error ?? t('setup.install.failed') }, backTo, task: options?.task, recovery: options?.recovery });
      } else {
        setNavigationError(true);
      }
      return;
    }
    const recovery = options?.recovery;
    const fileLaunch = options?.sourceFilePath ? buildFileLaunchOptions(res.schema, options.sourceFilePath, workflowId) : {};
    if (recovery && selected) fileLaunch.initialValues = transferFiles(selected, recovery.paths);
    setScreen({
      type: 'guided',
      projectId,
      sampleError: sample ? sample.detail || 'Sample failed' : undefined,
      initialDestination: recovery?.original?.initialDestination,
      excluded: recovery?.excluded,
      task: options?.task,
      workflowId,
      schema: res.schema,
      schemaSource: meta?.schemaSource,
      backTo,
      ...fileLaunch,
    });
  // confirmLeave only reads refs and stable APIs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleInstallComplete = useCallback(async (projectId: string, options?: OpenProjectOptions) => {
    await refreshProjects();
    await openProject(projectId, options);
  }, [openProject, refreshProjects]);

  async function openThing(thing: Thing) {
    if (thing.kind === 'page' && thing.creationId) {
      await go({ type: 'page', creationId: thing.creationId });
      return;
    }
    if (thing.projectId) await openProject(thing.projectId, { workflowId: thing.workflowId });
  }

  async function removeThing(thing: Thing) {
    if (thing.kind === 'page' && thing.creationId) {
      const res = await window.electronAPI.dialog.confirm({
        title: t('shell.moveToTrash'),
        message: t('shell.trash.message', { name: thing.title }),
        confirmLabel: t('shell.moveToTrash'),
      });
      if (!res.confirmed) return;
      const res2 = await window.electronAPI.creations.remove({ id: thing.creationId });
      if (res2.ok && screen.type === 'page' && screen.creationId === thing.creationId) setScreen({ type: 'home' });
      await refreshCreations();
      return;
    }
    if (!thing.projectId) return;
    const jobCount = things.filter((t) => t.projectId === thing.projectId).length;
    const res = await window.electronAPI.dialog.confirm({
      title: t('shell.removeFromClui'),
      message: jobCount > 1
        ? t('shell.remove.messageOthers', { name: thing.title, count: jobCount - 1 })
        : t('shell.remove.message', { name: thing.title }),
      detail: t('shell.remove.detail'),
      confirmLabel: t('shell.remove.confirm'),
    });
    if (!res.confirmed) return;
    const open = screen.type === 'guided' || screen.type === 'result' ? screen.projectId
      : screen.type === 'web-app' || screen.type === 'compatibility' ? screen.project.projectId : undefined;
    if (open === thing.projectId) {
      if (!(await confirmLeave())) return;
      navSeq.current += 1;
      setScreen({ type: 'home' });
    }
    await window.electronAPI.projects.remove({ projectId: thing.projectId });
    await refreshProjects();
  }

  async function restoreThing(thing: Thing) {
    const projectId = thing.projectId;
    if (!projectId || restoring.current || !projects.some(p => p.projectId === projectId && p.canRollback)) return;
    restoring.current = true;
    setRestoreNotice(null);
    try {
      const consent = await window.electronAPI.dialog.confirm({
        title: t('shell.restore.title'),
        message: t('shell.restore.message', { name: thing.title }),
        confirmLabel: t('shell.restore.action'),
      });
      if (!consent.confirmed) return;
      if (!(await confirmLeave())) return;
      const open = screen.type === 'guided' || screen.type === 'result' ? screen.projectId
        : screen.type === 'web-app' || screen.type === 'compatibility' ? screen.project.projectId : undefined;
      if (open === projectId) {
        navSeq.current += 1;
        setScreen({ type: 'home' });
      }
      const result = await window.electronAPI.projects.rollback({ projectId });
      setRestoreNotice({ ok: result.ok, detail: result.ok ? undefined : result.error });
      await refreshProjects();
    } catch (error) {
      setRestoreNotice({ ok: false, detail: error instanceof Error ? error.message : undefined });
    } finally {
      restoring.current = false;
    }
  }

  async function showThingFile(thing: Thing) {
    if (thing.creationId) await window.electronAPI.creations.showInFolder({ id: thing.creationId });
  }

  async function renameCreation(id: string, title: string): Promise<{ ok: boolean; error?: string }> {
    const res = await window.electronAPI.creations.rename({ id, title });
    if (res.ok) await refreshCreations();
    return { ok: res.ok, error: res.error };
  }

  const activeKey = (() => {
    if (screen.type === 'page') return `page:${screen.creationId}`;
    if (screen.type === 'guided' || screen.type === 'result') {
      const wf = screen.workflowId ?? screen.schema.workflows[0]?.id;
      return things.find((t) => t.projectId === screen.projectId && (t.workflowId === wf || !t.workflowId))?.key;
    }
    if (screen.type === 'web-app') return `app:${screen.project.projectId}`;
    return undefined;
  })();

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <div style={styles.root} data-theme={theme}>
      {!isOnline && (
        <div style={styles.offlineBanner} role="status">
          {t('shell.offline')}
        </div>
      )}

      <div style={styles.layout}>
        <Sidebar
          things={things}
          activeKey={activeKey}
          isHomeActive={screen.type === 'home'}
          runningKey={running?.key}
          runningTitle={running?.title}
          onNew={() => void go({ type: 'home' })}
          onOpenThing={(t) => void openThing(t)}
          onRemoveThing={(t) => void removeThing(t)}
          rollbackProjects={new Set(projects.filter(p => p.canRollback).map(p => p.projectId))}
          onRestoreThing={(t) => void restoreThing(t)}
          onShowThingFile={(t) => void showThingFile(t)}
          onOpenSettings={() => setSettings('general')}
        />

        <main style={styles.main}>
          {navigationError && (
            <div role="alert">
              {t('shell.navigation.failed')}
              <button type="button" onClick={() => setNavigationError(false)}>{t('common.close')}</button>
            </div>
          )}
          {restoreNotice && (
            <div role={restoreNotice.ok ? 'status' : 'alert'}>
              {t(restoreNotice.ok ? 'shell.restore.success' : 'shell.restore.failed')}
              {!restoreNotice.ok && restoreNotice.detail && <p>{restoreNotice.detail}</p>}
              <button type="button" onClick={() => setRestoreNotice(null)}>{t('common.close')}</button>
            </div>
          )}
          <Suspense fallback={<div role="status" className="ui-page">{t('jobs.finder.loading')}</div>}>
          {screen.type === 'home' && (
            <HomeScreen
              offline={!isOnline}
              key={screen.query ?? ''}
              things={things}
              initialQuery={screen.query}
              onAsk={(intent) => void go({ type: 'discovery', intent })}
              onVoice={() => void go({ type: 'voice' })}
              onOpenThing={(t) => void openThing(t)}
              onOpenFile={(filePath) => void go({ type: 'finderFile', filePath, backTo: { type: 'home' } })}
              onOpenFolder={(folderPath) => void go({ type: 'finderFolder', folderPath, backTo: { type: 'home' } })}
              onOpenRecent={() => void go({ type: 'finderHome', backTo: { type: 'home' } })}
            />
          )}

          {screen.type === 'page' && (() => {
            const page = things.find((t) => t.creationId === screen.creationId);
            if (!page) return null;
            return (
              <PageScreen
                key={screen.creationId}
                creationId={screen.creationId}
                title={page.title}
                createdAt={page.createdAt}
                obscured={showSettings || keyPrompt !== null}
                onBack={() => void go({ type: 'home' })}
                onRename={(title) => renameCreation(screen.creationId, title)}
                onRemove={() => void removeThing(page)}
              />
            );
          })()}

          {screen.type === 'voice' && (
            <AssistantScreen
              autoStart
              key={retryKey}
              onFindTool={(intent, goal) => void go({ type: 'discovery', intent, goal })}
              onOpenPage={(creationId) => void refreshCreations().then(() => go({ type: 'page', creationId }))}
              onTypeInstead={() => void go({ type: 'home' })}
              onNeedKey={() => needKey(t('shell.needKey.voice'))}
              onCreated={() => void refreshCreations()}
            />
          )}

          {screen.type === 'discovery' && (
            <DiscoveryScreen
              key={`${screen.intent}:${retryKey}`}
              intent={screen.intent}
              goal={screen.goal}
              installedProjects={projects}
              exclude={screen.recovery?.excluded}
              immediate={!!screen.recovery || screen.goal !== undefined}
              onInstall={(owner, repo, name, searchResult, task) => {
                void go({ type: 'installing', owner, repo, projectName: name, searchResult, recovery: screen.recovery, intent: task, goal: screen.goal ?? (screen.recovery ? undefined : task), backTo: { type: 'home', query: screen.intent } });
              }}
              onOpenProject={(projectId, workflowId) => void handleInstallComplete(projectId, { workflowId, recovery: screen.recovery, task: screen.intent, backTo: { type: 'home', query: screen.intent } })}
              onBack={() => void go(screen.recovery?.original ? { ...screen.recovery.original, type: 'guided' } : { type: 'home', query: screen.intent })}
              onNeedKey={() => needKey(t('shell.needKey.discovery'))}
            />
          )}

          {screen.type === 'finderHome' && (
            <FinderHomeScreen
              onOpenFolder={(folderPath) => void go({ type: 'finderFolder', folderPath, backTo: { type: 'finderHome' } })}
              onOpenFile={(filePath) => void go({ type: 'finderFile', filePath, backTo: { type: 'finderHome' } })}
              onBack={() => navigateTo(screen.backTo)}
            />
          )}

          {screen.type === 'finderFolder' && (
            <FinderFolderScreen
              folderPath={screen.folderPath}
              onBack={() => navigateTo(screen.backTo)}
              onOpenProject={(projectId) => void openProject(projectId, { backTo: { type: 'finderFolder', folderPath: screen.folderPath } })}
              onInstall={(owner, repo, name) => {
                void go({ type: 'installing', owner, repo, projectName: name, backTo: { type: 'finderFolder', folderPath: screen.folderPath } });
              }}
            />
          )}

          {screen.type === 'finderFile' && (
            <FinderFileScreen
              filePath={screen.filePath}
              onBack={() => navigateTo(screen.backTo)}
              onOpenProject={(projectId, filePath) => {
                void openProject(projectId, { sourceFilePath: filePath, backTo: { type: 'finderFile', filePath } });
              }}
              onInstall={(owner, repo, name, filePath) => {
                void go({ type: 'installing', owner, repo, projectName: name, backTo: { type: 'finderFile', filePath }, launchFilePath: filePath });
              }}
            />
          )}

          {screen.type === 'installing' && (
            <InstallingScreen
              key={`${screen.owner}/${screen.repo}:${retryKey}`}
              owner={screen.owner}
              repo={screen.repo}
              projectName={screen.projectName}
              searchResult={screen.searchResult}
              intent={screen.intent}
              goal={screen.goal}
              onComplete={(projectId) => {
                const catalog = matchCatalogJob(screen.intent ?? '');
                const workflowId = catalog?.projectId.toLowerCase() === projectId.toLowerCase() ? catalog.workflow.id : undefined;
                void handleInstallComplete(projectId, { workflowId, task: screen.intent, recovery: screen.recovery, sourceFilePath: screen.launchFilePath, backTo: screen.backTo });
              }}
              onBack={() => screen.recovery?.original ? void go({ ...screen.recovery.original, type: 'guided' }) : navigateTo(screen.backTo)}
              onNeedKey={() => needKey(t('shell.needKey.setup'))}
            />
          )}

          {screen.type === 'compatibility' && (
            <CompatibilityScreen
              project={screen.project}
              onRetry={() => void go({ type: 'installing', owner: screen.project.owner, repo: screen.project.repo,
                projectName: screen.project.repo, intent: screen.task, recovery: screen.recovery, backTo: screen.backTo })}
              onBack={() => screen.recovery?.original ? void go({ ...screen.recovery.original, type: 'guided' }) : navigateTo(screen.backTo)}
              onFindAlternative={(intent) => void go({ type: 'discovery', intent: screen.task || intent,
                recovery: { paths: [], ...screen.recovery, excluded: [...(screen.recovery?.excluded ?? []), screen.project.projectId] },
              })}
            />
          )}

          {screen.type === 'web-app' && (
            <WebAppScreen
              project={screen.project}
              url={screen.url}
              obscured={showSettings || keyPrompt !== null}
              onBack={() => navigateTo(screen.backTo)}
            />
          )}

          {screen.type === 'guided' && (
            <GuidedForm
              key={`${screen.projectId}:${screen.workflowId ?? ''}`}
              schema={screen.schema}
              projectId={screen.projectId}
              workflowId={screen.workflowId}
              schemaSource={screen.schemaSource}
              initialValues={screen.initialValues}
              sampleError={screen.sampleError}
              initialDestination={screen.initialDestination}
              alternativeLabel={t('jobs.task.searchAI')}
              onAlternative={(values, destination) => {
                const intent = screen.task || workflowTitle(screen.schema, screen.workflowId);
                const recovery: Recovery = {
                  original: { ...screen, initialValues: values, initialDestination: destination },
                  paths: fileInputPaths(screen.schema, screen.workflowId, values),
                  excluded: [...(screen.excluded ?? []), screen.projectId],
                };
                const job = screen.schema.workflows.find(w => w.id === screen.workflowId) ?? screen.schema.workflows[0];
                const local = testedAlternative(job, recovery.excluded, projects.filter(p => dockerRunning || !needsDocker(p)), schemas);
                if (local) void openProject(local.projectId, { workflowId: local.workflowId, task: intent, recovery, backTo: screen.backTo });
                else void go({ type: 'discovery', intent, recovery });
              }}
              contextHint={screen.contextHint}
              onRunningChange={(isRunning) => {
                runningJob.current = isRunning ? workflowTitle(screen.schema, screen.workflowId) : null;
                setRunning(isRunning ? { key: activeKey, title: workflowTitle(screen.schema, screen.workflowId) } : null);
              }}
              onResult={(outputFiles, logs, values, outputDir) => {
                runningJob.current = null;
                setRunning(null);
                const { type: _type, ...guided } = screen;
                navSeq.current += 1;
                setScreen({ ...guided, type: 'result', outputFiles, outputDir, logs, lastValues: values });
              }}
              onBack={() => navigateTo(screen.backTo)}
              onNeedKey={() => needKey(t('shell.needKey.fix'))}
            />
          )}

          {screen.type === 'result' && (
            <ResultScreen
              jobTitle={workflowTitle(screen.schema, screen.workflowId)}
              outputFiles={screen.outputFiles}
              outputDir={screen.outputDir}
              logs={screen.logs}
              inputFiles={fileInputPaths(screen.schema, screen.workflowId, screen.lastValues)}
              onRunAgain={() => {
                const { type: _type, outputFiles: _o, outputDir: _d, logs: _l, lastValues, ...guided } = screen;
                void go({ ...guided, type: 'guided', initialValues: lastValues });
              }}
              onDone={() => navigateTo(screen.backTo)}
            />
          )}
          </Suspense>
        </main>
      </div>

      {showSettings && (
        <SimpleSettings
          showDocker={settings === 'docker'}
          theme={theme}
          onClose={() => setSettings(null)}
          onToggleTheme={onToggleTheme}
          onSwitchToClassic={() => { setSettings(null); onSwitchToClassic(); }}
        />
      )}

      {keyPrompt && (
        <ConnectAIDialog
          reason={keyPrompt.reason}
          onClose={() => setKeyPrompt(null)}
          onConnected={() => { setKeyPrompt(null); setRetryKey((k) => k + 1); }}
        />
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--bg)', overflow: 'hidden' },
  offlineBanner: {
    background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)',
    fontSize: 'var(--fs-xs)', textAlign: 'center', padding: '6px 16px', flexShrink: 0,
  },
  layout: { display: 'flex', flex: 1, overflow: 'hidden' },
  main: { flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', minWidth: 0 },
};
