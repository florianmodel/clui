import { useEffect, useRef, useState } from 'react';
import type { ProjectMeta, WebViewBounds } from '@gui-bridge/shared';

interface Props {
  project: ProjectMeta;
  url: string;
  obscured?: boolean;
  onBack: () => void;
}

function boundsFor(element: HTMLElement): WebViewBounds {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

export function WebAppScreen({ project, url, obscured = false, onBack }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const attachedRef = useRef(false);
  const obscuredRef = useRef(obscured);
  obscuredRef.current = obscured;
  const [error, setError] = useState('');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;

    const attach = async () => {
      const result = await window.electronAPI.projects.attachWebView({
        projectId: project.projectId,
        url,
        bounds: obscuredRef.current ? { x: 0, y: 0, width: 1, height: 1 } : boundsFor(host),
      });
      if (!disposed) {
        if (result.ok) attachedRef.current = true;
        else setError(result.error ?? 'Could not embed the web application.');
        return;
      }
      // Unmounted while the attach was in flight — detach immediately so the
      // view (and its app server) never outlives the screen.
      if (result.ok) void window.electronAPI.projects.detachWebView({ projectId: project.projectId });
    };
    const updateBounds = () => {
      if (!attachedRef.current || !hostRef.current) return;
      void window.electronAPI.projects.updateWebViewBounds({
        projectId: project.projectId,
        bounds: obscuredRef.current ? { x: 0, y: 0, width: 1, height: 1 } : boundsFor(hostRef.current),
      });
    };
    const observer = new ResizeObserver(updateBounds);
    observer.observe(host);
    window.addEventListener('resize', updateBounds);
    const frame = requestAnimationFrame(() => void attach());

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', updateBounds);
      attachedRef.current = false;
      void window.electronAPI.projects.detachWebView({ projectId: project.projectId });
    };
  }, [project.projectId, url]);

  useEffect(() => {
    if (!attachedRef.current || !hostRef.current) return;
    void window.electronAPI.projects.updateWebViewBounds({
      projectId: project.projectId,
      bounds: obscured ? { x: 0, y: 0, width: 1, height: 1 } : boundsFor(hostRef.current),
    });
  }, [obscured, project.projectId]);

  return (
    <div style={styles.root}>
      <div style={styles.toolbar}>
        <button type="button" style={styles.backButton} onClick={onBack}>← Back</button>
        <div style={styles.identity}>
          <span style={styles.name}>{project.repo}</span>
          <span style={styles.localBadge}>Running locally</span>
        </div>
        <button type="button" style={styles.browserButton} onClick={() => void window.electronAPI.app.openExternal(url)}>Open in browser ↗</button>
      </div>
      <div ref={hostRef} style={styles.host}>
        {error ? (
          <div style={styles.message}>
            <div style={styles.errorTitle}>Couldn’t embed this application</div>
            <div style={styles.errorText}>{error}</div>
            <button type="button" style={styles.browserFallback} onClick={() => void window.electronAPI.app.openExternal(url)}>Open in browser</button>
          </div>
        ) : (
          <div style={styles.message}>Starting {project.repo} inside CLUI…</div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg)' },
  toolbar: { height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 14, padding: '0 16px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' },
  backButton: { border: 'none', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 },
  identity: { flex: 1, display: 'flex', alignItems: 'center', gap: 8 },
  name: { color: 'var(--text)', fontSize: 13, fontWeight: 700 },
  localBadge: { padding: '2px 7px', borderRadius: 9, fontSize: 9, fontWeight: 700, color: 'var(--green)', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.2)' },
  browserButton: { border: '1px solid var(--border)', borderRadius: 7, background: 'transparent', color: 'var(--text)', padding: '6px 9px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11 },
  host: { flex: 1, minHeight: 1, position: 'relative', overflow: 'hidden', background: '#fff' },
  message: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, color: '#59636e', fontSize: 13 },
  errorTitle: { fontSize: 17, fontWeight: 700, color: '#20262d' },
  errorText: { maxWidth: 440, textAlign: 'center', lineHeight: 1.5 },
  browserFallback: { padding: '8px 12px', border: 'none', borderRadius: 7, background: '#20262d', color: '#fff', cursor: 'pointer' },
};
