import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/index.js';
import type { Thing } from '../things.js';
import { useT } from '../../../i18n/index.js';
import './Sidebar.css';

interface Props {
  things: Thing[];
  activeKey?: string;
  isHomeActive: boolean;
  /** The job that is running right now, if any. */
  runningKey?: string;
  runningTitle?: string;
  onNew: () => void;
  onOpenThing: (thing: Thing) => void;
  onRemoveThing: (thing: Thing) => void;
  rollbackProjects: Set<string>;
  onRestoreThing: (thing: Thing) => void;
  onShowThingFile: (thing: Thing) => void;
  onOpenSettings: () => void;
}

/**
 * Two things only: start something new, or go back to something you have.
 * Labels are always visible; the bar collapses to icons on narrow windows.
 */
export function Sidebar({ things, activeKey, isHomeActive, runningKey, runningTitle, onNew, onOpenThing, onRemoveThing, rollbackProjects, onRestoreThing, onShowThingFile, onOpenSettings }: Props) {
  // Open row menu and where to place it. The menu is fixed-positioned so the
  // scrolling list can't clip it.
  const tr = useT();
  const [menu, setMenu] = useState<{ key: string; x: number; y: number; fromButton: boolean } | null>(null);
  const moreRefs = useRef(new Map<string, HTMLButtonElement>());

  function openMenu(key: string, x: number, y: number, fromButton: boolean) {
    const width = 196;
    const height = 132;
    setMenu({
      key,
      x: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
      y: y + height > window.innerHeight - 8 ? Math.max(8, y - height - 36) : y,
      fromButton,
    });
  }

  function closeMenu(returnFocus: boolean) {
    const key = menu?.key;
    setMenu(null);
    if (returnFocus && key) moreRefs.current.get(key)?.focus();
  }

  return (
    <nav className="sb" aria-label={tr('shell.sidebar.label')}>
      <div className="sb__brand" aria-hidden>CLUI</div>

      <button type="button" className={`sb__item sb__new ${isHomeActive ? 'is-active' : ''}`} onClick={onNew} aria-current={isHomeActive ? 'page' : undefined} title={tr('shell.sidebar.new')}>
        <Icon name="plus" size={18} />
        <span className="sb__label">{tr('shell.sidebar.new')}</span>
      </button>

      <div className="sb__section" id="sb-things">{tr('shell.sidebar.yourThings')}</div>
      <ul className="sb__list" aria-labelledby="sb-things">
        {things.length === 0 && <li className="sb__empty">{tr('shell.sidebar.empty')}</li>}
        {things.map((t) => {
          const isRunning = !!runningKey && t.key === runningKey;
          return (
          <li key={t.key} className="sb__row">
            <button
              type="button"
              className={`sb__item ${activeKey === t.key ? 'is-active' : ''} ${t.kind === 'attention' ? 'is-attention' : ''}`}
              onClick={() => onOpenThing(t)}
              onContextMenu={(e) => { e.preventDefault(); openMenu(t.key, e.clientX, e.clientY, false); }}
              aria-current={activeKey === t.key ? 'page' : undefined}
              title={isRunning ? `${t.title} — ${tr('shell.sidebar.running')}` : t.subtitle ? `${t.title} — ${t.subtitle}` : t.title}
            >
              {isRunning ? <span className="sb__running" aria-hidden /> : <Icon name={t.icon} size={18} />}
              <span className="sb__text">
                <span className="sb__label">{t.title}</span>
                {(isRunning || t.subtitle) && <span className="sb__sub">{isRunning ? tr('shell.sidebar.running') : t.subtitle}</span>}
              </span>
            </button>
            <button
              type="button"
              ref={(el) => { if (el) moreRefs.current.set(t.key, el); else moreRefs.current.delete(t.key); }}
              className="sb__more"
              aria-label={tr('shell.sidebar.more', { name: t.title })}
              aria-haspopup="menu"
              aria-expanded={menu?.key === t.key}
              onClick={(e) => {
                if (menu?.key === t.key) { closeMenu(false); return; }
                const r = e.currentTarget.getBoundingClientRect();
                openMenu(t.key, r.right - 196, r.bottom + 4, true);
              }}
            >
              <Icon name="more" size={16} />
            </button>
            {menu?.key === t.key && (
              <ThingMenu
                thing={t}
                x={menu.x}
                y={menu.y}
                onClose={closeMenu}
                onRemove={() => { closeMenu(false); onRemoveThing(t); }}
                onRestore={t.projectId && rollbackProjects.has(t.projectId) ? () => { closeMenu(false); onRestoreThing(t); } : undefined}
                onShowFile={() => { closeMenu(false); onShowThingFile(t); }}
              />
            )}
          </li>
          );
        })}
      </ul>
      <div className="ui-sr-only" role="status">{runningKey && runningTitle ? tr('shell.sidebar.isRunning', { name: runningTitle }) : ''}</div>

      <button type="button" className="sb__item sb__settings" onClick={onOpenSettings} title={tr('shell.settings.title')}>
        <Icon name="settings" size={18} />
        <span className="sb__label">{tr('shell.settings.title')}</span>
      </button>
    </nav>
  );
}

interface MenuProps {
  thing: Thing;
  x: number;
  y: number;
  onClose: (returnFocus: boolean) => void;
  onRemove: () => void;
  onRestore?: () => void;
  onShowFile: () => void;
}

function ThingMenu({ thing, x, y, onClose, onRemove, onRestore, onShowFile }: MenuProps) {
  const tr = useT();
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    function onKey(e: KeyboardEvent) {
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') { e.stopPropagation(); onCloseRef.current(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
      else if (e.key === 'Tab') { onCloseRef.current(false); }
    }
    function onDown(e: MouseEvent) {
      const target = e.target as Element;
      if (ref.current?.contains(target) || target.closest?.('.sb__more')) return;
      onCloseRef.current(false);
    }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown);
    };
  }, []);

  return (
    <div ref={ref} className="sb__menu" role="menu" aria-label={tr('shell.sidebar.actions', { name: thing.title })} style={{ left: x, top: y }}>
      {onRestore && (
        <button type="button" role="menuitem" tabIndex={-1} className="sb__menuitem" onClick={onRestore}>
          {tr('shell.restore.action')}
        </button>
      )}
      {thing.kind === 'page' && (
        <button type="button" role="menuitem" tabIndex={-1} className="sb__menuitem" onClick={onShowFile}>
          <Icon name="folder" size={16} /> {tr('shell.showInFinder')}
        </button>
      )}
      <button type="button" role="menuitem" tabIndex={-1} className="sb__menuitem sb__menuitem--danger" onClick={onRemove}>
        <Icon name="trash" size={16} /> {thing.kind === 'page' ? tr('shell.moveToTrash') : tr('shell.removeFromClui')}
      </button>
    </div>
  );
}
