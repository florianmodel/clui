import { useEffect, useRef, useState } from 'react';
import type { ProjectMeta, WebViewBounds } from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button, Notice, Progress } from '../../ui/index.js';
import { useT } from '../../../i18n/index.js';
import './WebAppScreen.css';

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
  const t = useT();
  const hostRef = useRef<HTMLDivElement>(null);
  const attachedRef = useRef(false);
  const obscuredRef = useRef(obscured);
  obscuredRef.current = obscured;
  const [error, setError] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [retry, setRetry] = useState(0);
  const [browserUrl, setBrowserUrl] = useState(url);
  const [loaded, setLoaded] = useState(false);
  const name = friendlyProjectName(project.repo);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    setError(false);
    setLoaded(false);
    setBrowserUrl(url);
    setTimedOut(false);
    const timeout = setTimeout(() => {
      if (!attachedRef.current) setTimedOut(true);
    }, 20_000);

    const attach = async () => {
      try {
        let targetUrl = url;
        if (retry > 0) {
          const launch = await window.electronAPI.projects.launch({ projectId: project.projectId });
          if (!launch.ok || !launch.url) throw new Error(launch.error);
          if (disposed) {
            void window.electronAPI.projects.detachWebView({ projectId: project.projectId });
            return;
          }
          targetUrl = launch.url;
          setBrowserUrl(targetUrl);
        }
        const result = await window.electronAPI.projects.attachWebView({
          projectId: project.projectId,
          url: targetUrl,
          bounds: obscuredRef.current ? { x: 0, y: 0, width: 1, height: 1 } : boundsFor(host),
        });
        if (disposed) {
          if (result.ok) void window.electronAPI.projects.detachWebView({ projectId: project.projectId });
          return;
        }
        if (!result.ok) throw new Error(result.error);
        attachedRef.current = true;
        setLoaded(true);
        setTimedOut(false);
        updateBounds();
      } catch {
        if (!disposed) setError(true);
      }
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

  const openInBrowser = () => void window.electronAPI.app.openExternal(browserUrl);

  return (
    <div className="web-app">
      <div className="web-app__bar">
        <BackButton onClick={onBack} />
        <h1 className="web-app__name">{name}</h1>
        <Button variant="ghost" size="sm" iconAfter="external" onClick={openInBrowser}>{t('setup.web.openInBrowser')}</Button>
      </div>
      <div ref={hostRef} className="web-app__host">
        {loaded ? null : error || timedOut ? (
          <div className="web-app__msg">
            <Notice tone="danger">
              {error
                ? t('setup.web.cantShow', { name })
                : t('setup.web.slow', { name })}
            </Notice>
            <div className="ui-row">
              <Button variant="primary" onClick={openInBrowser}>{t('setup.web.openInBrowser')}</Button>
              {error && <Button variant="secondary" onClick={() => setRetry((v) => v + 1)}>{t('common.tryAgain')}</Button>}
            </div>
          </div>
        ) : (
          <div className="web-app__msg" role="status">
            <div className="web-app__progress"><Progress label={t('setup.web.startingLabel', { name })} /></div>
            <span>{t('setup.web.startingText', { name })}</span>
          </div>
        )}
      </div>
    </div>
  );
}
