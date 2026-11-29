import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExportCandidate, ExportJob } from '@gui-bridge/shared';
import { SourceBuildPanel } from './SourceBuildPanel.js';

interface Props {
  onBack?: () => void;
}

const suggestions = [
  { label: 'yt-dlp', value: 'yt-dlp/yt-dlp' },
  { label: 'ripgrep', value: 'BurntSushi/ripgrep' },
];

function normalizeRepository(value: string): string {
  const trimmed = value.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const urlMatch = trimmed.match(/github\.com[/:]([^/]+)\/([^/]+)/i);
  if (urlMatch) return `${urlMatch[1]}/${urlMatch[2]}`;
  return trimmed.replace(/^\/+|\/+$/g, '');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function isActiveJob(job: ExportJob): boolean {
  return ['queued', 'downloading', 'verifying', 'canceling'].includes(job.state);
}

export function ExportScreen({ onBack }: Props) {
  const [repository, setRepository] = useState('');
  const [candidate, setCandidate] = useState<ExportCandidate | null>(null);
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [error, setError] = useState('');
  const [inspectMessage, setInspectMessage] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [starting, setStarting] = useState(false);
  const inspectSequence = useRef(0);
  const listSequence = useRef(0);
  const jobsRef = useRef<ExportJob[]>([]);

  const replaceJobs = useCallback((next: ExportJob[]) => {
    const sorted = [...next].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    jobsRef.current = sorted;
    setJobs(sorted);
  }, []);

  const refreshJobs = useCallback(async () => {
    const sequence = ++listSequence.current;
    let response;
    try { response = await window.electronAPI.exports.list(); }
    catch (cause) { if (sequence === listSequence.current) setError(cause instanceof Error ? cause.message : 'Could not load export history.'); return; }
    if (sequence !== listSequence.current || !response.ok) {
      if (!response.ok && sequence === listSequence.current) setError(response.error ?? 'Could not load export history.');
      return;
    }
    const merged = response.jobs.map((fresh) => {
      const existing = jobsRef.current.find((job) => job.jobId === fresh.jobId);
      return existing && (existing.sequence > fresh.sequence || (existing.sequence === fresh.sequence && existing.updatedAt > fresh.updatedAt)) ? existing : fresh;
    });
    replaceJobs(merged);
  }, [replaceJobs]);

  useEffect(() => {
    void refreshJobs();
    const cleanup = window.electronAPI.exports.onProgress((job) => {
      const existing = jobsRef.current.find((item) => item.jobId === job.jobId);
      // Older progress events can arrive after a reconnect. Never move a job backwards.
      if (existing && (job.sequence < existing.sequence || (job.sequence === existing.sequence && job.updatedAt < existing.updatedAt))) return;
      const next = existing
        ? jobsRef.current.map((item) => item.jobId === job.jobId ? job : item)
        : [...jobsRef.current, job];
      replaceJobs(next);
    });
    return cleanup;
  }, [refreshJobs, replaceJobs]);

  async function inspect() {
    const value = normalizeRepository(repository);
    if (!value || !value.includes('/') || value.split('/').length !== 2) {
      setError('Enter a GitHub repository URL or owner/repo.');
      return;
    }
    const sequence = ++inspectSequence.current;
    setInspecting(true);
    setCandidate(null);
    setError('');
    setInspectMessage('Checking the latest Windows x64 release…');
    let response;
    try { response = await window.electronAPI.exports.inspect({ repository: value }); }
    catch (cause) { if (sequence === inspectSequence.current) { setInspecting(false); setInspectMessage(''); setError(cause instanceof Error ? cause.message : 'Could not inspect this release.'); } return; }
    if (sequence !== inspectSequence.current) return;
    setInspecting(false);
    setInspectMessage('');
    if (!response.ok || !response.candidate) {
      setError(response.error ?? 'No supported Windows x64 release was found.');
      return;
    }
    setRepository(value);
    setCandidate(response.candidate);
  }

  async function startDownload() {
    if (!candidate || starting) return;
    setStarting(true);
    setError('');
    let response;
    try { response = await window.electronAPI.exports.start({ candidateId: candidate.candidateId }); }
    catch (cause) { setStarting(false); setError(cause instanceof Error ? cause.message : 'Could not start the download.'); return; }
    setStarting(false);
    if (!response.ok || !response.job) {
      setError(response.error ?? 'Could not start the download.');
      return;
    }
    replaceJobs([response.job, ...jobsRef.current.filter((job) => job.jobId !== response.job!.jobId)]);
  }

  async function cancel(job: ExportJob) {
    if (!isActiveJob(job)) return;
    const response = await window.electronAPI.exports.cancel({ jobId: job.jobId });
    if (!response.ok) setError(response.error ?? 'Could not cancel this download.');
    else if (response.job) replaceJobs(jobsRef.current.map((item) => item.jobId === job.jobId ? response.job! : item));
  }

  async function save(job: ExportJob) {
    const response = await window.electronAPI.exports.save({ jobId: job.jobId });
    if (!response.ok && !response.canceled) setError(response.error ?? 'Could not save the executable.');
  }

  return (
    <div style={styles.root}>
      <div style={styles.content}>
        {onBack && <button type="button" style={styles.backBtn} onClick={onBack}>← Back</button>}
        <div style={styles.eyebrow}>WINDOWS EXPORT</div>
        <h1 style={styles.title}>Get a Windows executable</h1>
        <p style={styles.subtitle}>Download a published upstream Windows x64 command-line executable for a GitHub project.</p>

        <div style={styles.infoBox}>
          <span style={styles.infoIcon}>▣</span>
          <div><strong>What you get</strong><div style={styles.muted}>The project’s own published release asset, downloaded directly from GitHub. Release downloads do not build source code or run the file.</div></div>
        </div>

        <section style={styles.card} aria-labelledby="inspect-heading">
          <div style={styles.cardHeading}>
            <span style={styles.step}>1</span>
            <div><h2 id="inspect-heading" style={styles.heading}>Choose a GitHub project</h2><div style={styles.muted}>Paste a URL or enter owner/repository.</div></div>
          </div>
          <form style={styles.form} onSubmit={(event) => { event.preventDefault(); void inspect(); }}>
            <input aria-label="GitHub repository" value={repository} onChange={(event) => { inspectSequence.current += 1; setRepository(event.target.value); setError(''); setCandidate(null); setInspecting(false); setInspectMessage(''); }} placeholder="https://github.com/yt-dlp/yt-dlp" style={styles.input} autoComplete="off" />
            <button type="submit" style={styles.primaryBtn} disabled={inspecting}>{inspecting ? 'Inspecting…' : 'Inspect release'}</button>
          </form>
          <div style={styles.suggestionRow} aria-label="Example repositories">
            <span style={styles.muted}>Try an example:</span>
            {suggestions.map((item) => <button key={item.value} type="button" style={styles.linkBtn} onClick={() => { inspectSequence.current += 1; setRepository(item.value); setError(''); setCandidate(null); setInspecting(false); setInspectMessage(''); }}>{item.label}</button>)}
          </div>
          {inspectMessage && <div style={styles.status}>{inspectMessage}</div>}
          {error && <div role="alert" style={styles.error}>{error}</div>}
        </section>

        {candidate && (
          <section style={styles.card} aria-labelledby="release-heading">
            <div style={styles.cardHeading}><span style={styles.step}>2</span><div><h2 id="release-heading" style={styles.heading}>Review the release</h2><div style={styles.muted}>Confirm the exact asset before downloading.</div></div></div>
            <div style={styles.releaseTitle}><strong>{candidate.repository}</strong><span style={styles.tag}>{candidate.releaseTag}</span></div>
            <dl style={styles.details}>
              <div><dt>Asset</dt><dd>{candidate.assetName}</dd></div>
              <div><dt>Size</dt><dd>{formatBytes(candidate.size)}</dd></div>
              <div><dt>Target</dt><dd>Windows x64 · {candidate.format.toUpperCase()}</dd></div>
              <div><dt>License</dt><dd><a href={candidate.licenseUrl} target="_blank" rel="noreferrer" style={styles.link}>{candidate.license}</a></dd></div>
              <div><dt>Digest</dt><dd style={styles.digest}>{candidate.upstreamDigest ?? 'Not published by upstream'}</dd></div>
            </dl>
            <button type="button" style={styles.primaryBtnWide} onClick={() => void startDownload()} disabled={starting}>{starting ? 'Starting download…' : 'Download Windows executable'}</button>
          </section>
        )}

        <section style={styles.history} aria-labelledby="history-heading">
          <div style={styles.historyHeader}><div><h2 id="history-heading" style={styles.heading}>Your exports</h2><div style={styles.muted}>Downloads reconnect automatically if you leave this screen.</div></div><button type="button" style={styles.refreshBtn} onClick={() => void refreshJobs()}>Refresh</button></div>
          {jobs.length === 0 ? <div style={styles.empty}>No exports yet.</div> : <div style={styles.jobs}>{jobs.map((job) => {
            const progress = job.candidate.size > 0 ? Math.min(100, Math.round((job.bytesDownloaded / job.candidate.size) * 100)) : 0;
            return <article key={job.jobId} style={styles.jobCard}>
              <div style={styles.jobTop}><div><strong>{job.candidate.repository}</strong><div style={styles.jobAsset}>{job.candidate.assetName}</div></div><span style={{ ...styles.state, color: job.state === 'complete' ? 'var(--green)' : job.state === 'failed' ? 'var(--red)' : 'var(--text-muted)' }}>{job.state}</span></div>
              {isActiveJob(job) && <><progress value={progress} max="100" style={styles.progress} /><div style={styles.progressMeta}>{job.message || `${progress}% downloaded`}{job.candidate.size > 0 && ` · ${formatBytes(job.bytesDownloaded)} / ${formatBytes(job.candidate.size)}`}<button type="button" style={styles.cancelBtn} onClick={() => void cancel(job)} disabled={job.state === 'canceling'}>{job.state === 'canceling' ? 'Canceling…' : 'Cancel'}</button></div></>}
              {!isActiveJob(job) && <div style={styles.progressMeta}>{job.message || (job.updatedAt ? formatDate(job.updatedAt) : '')}{job.error && <span style={styles.errorInline}> · {job.error}</span>}{job.verification === 'untested-on-windows' && <span> · File checks passed · not tested on Windows</span>}{job.state === 'complete' && <button type="button" style={styles.saveBtn} onClick={() => void save(job)}>Save {job.candidate.format === 'zip' ? 'ZIP' : 'executable'}</button>}</div>}
            </article>;
          })}</div>}
        </section>

        <SourceBuildPanel />
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { flex: 1, display: 'flex', justifyContent: 'center', padding: '36px 28px 60px' },
  content: { width: '100%', maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 16 },
  backBtn: { alignSelf: 'flex-start', background: 'transparent', border: 0, color: 'var(--text-muted)', cursor: 'pointer', font: 'inherit', padding: 0 },
  eyebrow: { fontSize: 10, fontWeight: 800, letterSpacing: '0.14em', color: 'var(--accent)' },
  title: { margin: 0, fontSize: 28, letterSpacing: '-0.03em', color: 'var(--text)' },
  subtitle: { margin: '-8px 0 4px', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.5 },
  infoBox: { display: 'flex', gap: 12, padding: '14px 16px', border: '1px solid rgba(var(--accent-rgb),0.25)', background: 'rgba(var(--accent-rgb),0.06)', borderRadius: 10, color: 'var(--text)', fontSize: 13, lineHeight: 1.5 },
  infoIcon: { color: 'var(--accent)', fontSize: 20 },
  card: { display: 'flex', flexDirection: 'column', gap: 14, padding: 20, border: '1px solid var(--border)', background: 'var(--surface)', borderRadius: 14 },
  cardHeading: { display: 'flex', gap: 12, alignItems: 'center' },
  step: { width: 26, height: 26, borderRadius: '50%', background: 'var(--surface-2)', color: 'var(--accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 12, flexShrink: 0 },
  heading: { margin: 0, color: 'var(--text)', fontSize: 15 },
  muted: { color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 },
  form: { display: 'flex', gap: 8 },
  input: { flex: 1, minWidth: 0, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)', padding: '11px 12px', fontSize: 13, outline: 'none' },
  primaryBtn: { background: 'var(--accent)', color: 'var(--bg)', border: 0, borderRadius: 8, padding: '0 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' },
  primaryBtnWide: { background: 'var(--accent)', color: 'var(--bg)', border: 0, borderRadius: 8, padding: '12px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' },
  suggestionRow: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' as const },
  linkBtn: { background: 'transparent', border: 0, color: 'var(--accent)', cursor: 'pointer', font: 'inherit', fontSize: 12, textDecoration: 'underline', padding: 0 },
  link: { color: 'var(--accent)' },
  status: { color: 'var(--text-muted)', fontSize: 12 },
  error: { color: 'var(--red)', fontSize: 12, lineHeight: 1.4 },
  releaseTitle: { display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text)', fontSize: 14 },
  tag: { color: 'var(--accent)', background: 'rgba(var(--accent-rgb),0.1)', borderRadius: 5, padding: '3px 7px', fontSize: 11, fontFamily: 'var(--font-mono)' },
  details: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px 20px', margin: 0 },
  digest: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, fontFamily: 'var(--font-mono)', fontSize: 10 },
  history: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 },
  historyHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  refreshBtn: { background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-muted)', borderRadius: 7, padding: '6px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11 },
  empty: { border: '1px dashed var(--border)', borderRadius: 10, padding: 18, color: 'var(--text-muted)', textAlign: 'center' as const, fontSize: 12 },
  jobs: { display: 'flex', flexDirection: 'column', gap: 8 },
  jobCard: { padding: '13px 14px', border: '1px solid var(--border)', background: 'var(--surface)', borderRadius: 10 },
  jobTop: { display: 'flex', justifyContent: 'space-between', gap: 10, color: 'var(--text)', fontSize: 13 },
  jobAsset: { color: 'var(--text-muted)', fontSize: 11, marginTop: 3 },
  state: { textTransform: 'capitalize' as const, fontSize: 11, fontWeight: 700 },
  progress: { display: 'block', width: '100%', height: 7, margin: '12px 0 6px', accentColor: 'var(--accent)' },
  progressMeta: { color: 'var(--text-muted)', fontSize: 11, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' as const },
  cancelBtn: { marginLeft: 'auto', background: 'transparent', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-muted)', cursor: 'pointer', padding: '4px 8px', fontFamily: 'inherit', fontSize: 11 },
  saveBtn: { marginLeft: 'auto', background: 'var(--accent)', border: 0, borderRadius: 6, color: 'var(--bg)', cursor: 'pointer', padding: '5px 10px', fontFamily: 'inherit', fontSize: 11, fontWeight: 700 },
  errorInline: { color: 'var(--red)' },
};
