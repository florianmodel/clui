import { useEffect, useRef, useState } from 'react';
import type { TranscriptExportFormat, TranscriptionProvider, VoiceTranscriptionJob } from '@gui-bridge/shared';

const MEDIA_FILTERS = [{ name: 'Audio and video', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'mp4', 'mov', 'mkv', 'webm'] }];

export function TranscriptionScreen() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [serviceError, setServiceError] = useState('');
  const [filePath, setFilePath] = useState('');
  const [provider, setProvider] = useState<TranscriptionProvider>('fast');
  const [language, setLanguage] = useState('');
  const [diarize, setDiarize] = useState(false);
  const [hotwords, setHotwords] = useState('');
  const [job, setJob] = useState<VoiceTranscriptionJob | null>(null);
  const [error, setError] = useState('');
  const pollRef = useRef<number | null>(null);

  async function checkHealth() {
    const result = await window.electronAPI.voice.checkHealth();
    setAvailable(result.ok);
    setServiceError(result.error ?? '');
  }

  useEffect(() => { void checkHealth(); }, []);
  useEffect(() => () => { if (pollRef.current !== null) window.clearTimeout(pollRef.current); }, []);

  async function pickFile() {
    const result = await window.electronAPI.files.pick({ title: 'Choose a recording', filters: MEDIA_FILTERS });
    if (!result.canceled && result.filePaths[0]) setFilePath(result.filePaths[0]);
  }

  async function refreshJob(jobId: string) {
    const result = await window.electronAPI.voice.getTranscription({ jobId });
    if (!result.ok || !result.job) { setError(result.error ?? 'Could not read transcription status.'); return; }
    setJob(result.job);
    if (result.job.status === 'queued' || result.job.status === 'processing') {
      pollRef.current = window.setTimeout(() => void refreshJob(jobId), 1000);
    }
  }

  async function start() {
    if (!filePath) return;
    setError('');
    setJob(null);
    const result = await window.electronAPI.voice.transcribe({
      filePath,
      provider,
      language: language.trim() || undefined,
      diarize,
      hotwords: hotwords.split(',').map((word) => word.trim()).filter(Boolean),
    });
    if (!result.ok || !result.jobId) { setError(result.error ?? 'Could not start transcription.'); return; }
    setJob({ jobId: result.jobId, status: 'queued', progress: 0 });
    void refreshJob(result.jobId);
  }

  async function cancel() {
    if (!job) return;
    if (pollRef.current !== null) window.clearTimeout(pollRef.current);
    await window.electronAPI.voice.cancelTranscription({ jobId: job.jobId });
    setJob({ ...job, status: 'cancelled' });
  }

  async function exportResult(format: TranscriptExportFormat) {
    if (!job) return;
    const result = await window.electronAPI.voice.exportTranscription({ job, format });
    if (!result.ok) setError(result.error ?? 'Could not export transcript.');
  }

  const running = job?.status === 'queued' || job?.status === 'processing';
  const progress = Math.max(0, Math.min(100, job?.progress ?? 0));

  return (
    <div style={styles.page}>
      <div style={styles.content}>
        <div style={styles.eyebrow}>LOCAL VOICE</div>
        <h1 style={styles.title}>Transcribe a recording</h1>
        <p style={styles.subtitle}>Audio stays on this Mac. CLUI sends it only to the voice service on 127.0.0.1.</p>

        <div style={{ ...styles.status, borderColor: available ? '#34d39955' : '#f59e0b55' }}>
          <span>{available === null ? 'Checking service…' : available ? '● Voice service connected' : '○ Voice service unavailable'}</span>
          {available === false && <button type="button" style={styles.linkButton} onClick={() => void checkHealth()}>Retry</button>}
        </div>
        {serviceError && available === false && <p style={styles.hint}>{serviceError} Start the local service on port 8456, then retry.</p>}

        <section style={styles.card}>
          <label style={styles.label}>Recording</label>
          <button type="button" style={styles.fileButton} onClick={() => void pickFile()}>{filePath ? filePath.split('/').pop() : 'Choose audio or video…'}</button>
          {filePath && <div style={styles.path}>{filePath}</div>}

          <div style={styles.grid}>
            <label style={styles.field}>Provider<select style={styles.input} value={provider} onChange={(e) => setProvider(e.target.value as TranscriptionProvider)}><option value="fast">Fast local model</option><option value="vibevoice-asr">VibeVoice-ASR (advanced, ~17 GB)</option></select></label>
            <label style={styles.field}>Language (optional)<input style={styles.input} value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="auto, en, de…" /></label>
          </div>
          <label style={styles.field}>Hotwords (comma-separated)<input style={styles.input} value={hotwords} onChange={(e) => setHotwords(e.target.value)} placeholder="Names, product terms…" /></label>
          <label style={styles.check}><input type="checkbox" checked={diarize} onChange={(e) => setDiarize(e.target.checked)} /> Identify speakers</label>
          <p style={styles.consent}>Only record or transcribe meetings with participant consent and in accordance with applicable law and company policy.</p>
          <button type="button" style={styles.primary} disabled={!available || !filePath || running} onClick={() => void start()}>{running ? 'Transcribing…' : 'Start transcription'}</button>
        </section>

        {job && <section style={styles.card}>
          <div style={styles.jobHeader}><strong>{job.status === 'completed' ? 'Transcript ready' : `Status: ${job.status}`}</strong>{running && <button type="button" style={styles.linkButton} onClick={() => void cancel()}>Cancel</button>}</div>
          {running && <><div style={styles.progress}><div style={{ ...styles.progressFill, width: `${progress}%` }} /></div><div style={styles.hint}>{Math.round(progress)}%</div></>}
          {job.error && <p style={styles.error}>{job.error}</p>}
          {job.status === 'completed' && <>
            <div style={styles.transcript}>{(job.segments?.length ? job.segments.map((s, i) => <p key={`${s.start}-${i}`}><b>{s.speaker ? `${s.speaker}: ` : ''}</b>{s.text}</p>) : job.text) || 'No speech was detected.'}</div>
            <div style={styles.exports}>{(['txt', 'srt', 'vtt', 'json'] as const).map((format) => <button type="button" key={format} style={styles.secondary} onClick={() => void exportResult(format)}>Export {format.toUpperCase()}</button>)}</div>
          </>}
        </section>}
        {error && <p style={styles.error}>{error}</p>}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { flex: 1, overflowY: 'auto', padding: '54px 32px' }, content: { maxWidth: 720, margin: '0 auto' },
  eyebrow: { color: 'var(--accent)', fontWeight: 800, fontSize: 10, letterSpacing: '0.12em' }, title: { margin: '8px 0', fontSize: 30, color: 'var(--text)' }, subtitle: { color: 'var(--text-muted)', margin: '0 0 24px' },
  status: { display: 'flex', justifyContent: 'space-between', padding: '10px 14px', border: '1px solid', borderRadius: 9, color: 'var(--text)', fontSize: 12, marginBottom: 8 },
  card: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 20, marginTop: 18 }, label: { display: 'block', color: 'var(--text)', fontWeight: 700, fontSize: 12, marginBottom: 8 },
  fileButton: { width: '100%', padding: 14, borderRadius: 8, border: '1px dashed var(--border)', background: 'var(--surface-2)', color: 'var(--text)', cursor: 'pointer', textAlign: 'left' }, path: { color: 'var(--text-muted)', fontSize: 10, marginTop: 6, wordBreak: 'break-all' },
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 18 }, field: { display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--text-muted)', fontSize: 11, marginTop: 12 }, input: { background: 'var(--surface-2)', border: '1px solid var(--border)', color: 'var(--text)', padding: '9px 10px', borderRadius: 7 }, check: { display: 'flex', gap: 8, alignItems: 'center', color: 'var(--text)', fontSize: 12, marginTop: 16 }, consent: { color: 'var(--text-muted)', fontSize: 10, lineHeight: 1.5 },
  primary: { padding: '10px 16px', border: 0, borderRadius: 8, background: 'var(--accent)', color: 'white', fontWeight: 700, cursor: 'pointer' }, secondary: { padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text)', cursor: 'pointer' }, linkButton: { border: 0, background: 'transparent', color: 'var(--accent)', cursor: 'pointer' },
  jobHeader: { display: 'flex', justifyContent: 'space-between', color: 'var(--text)', marginBottom: 12 }, progress: { height: 6, background: 'var(--surface-2)', borderRadius: 10, overflow: 'hidden' }, progressFill: { height: '100%', background: 'var(--accent)', transition: 'width .2s' }, transcript: { maxHeight: 360, overflowY: 'auto', whiteSpace: 'pre-wrap', color: 'var(--text)', lineHeight: 1.6, fontSize: 13 }, exports: { display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }, hint: { color: 'var(--text-muted)', fontSize: 10 }, error: { color: '#f87171', fontSize: 12 },
};
