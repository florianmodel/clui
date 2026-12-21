import { useEffect, useId, useRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon } from './Icon.js';
import type { IconName } from './Icon.js';
import { useT } from '../../i18n/index.js';

// ── Button ────────────────────────────────────────────────────────────────

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconAfter?: IconName;
  block?: boolean;
  loading?: boolean;
}

export function Button({ variant = 'secondary', size = 'md', icon, iconAfter, block, loading, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  const iconSize = size === 'sm' ? 14 : 16;
  return (
    <button
      type={type}
      className={['ui-btn', `ui-btn--${variant}`, `ui-btn--${size}`, block ? 'ui-btn--block' : '', className ?? ''].join(' ')}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="ui-spinner" aria-hidden /> : icon ? <Icon name={icon} size={iconSize} /> : null}
      {children}
      {iconAfter && !loading ? <Icon name={iconAfter} size={iconSize} /> : null}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Required: icon-only buttons need an accessible name. */
  label: string;
  size?: number;
}

export function IconButton({ icon, label, size = 18, className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button type={type} className={['ui-icon-btn', className ?? ''].join(' ')} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

// ── Back link ─────────────────────────────────────────────────────────────

export function BackButton({ onClick, label }: { onClick: () => void; label?: string }) {
  const t = useT();
  return (
    <Button variant="ghost" size="sm" icon="back" className="ui-page__back" onClick={onClick}>
      {label ?? t('common.back')}
    </Button>
  );
}

// ── Field ─────────────────────────────────────────────────────────────────

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (ids: { inputId: string; describedBy?: string }) => ReactNode;
}

/** Label + control + hint/error, wired with ids for screen readers. */
export function Field({ label, hint, error, children }: FieldProps) {
  const inputId = useId();
  const hintId = useId();
  const describedBy = error || hint ? hintId : undefined;
  return (
    <div className="ui-field">
      <label className="ui-field__label" htmlFor={inputId}>{label}</label>
      {children({ inputId, describedBy })}
      {error
        ? <div id={hintId} className="ui-field__error" role="alert">{error}</div>
        : hint ? <div id={hintId} className="ui-field__hint">{hint}</div> : null}
    </div>
  );
}

// ── Toggle ────────────────────────────────────────────────────────────────

interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}

export function Toggle({ checked, onChange, label, id, disabled }: ToggleProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="ui-toggle"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="ui-toggle__thumb" />
    </button>
  );
}

// ── Choice list (radio group) ─────────────────────────────────────────────

interface ChoiceOption { value: string; label: string; description?: string }

interface ChoicesProps {
  options: ChoiceOption[];
  value: string | undefined;
  onChange: (value: string) => void;
  label: string;
}

export function Choices({ options, value, onChange, label }: ChoicesProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = Math.max(0, options.findIndex((o) => o.value === value));

  // Roving tabindex: one tab stop for the group, arrow keys move and select.
  function onKeyDown(e: React.KeyboardEvent, index: number) {
    const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (index + delta + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  }

  return (
    <div className="ui-choices" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => { refs.current[i] = el; }}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={i === selected ? 0 : -1}
          className="ui-choice"
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          <span className="ui-choice__dot" aria-hidden />
          <span>
            <span className="ui-choice__title">{o.label}</span>
            {o.description && <span className="ui-choice__desc" style={{ display: 'block' }}>{o.description}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

// ── Notice ────────────────────────────────────────────────────────────────

export function Notice({ tone = 'neutral', children, action }: { tone?: 'neutral' | 'danger'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`ui-notice ${tone === 'danger' ? 'ui-notice--danger' : ''}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="ui-notice__icon"><Icon name={tone === 'danger' ? 'alert' : 'info'} size={16} /></span>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      {action}
    </div>
  );
}

// ── Progress ──────────────────────────────────────────────────────────────

export function Progress({ value, label }: { value?: number; label: string }) {
  const indeterminate = value === undefined;
  return (
    <div
      className={`ui-progress ${indeterminate ? 'ui-progress--indeterminate' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(value)}
    >
      <div className="ui-progress__bar" style={indeterminate ? undefined : { width: `${Math.max(2, Math.min(100, value))}%` }} />
    </div>
  );
}

// ── Dialog ────────────────────────────────────────────────────────────────

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}

/** Modal dialog: role=dialog, Escape closes, focus is trapped and restored. */
export function Dialog({ title, onClose, children, width }: DialogProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusables = () => Array.from(node?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? []);
    (focusables()[1] ?? focusables()[0] ?? node)?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, []);

  return (
    <div className="ui-dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="ui-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} style={width ? { maxWidth: width } : undefined}>
        <div className="ui-dialog__header">
          <h2 id={titleId} className="ui-h3">{title}</h2>
          <IconButton icon="close" label={t('common.close')} onClick={onClose} />
        </div>
        <div className="ui-dialog__body">{children}</div>
      </div>
    </div>
  );
}
