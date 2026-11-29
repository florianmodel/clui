import { useCallback, useEffect, useRef, useState } from 'react';
import type { SourceBuildJob, SourceBuildRecipe, SourceBuildSettings } from '@gui-bridge/shared';

function normalizeRepository(value: string): string {
  const trimmed = value.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const match = trimmed.match(/github\.com[/:]([^/]+)\/([^/]+)/i);
  return match ? `${match[1]}/${match[2]}` : trimmed.replace(/^\/+|\/+$/g, '');
}

function isActive(job: SourceBuildJob): boolean {
  return ['dispatching', 'queued', 'running', 'canceling', 'interrupted'].includes(job.state);
}

const recipes: Array<{ value: SourceBuildRecipe; label: string; detail: string }> = [
  { value: 'yt-dlp', label: 'yt-dlp', detail: 'Python · Windows executable' },
  { value: 'fzf', label: 'fzf', detail: 'Go · Windows executable' },
];

export function SourceBuildPanel() {
  const [settings, setSettings] = useState<SourceBuildSettings | null>(null);
  const [repo, setRepo] = useState('');
  const [ref, setRef] = useState('main');
  const [token, setToken] = useState('');
  const [recipe, setRecipe] = useState<SourceBuildRecipe>('yt-dlp');
  const [commit, setCommit] = useState('');
  const [jobs, setJobs] = useState<SourceBuildJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [workflowPath, setWorkflowPath] = useState('');
  const [error, setError] = useState('');
  const jobsRef = useRef<SourceBuildJob[]>([]);
  const refreshSequence = useRef(0);
  const mountedRef = useRef(true);
  const refreshInFlight = useRef(false);

  const replaceJobs = useCallback((next: SourceBuildJob[]) => {
    const sorted = [...next].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    jobsRef.current = sorted;
    setJobs(sorted);
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const response = await window.electronAPI.sourceBuilds.settings();
      if (!mountedRef.current) return;
      // An unconfigured account is a valid first-run state.
      if (!response.ok) { setError(response.error ?? 'Could not load build settings.'); return; }
      if (!response.settings) return;
      setSettings(response.settings);
      setRepo(response.settings.repository);
      setRef(response.settings.ref || 'main');
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not load build settings.');
    }
  }, []);

  const refreshJobs = useCallback(async (onlyActive = false) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    const sequence = ++refreshSequence.current;
    try {
      const response = await window.electronAPI.sourceBuilds.list();
      if (!mountedRef.current || sequence !== refreshSequence.current || !response.ok) {
        if (mountedRef.current && sequence === refreshSequence.current && !response.ok) setError(response.error ?? 'Could not load build history.');
        return;
      }
      const listed = onlyActive
        ? jobsRef.current.map((old) => response.jobs.find((fresh) => fresh.jobId === old.jobId) ?? old)
        : response.jobs;
      replaceJobs(listed);

      // list() is local history; refresh each active job from GitHub/backend.
      const active = listed.filter(isActive);
      for (const localJob of active) {
        if (!mountedRef.current || sequence !== refreshSequence.current) return;
        try {
          const current = await window.electronAPI.sourceBuilds.refresh({ jobId: localJob.jobId });
          if (!mountedRef.current || sequence !== refreshSequence.current || !current.ok || !current.job) continue;
          const existing = jobsRef.current.find((job) => job.jobId === current.job!.jobId);
          if (!existing || current.job.updatedAt >= existing.updatedAt) {
            replaceJobs(jobsRef.current.map((job) => job.jobId === current.job!.jobId ? current.job! : job));
          }
        } catch {
          // Keep the last known state; the next bounded poll can retry.
        }
      }
    } catch (cause) {
      if (mountedRef.current && sequence === refreshSequence.current) setError(cause instanceof Error ? cause.message : 'Could not load build history.');
    } finally {
      refreshInFlight.current = false;
    }
  }, [replaceJobs]);

  useEffect(() => {
    void loadSettings();
    void refreshJobs();
    return () => { mountedRef.current = false; refreshSequence.current += 1; };
  }, [loadSettings, refreshJobs]);

  useEffect(() => {
    if (!jobs.some(isActive)) return undefined;
    const timer = window.setInterval(() => { void refreshJobs(true); }, 5000);
    return () => window.clearInterval(timer);
  }, [jobs, refreshJobs]);

  async function saveSettings() {
    const repository = normalizeRepository(repo);
    if (!repository || repository.split('/').length !== 2) { setError('Enter your GitHub Actions repository as owner/repo.'); return; }
    if (!ref.trim()) { setError('Enter the branch or ref to use.'); return; }
    setSaving(true); setError('');
    try {
      const response = await window.electronAPI.sourceBuilds.configure({ repository, ref: ref.trim(), ...(token ? { token } : {}) });
      if (!mountedRef.current) return;
      if (!response.ok || !response.settings) { setError(response.error ?? 'Could not save build settings.'); return; }
      setSettings(response.settings); setRepo(response.settings.repository); setRef(response.settings.ref); setToken('');
    } catch (cause) { if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not save build settings.'); }
    finally { if (mountedRef.current) setSaving(false); }
  }

  async function saveWorkflow() {
    setError('');
    try {
      const response = await window.electronAPI.sourceBuilds.saveWorkflow();
      if (!mountedRef.current) return;
      if (!response.ok && !response.canceled) setError(response.error ?? 'Could not save the workflow file.');
      else if (response.filePath) setWorkflowPath(response.filePath);
    } catch (cause) { if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not save the workflow file.'); }
  }

  async function startBuild() {
    const normalized = commit.trim().toLowerCase();
    if (!settings?.hasToken) { setError('Save a GitHub token before starting a build.'); return; }
    if (!/^[0-9a-f]{40}$/.test(normalized)) { setError('Enter the exact 40-character commit SHA from the source repository.'); return; }
    setBusy(true); setError('');
    try {
      const response = await window.electronAPI.sourceBuilds.start({ recipe, commit: normalized });
      if (!mountedRef.current) return;
      if (!response.ok || !response.job) { setError(response.error ?? 'Could not start the GitHub build.'); return; }
      replaceJobs([response.job, ...jobsRef.current.filter((job) => job.jobId !== response.job!.jobId)]);
    } catch (cause) { if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not start the GitHub build.'); }
    finally { if (mountedRef.current) setBusy(false); }
  }

  async function cancel(job: SourceBuildJob) {
    if (!isActive(job)) return;
    try {
      const response = await window.electronAPI.sourceBuilds.cancel({ jobId: job.jobId });
      if (!mountedRef.current) return;
      if (!response.ok) setError(response.error ?? 'Could not cancel the build.');
      else if (response.job) replaceJobs(jobsRef.current.map((item) => item.jobId === job.jobId ? response.job! : item));
    } catch (cause) { if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not cancel the build.'); }
  }

  async function openRun(job: SourceBuildJob) {
    try {
      const response = await window.electronAPI.sourceBuilds.openRun({ jobId: job.jobId });
      if (mountedRef.current && !response.ok) setError(response.error ?? 'Could not open the GitHub Actions run.');
    } catch (cause) { if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not open the GitHub Actions run.'); }
  }

  return (
    <section style={styles.panel} aria-labelledby="source-build-heading">
      <div style={styles.eyebrow}>OPTIONAL · USER-OWNED GITHUB ACTIONS</div>
      <h2 id="source-build-heading" style={styles.title}>Build from source on GitHub</h2>
      <p style={styles.muted}>Use your own Actions repository to build a Windows executable from a pinned source commit. Builds use your GitHub Actions minutes.</p>
      <div style={styles.notice}><strong>One-time setup</strong><span>Save the workflow into your build repository, commit it to the default branch, then choose that ref below.</span></div>

      <div style={styles.row}><button type="button" style={styles.secondaryBtn} onClick={() => void saveWorkflow()}>Save clui-windows-build.yml</button>{workflowPath && <span style={styles.success}>Saved to {workflowPath}</span>}</div>

      <div style={styles.fields}>
        <label style={styles.label}>Build repository<input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="your-account/clui-builds" style={styles.input} /></label>
        <label style={styles.label}>Workflow ref<input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="main" style={styles.input} /></label>
        <label style={styles.label}>Fine-grained PAT {settings?.hasToken && <span style={styles.tokenSaved}>saved</span>}<input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={settings?.hasToken ? 'Leave blank to keep saved token' : 'Token is never shown or echoed'} style={styles.input} autoComplete="new-password" /></label>
      </div>
      <p style={styles.hint}>Token permissions for the build repository: Contents read, Actions write, and Metadata read. Never commit the token, signing keys, or other secrets to the repository.</p>
      <button type="button" style={styles.secondaryBtn} onClick={() => void saveSettings()} disabled={saving}>{saving ? 'Saving…' : 'Save build settings'}</button>

      <div style={styles.divider} />
      <div style={styles.fields}>
        <label style={styles.label}>Recipe<select value={recipe} onChange={(e) => setRecipe(e.target.value as SourceBuildRecipe)} style={styles.input}>{recipes.map((item) => <option key={item.value} value={item.value}>{item.label} — {item.detail}</option>)}</select></label>
        <label style={styles.label}>Exact source commit SHA<input value={commit} onChange={(e) => setCommit(e.target.value)} placeholder="40-character commit SHA" style={styles.input} spellCheck={false} /></label>
      </div>
      <button type="button" style={styles.primaryBtn} onClick={() => void startBuild()} disabled={busy || !settings?.hasToken}>{busy ? 'Dispatching…' : 'Build on GitHub'}</button>
      {error && <div role="alert" style={styles.error}>{error}</div>}

      <div style={styles.historyHeader}><h3 style={styles.heading}>Source builds</h3><button type="button" style={styles.refreshBtn} onClick={() => void refreshJobs()}>Refresh</button></div>
      {jobs.length === 0 ? <div style={styles.empty}>No source builds yet.</div> : <div style={styles.jobs}>{jobs.map((job) => <article key={job.jobId} style={styles.job}>
        <div style={styles.jobTop}><div><strong>{job.recipe}</strong><div style={styles.muted}>{job.repository} · <span style={styles.sha}>{job.commit}</span></div></div><span style={{ ...styles.state, color: job.state === 'complete' ? 'var(--green)' : job.state === 'failed' ? 'var(--red)' : 'var(--text-muted)' }}>{job.state}</span></div>
        <div style={styles.jobActions}><span style={styles.muted}>{job.message || 'Waiting for status…'}{job.state === 'complete' && ' · Windows build finished — download ZIP from GitHub'}</span>{isActive(job) && <button type="button" style={styles.smallBtn} onClick={() => void cancel(job)} disabled={job.state === 'canceling'}>{job.state === 'canceling' ? 'Canceling…' : 'Cancel'}</button>}{job.runUrl && <button type="button" style={styles.smallBtn} onClick={() => void openRun(job)}>Open run</button>}</div>
      </article>)}</div>}
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 14, padding: 20, border: '1px solid var(--border)', background: 'var(--surface)', borderRadius: 14 },
  eyebrow: { fontSize: 10, fontWeight: 800, letterSpacing: '0.12em', color: 'var(--text-muted)' },
  title: { margin: 0, color: 'var(--text)', fontSize: 18 },
  heading: { margin: 0, color: 'var(--text)', fontSize: 14 },
  muted: { color: 'var(--text-muted)', fontSize: 11, lineHeight: 1.5 },
  notice: { display: 'flex', flexDirection: 'column', gap: 3, padding: '11px 12px', borderRadius: 8, background: 'var(--surface-2)', color: 'var(--text)', fontSize: 12 },
  row: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' as const },
  fields: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 },
  label: { display: 'flex', flexDirection: 'column', gap: 5, color: 'var(--text-muted)', fontSize: 11, fontWeight: 700 },
  input: { width: '100%', boxSizing: 'border-box' as const, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 7, color: 'var(--text)', padding: '9px 10px', fontSize: 12, fontFamily: 'inherit' },
  primaryBtn: { alignSelf: 'flex-start', border: 0, borderRadius: 8, background: 'var(--accent)', color: 'var(--bg)', padding: '10px 14px', fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' },
  secondaryBtn: { alignSelf: 'flex-start', border: '1px solid var(--border)', borderRadius: 8, background: 'transparent', color: 'var(--text)', padding: '9px 12px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 },
  hint: { margin: 0, color: 'var(--text-muted)', fontSize: 11, lineHeight: 1.5 },
  tokenSaved: { color: 'var(--green)', fontWeight: 500 },
  success: { color: 'var(--green)', fontSize: 11 },
  divider: { height: 1, background: 'var(--border)', margin: '4px 0' },
  error: { color: 'var(--red)', fontSize: 12 },
  historyHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 },
  refreshBtn: { border: '1px solid var(--border)', borderRadius: 6, background: 'transparent', color: 'var(--text-muted)', padding: '5px 8px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11 },
  empty: { padding: 14, border: '1px dashed var(--border)', borderRadius: 8, color: 'var(--text-muted)', textAlign: 'center' as const, fontSize: 11 },
  jobs: { display: 'flex', flexDirection: 'column', gap: 7 },
  job: { display: 'flex', flexDirection: 'column', gap: 8, padding: '11px 12px', border: '1px solid var(--border)', borderRadius: 8 },
  jobTop: { display: 'flex', justifyContent: 'space-between', gap: 8, color: 'var(--text)', fontSize: 12 },
  sha: { fontFamily: 'var(--font-mono)', fontSize: 10 },
  state: { fontSize: 10, fontWeight: 800, textTransform: 'capitalize' as const },
  jobActions: { display: 'flex', alignItems: 'center', gap: 7 },
  smallBtn: { marginLeft: 'auto', border: '1px solid var(--border)', borderRadius: 6, background: 'transparent', color: 'var(--text-muted)', padding: '4px 7px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 10 },
};
