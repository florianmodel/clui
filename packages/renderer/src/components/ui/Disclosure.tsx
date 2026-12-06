import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './Icon.js';
import { useT } from '../../i18n/index.js';

interface DisclosureProps {
  /** Visible label; stays the same whether open or closed. */
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
  /** Controlled mode. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Remembers the open state across visits under this key (localStorage). */
  rememberKey?: string;
}

function readRemembered(key?: string): boolean | undefined {
  if (!key) return undefined;
  try {
    const v = localStorage.getItem(`clui-disclosure:${key}`);
    return v === null ? undefined : v === '1';
  } catch {
    return undefined;
  }
}

/** The one show/hide pattern in Simple mode ("Details", "More options", "Advanced"). */
export function Disclosure({ label, children, defaultOpen = false, open, onOpenChange, rememberKey }: DisclosureProps) {
  const [inner, setInner] = useState(() => readRemembered(rememberKey) ?? defaultOpen);
  const isOpen = open ?? inner;
  const panelId = useId();

  function toggle() {
    const next = !isOpen;
    if (open === undefined) setInner(next);
    onOpenChange?.(next);
    if (rememberKey) {
      try { localStorage.setItem(`clui-disclosure:${rememberKey}`, next ? '1' : '0'); } catch { /* storage unavailable */ }
    }
  }

  return (
    <div className="ui-disclosure">
      <button type="button" className="ui-disclosure__toggle" aria-expanded={isOpen} aria-controls={panelId} onClick={toggle}>
        <Icon name="chevron-right" size={14} className="ui-disclosure__chevron" />
        {label}
      </button>
      {isOpen && <div id={panelId} className="ui-disclosure__panel">{children}</div>}
    </div>
  );
}

/** Monospace live output (logs). Sticks to the bottom while new lines arrive. */
export function LogBox({ lines, label, empty }: { lines: string[]; label?: string; empty?: string }) {
  const t = useT();
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length]);
  return (
    <pre ref={ref} className="ui-logbox" aria-label={label ?? t('shell.details')} tabIndex={0}>
      {lines.length > 0 ? lines.join('\n') : empty ?? t('shell.nothingYet')}
    </pre>
  );
}
