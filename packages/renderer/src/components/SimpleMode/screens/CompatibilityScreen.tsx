import type { ProjectMeta } from '@gui-bridge/shared';

interface Props {
  project: ProjectMeta;
  onBack: () => void;
}

export function CompatibilityScreen({ project, onBack }: Props) {
  return (
    <div style={styles.root}>
      <div style={styles.card}>
        <div style={styles.icon}>⚠️</div>
        <div style={styles.title}>CLUI can’t run {project.repo} yet</div>
        <div style={styles.slug}>{project.fullName}</div>
        <div style={styles.reason}>
          {project.supportReason ?? project.error ?? 'No compatible command-line entrypoint or runnable web application was detected.'}
        </div>
        <div style={styles.note}>
          CLUI kept the repository result so it can explain the compatibility problem instead of suggesting unrelated projects.
        </div>
        <div style={styles.actions}>
          <button type="button" style={styles.primary} onClick={() => void window.electronAPI.app.openExternal(`https://github.com/${project.owner}/${project.repo}`)}>
            View on GitHub
          </button>
          <button type="button" style={styles.secondary} onClick={onBack}>Back</button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { flex: 1, display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 32 },
  card: { width: '100%', maxWidth: 520, padding: 28, borderRadius: 16, border: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, textAlign: 'center' },
  icon: { fontSize: 42 },
  title: { fontSize: 21, fontWeight: 800, color: 'var(--text)' },
  slug: { fontFamily: 'monospace', fontSize: 12, color: 'var(--text-muted)' },
  reason: { fontSize: 14, lineHeight: 1.6, color: 'var(--text)' },
  note: { fontSize: 12, lineHeight: 1.5, color: 'var(--text-muted)' },
  actions: { display: 'flex', gap: 8, justifyContent: 'center', marginTop: 8 },
  primary: { padding: '10px 16px', border: 'none', borderRadius: 9, background: 'var(--accent)', color: 'var(--bg)', fontWeight: 700, cursor: 'pointer' },
  secondary: { padding: '10px 16px', border: '1px solid var(--border)', borderRadius: 9, background: 'transparent', color: 'var(--text)', fontWeight: 600, cursor: 'pointer' },
};
