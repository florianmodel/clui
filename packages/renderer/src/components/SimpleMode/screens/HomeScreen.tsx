import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton } from '../../ui/index.js';
import type { Thing } from '../things.js';
import { useT } from '../../../i18n/index.js';
import './HomeScreen.css';

interface Props {
  things: Thing[];
  offline?: boolean;
  onAsk: (intent: string) => void;
  onVoice: () => void;
  onOpenThing: (thing: Thing) => void;
  onOpenFile: (path: string) => void;
  onOpenFolder: (path: string) => void;
  /** Opens the list of files and folders used before. */
  onOpenRecent: () => void;
  /** Text to restore when coming back from a search. */
  initialQuery?: string;
}

/**
 * One job: say what you want. Everything else (starting from a file, a
 * folder or a recent one) sits behind the attach button, and a file can be
 * dropped anywhere on the page. Your things live in the sidebar.
 */
export function HomeScreen({ offline, onAsk, onVoice, onOpenFile, onOpenFolder, onOpenRecent, initialQuery }: Props) {
  const t = useT();
  const [text, setText] = useState(initialQuery ?? '');
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);

  function submit(value: string) {
    const intent = value.trim();
    if (intent) onAsk(intent);
  }

  async function pick(kind: 'file' | 'folder') {
    setMenuOpen(false);
    const result = await window.electronAPI.files.pick({
      title: kind === 'file' ? t('assistant.home.chooseFile') : t('assistant.home.chooseFolder'),
      properties: [kind === 'file' ? 'openFile' : 'openDirectory'],
    });
    const chosen = !result.canceled ? result.filePaths[0] : undefined;
    if (!chosen) return;
    if (kind === 'file') onOpenFile(chosen);
    else onOpenFolder(chosen);
  }

  function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    setDragging(false);
    // Resolved by the preload's capture-phase drop listener.
    const [first] = window.electronAPI.files.getLastDroppedPaths();
    if (first) onOpenFile(first);
  }

  return (
    <div
      className={`home ${dragging ? 'is-dragging' : ''}`}
      onDragOver={(event) => { event.preventDefault(); if (!dragging) setDragging(true); }}
      onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={handleDrop}
    >
      <div className="home__center">
        <h1 className="home__title">{t('assistant.home.title')}</h1>

        <form className="home__box" onSubmit={(event) => { event.preventDefault(); submit(text); }}>
          <StartFromMenu
            open={menuOpen}
            onToggle={() => setMenuOpen((open) => !open)}
            onClose={() => setMenuOpen(false)}
            onFile={() => void pick('file')}
            onFolder={() => void pick('folder')}
            onRecent={() => { setMenuOpen(false); onOpenRecent(); }}
          />
          <input
            className="home__input"
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t('assistant.home.placeholder')}
            aria-label={t('assistant.home.title')}
          />
          <div className="home__actions">
            {text.trim()
              ? <IconButton icon="send" label={t('assistant.home.go')} type="submit" />
              : <IconButton disabled={offline} icon="mic" label={t('assistant.home.talkInstead')} onClick={onVoice} />}
          </div>
        </form>

        <p className="home__drop" aria-live="polite">{dragging ? t('assistant.home.drop') : ''}</p>
      </div>
    </div>
  );
}

interface MenuProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onFile: () => void;
  onFolder: () => void;
  onRecent: () => void;
}

function StartFromMenu({ open, onToggle, onClose, onFile, onFolder, onRecent }: MenuProps) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(wrapRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    items()[0]?.focus();
    function onKey(event: KeyboardEvent) {
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape') { event.stopPropagation(); onCloseRef.current(); buttonRef.current?.focus(); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); list[(at + 1) % list.length]?.focus(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }
      else if (event.key === 'Tab') onCloseRef.current();
    }
    function onDown(event: MouseEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) onCloseRef.current();
    }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  return (
    <div className="home__start" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className="ui-icon-btn"
        aria-label={t('assistant.home.startFromFileOrFolder')}
        title={t('assistant.home.startFromFileOrFolder')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
      >
        <Icon name="attach" size={18} />
      </button>
      {open && (
        <div className="home__menu" role="menu" aria-label={t('assistant.home.startFrom')}>
          <button type="button" role="menuitem" tabIndex={-1} className="home__menuitem" onClick={onFile}>
            <Icon name="file" size={16} /> {t('assistant.home.aFile')}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} className="home__menuitem" onClick={onFolder}>
            <Icon name="folder" size={16} /> {t('assistant.home.aFolder')}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} className="home__menuitem" onClick={onRecent}>
            <Icon name="refresh" size={16} /> {t('assistant.home.recent')}
          </button>
        </div>
      )}
    </div>
  );
}
