import { useEffect, useRef, useState } from 'react';
import type { CreationViewBounds } from '@gui-bridge/shared';
import { BackButton, Button, Field, Notice, Progress } from '../../ui/index.js';
import { relativeDate } from '../things.js';
import { t as translateNow, useT } from '../../../i18n/index.js';
import './ProjectFlow.css';
import './PageScreen.css';

interface Props {
  creationId: string;
  title: string;
  createdAt?: string;
  /** A dialog covers the window: the page view (drawn above everything) must step aside. */
  obscured?: boolean;
  onBack: () => void;
  onRename: (title: string) => Promise<{ ok: boolean; error?: string }>;
  onRemove: () => void;
}

const HIDDEN: CreationViewBounds = { x: 0, y: 0, width: 1, height: 1 };

function boundsFor(element: HTMLElement): CreationViewBounds {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/**
 * A page CLUI made, shown right here. It runs in a sealed view owned by the
 * main process (no internet, no access to CLUI or other files beyond what the
 * person picks in a system dialog).
 */
export function PageScreen({ creationId, title, createdAt, obscured = false, onBack, onRename, onRemove }: Props) {
  const t = useT();
  const hostRef = useRef<HTMLDivElement>(null);
  const attachedRef = useRef(false);
  const obscuredRef = useRef(obscured);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  // Renaming opens a form above the page: the view steps aside meanwhile.
  obscuredRef.current = obscured || editing;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    setError(null);
    setLoaded(false);

    const place = () => (obscuredRef.current || !hostRef.current ? HIDDEN : boundsFor(hostRef.current));
    const attach = async () => {
      const result = await window.electronAPI.creations.attach({ id: creationId, bounds: place() });
      if (disposed) {
        if (result.ok) void window.electronAPI.creations.detach({ id: creationId });
        return;
      }
      if (result.ok) { attachedRef.current = true; setLoaded(true); }
      else setError(result.error ?? translateNow('assistant.page.couldNotShow'));
    };
    const updateBounds = () => {
      if (attachedRef.current) void window.electronAPI.creations.updateBounds({ id: creationId, bounds: place() });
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
      void window.electronAPI.creations.detach({ id: creationId });
    };
  }, [creationId, retry]);

  useEffect(() => {
    if (!attachedRef.current || !hostRef.current) return;
    void window.electronAPI.creations.updateBounds({ id: creationId, bounds: obscuredRef.current ? HIDDEN : boundsFor(hostRef.current) });
  }, [obscured, editing, creationId]);

  async function save() {
    setSaving(true);
    setError(null);
    const res = await onRename(draft);
    setSaving(false);
    if (res.ok) setEditing(false);
    else setError(res.error ?? t('assistant.page.couldNotRename'));
  }

  async function openInBrowser() {
    const res = await window.electronAPI.creations.open({ id: creationId });
    if (!res.ok) setError(res.error ?? t('assistant.page.couldNotOpen'));
  }

  async function show() {
    const res = await window.electronAPI.creations.showInFolder({ id: creationId });
    if (!res.ok) setError(res.error ?? t('assistant.page.couldNotShowInFinder'));
  }

  const made = relativeDate(createdAt);

  return (
    <div className="pf-web">
      <div className="pf-web__bar">
        <BackButton onClick={onBack} />
        <h1 className="pf-web__name ps__title" title={made ? t('assistant.page.made', { when: made }) : undefined}>{title}</h1>
        <Button variant="ghost" size="sm" onClick={() => { setDraft(title); setError(null); setEditing(true); }}>{t('assistant.page.rename')}</Button>
        <Button variant="ghost" size="sm" icon="folder" onClick={() => void show()}>{t('assistant.page.showInFinder')}</Button>
        <Button variant="ghost" size="sm" iconAfter="external" onClick={() => void openInBrowser()}>{t('assistant.page.openInBrowser')}</Button>
        <Button variant="ghost" size="sm" icon="trash" className="ps__trash" onClick={onRemove}>{t('assistant.page.moveToTrash')}</Button>
      </div>

      {editing && (
        <form className="ps__rename" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label={t('assistant.page.name')} error={error}>
            {({ inputId, describedBy }) => (
              <input
                id={inputId}
                className="ui-input"
                value={draft}
                maxLength={80}
                autoFocus
                aria-describedby={describedBy}
                aria-invalid={error ? true : undefined}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { setEditing(false); setError(null); } }}
              />
            )}
          </Field>
          <div className="ui-row">
            <Button type="submit" variant="primary" loading={saving} disabled={!draft.trim()}>{t('assistant.page.saveName')}</Button>
            <Button variant="ghost" onClick={() => { setEditing(false); setError(null); }}>{t('common.cancel')}</Button>
          </div>
        </form>
      )}

      <div ref={hostRef} className="pf-web__host">
        {error && !editing ? (
          <div className="pf-web__msg">
            <Notice tone="danger">{error}</Notice>
            <div className="ui-row">
              <Button variant="primary" onClick={() => setRetry((v) => v + 1)}>{t('common.tryAgain')}</Button>
              <Button variant="secondary" onClick={() => void openInBrowser()}>{t('assistant.page.openInBrowser')}</Button>
            </div>
          </div>
        ) : !loaded ? (
          <div className="pf-web__msg" role="status">
            <div style={{ width: 200 }}><Progress label={t('assistant.page.opening')} /></div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
