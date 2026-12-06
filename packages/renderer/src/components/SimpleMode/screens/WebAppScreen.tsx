import { useEffect, useRef, useState } from 'react';
import type { ProjectMeta, WebViewBounds } from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button, Notice, Progress } from '../../ui/index.js';
import './ProjectFlow.css';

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
  const [timedOut, setTimedOut] = useState(false);
  const [retry, setRetry] = useState(0);
  const name = friendlyProjectName(project.repo);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    setError('');
    setTimedOut(false);
    const timeout = setTimeout(() => {
      if (!attachedRef.current) setTimedOut(true);
    }, 20_000);

    const attach = async () => {
      const result = await window.electronAPI.projects.attachWebView({
        projectId: project.projectId,
        url,
        bounds: obscuredRef.current ? { x: 0, y: 0, width: 1, height: 1 } : boundsFor(host),
      });
      if (!disposed) {
        if (result.ok) { attachedRef.current = true; setTimedOut(false); }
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
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', updateBounds);
      attachedRef.current = false;
      void window.electronAPI.projects.detachWebView({ projectId: project.projectId });
    };
  }, [project.projectId, url, retry]);

  useEffect(() => {
    if (!attachedRef.current || !hostRef.current) return;
    void window.electronAPI.projects.updateWebViewBounds({
      projectId: project.projectId,
      bounds: obscured ? { x: 0, y: 0, width: 1, height: 1 } : boundsFor(hostRef.current),
    });
  }, [obscured, project.projectId]);

  const openInBrowser = () => void window.electronAPI.app.openExternal(url);

  return (
    <div className="pf-web">
      <div className="pf-web__bar">
        <BackButton onClick={onBack} />
        <h1 className="pf-web__name">{name}</h1>
        <Button variant="ghost" size="sm" iconAfter="external" onClick={openInBrowser}>Open in browser</Button>
      </div>
      <div ref={hostRef} className="pf-web__host">
        {error || timedOut ? (
          <div className="pf-web__msg">
            <Notice tone="danger">
              {error
                ? `CLUI couldn\u2019t show ${name} here.`
                : `${name} is taking longer than expected to start.`}
            </Notice>
            <div className="ui-row">
              <Button variant="primary" onClick={openInBrowser}>Open in browser</Button>
              <Button variant="secondary" onClick={() => setRetry((v) => v + 1)}>Try again</Button>
            </div>
          </div>
        ) : (
          <div className="pf-web__msg" role="status">
            <div style={{ width: 200 }}><Progress label={`Starting ${name}`} /></div>
            <span>Starting {name}…</span>
          </div>
        )}
      </div>
    </div>
  );
}
