import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton } from '../../ui/index.js';
import type { Thing } from '../things.js';
import './HomeScreen.css';

interface Props {
  things: Thing[];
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
export function HomeScreen({ onAsk, onVoice, onOpenFile, onOpenFolder, onOpenRecent, initialQuery }: Props) {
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
      title: kind === 'file' ? 'Choose a file' : 'Choose a folder',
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
        <h1 className="home__title">What do you want to do?</h1>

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
            placeholder="Turn an iPhone photo into a JPG…"
            aria-label="What do you want to do?"
          />
          <div className="home__actions">
            {text.trim()
              ? <IconButton icon="send" label="Go" type="submit" />
              : <IconButton icon="mic" label="Talk instead" onClick={onVoice} />}
          </div>
        </form>

        <p className="home__drop" aria-live="polite">{dragging ? 'Drop to see what CLUI can do with it' : ''}</p>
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
        aria-label="Start from a file or folder"
        title="Start from a file or folder"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
      >
        <Icon name="attach" size={18} />
      </button>
      {open && (
        <div className="home__menu" role="menu" aria-label="Start from">
          <button type="button" role="menuitem" tabIndex={-1} className="home__menuitem" onClick={onFile}>
            <Icon name="file" size={16} /> A file…
          </button>
          <button type="button" role="menuitem" tabIndex={-1} className="home__menuitem" onClick={onFolder}>
            <Icon name="folder" size={16} /> A folder…
          </button>
          <button type="button" role="menuitem" tabIndex={-1} className="home__menuitem" onClick={onRecent}>
            <Icon name="refresh" size={16} /> Recent files and folders
          </button>
        </div>
      )}
    </div>
  );
}
