import { useEffect, useRef, useState } from 'react';
import { BackButton, Button, Field, Icon, Notice } from '../../ui/index.js';
import { relativeDate } from '../things.js';
import './PageScreen.css';

interface Props {
  creationId: string;
  title: string;
  createdAt?: string;
  onBack: () => void;
  onRename: (title: string) => Promise<{ ok: boolean; error?: string }>;
  onRemove: () => void;
}

/** A page CLUI made. It opens in the person's browser, never inside this window. */
export function PageScreen({ creationId, title, createdAt, onBack, onRename, onRemove }: Props) {
  const [status, setStatus] = useState<'idle' | 'opening' | 'opened'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const renameRef = useRef<HTMLDivElement>(null);

  // A different page was chosen from the sidebar: start fresh.
  useEffect(() => {
    setStatus('idle');
    setError(null);
    setEditing(false);
  }, [creationId]);

  async function open() {
    setStatus('opening');
    setError(null);
    const res = await window.electronAPI.creations.open({ id: creationId });
    if (res.ok) setStatus('opened');
    else { setStatus('idle'); setError(res.error ?? 'The page could not be opened.'); }
  }

  async function show() {
    setError(null);
    const res = await window.electronAPI.creations.showInFolder({ id: creationId });
    if (!res.ok) setError(res.error ?? 'It could not be shown in Finder.');
  }

  async function save() {
    setSaving(true);
    setError(null);
    const res = await onRename(draft);
    setSaving(false);
    if (res.ok) {
      setEditing(false);
      requestAnimationFrame(() => renameRef.current?.querySelector('button')?.focus());
    } else {
      setError(res.error ?? 'It could not be renamed.');
    }
  }

  const made = relativeDate(createdAt);

  return (
    <div className="ui-page ui-page--narrow ps">
      <BackButton onClick={onBack} />

      <div className="ui-stack">
        <div>
          <h1 className="ui-h1 ps__title">{title}</h1>
          {made && <p className="ui-muted">Made {made}</p>}
        </div>

        {editing ? (
          <form
            className="ps__rename"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
          >
            <Field label="Name" error={error}>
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
              <Button type="submit" variant="primary" loading={saving} disabled={!draft.trim()}>Save name</Button>
              <Button variant="ghost" onClick={() => { setEditing(false); setError(null); }}>Cancel</Button>
            </div>
          </form>
        ) : (
          <>
            <div className="ui-row ps__actions">
              <Button variant="primary" size="lg" icon="external" loading={status === 'opening'} onClick={() => void open()}>
                Open page
              </Button>
              <Button variant="secondary" size="lg" icon="folder" onClick={() => void show()}>Show in Finder</Button>
            </div>
            <div role="status" className="ui-small ui-muted ps__status">
              {status === 'opened' && <><Icon name="check" size={14} /> Opened in your browser</>}
            </div>
            {error && <Notice tone="danger">{error}</Notice>}
            <div className="ui-row ps__more" ref={renameRef}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => { setDraft(title); setError(null); setEditing(true); }}
              >
                Rename
              </Button>
              <Button variant="ghost" size="sm" icon="trash" className="ps__trash" onClick={onRemove}>Move to Trash</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
