import { useState, useCallback, useEffect, useRef } from 'react';
import { Icon, IconButton, iconForText } from '../../ui/index.js';
import { t as tr, useT } from '../../../i18n/index.js';
import './DragDropFile.css';

interface Props {
  multiple?: boolean;
  directory?: boolean;
  accept?: string;
  value: string[];          // host file paths
  onChange: (paths: string[]) => void;
  label: string;
  description?: string;
}

/** Last segment of a path, for both / and \ separators. */
function baseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

function acceptList(accept?: string): string[] {
  return (accept ?? '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
}

export type Kind = 'video' | 'audio' | 'image' | 'document' | null;
const KIND_EXT: Record<Exclude<Kind, null>, string[]> = {
  video: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'wmv', 'flv'],
  audio: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp', 'tiff', 'svg'],
  document: ['pdf', 'doc', 'docx', 'txt', 'md', 'epub', 'rtf', 'html'],
};

function kindOf(exts: string[]): Kind {
  if (exts.length === 0) return null;
  for (const kind of Object.keys(KIND_EXT) as Array<Exclude<Kind, null>>) {
    if (exts.every((e) => KIND_EXT[kind].includes(e))) return kind;
  }
  return null;
}

/** "Video files: MP4, MOV, MKV…" from an accept list like ".mp4,.mov". */
function typeHint(accept?: string): string | null {
  const exts = acceptList(accept).map((a) => a.replace(/^\./, '')).filter((e) => e && e !== '*');
  if (exts.length === 0) return null;
  const shown = exts.slice(0, 5).map((e) => e.toUpperCase()).join(', ');
  const types = exts.length > 5 ? tr('shell.files.andMore', { types: shown }) : shown;
  const kind = kindOf(exts);
  return tr(kind ? `shell.files.${kind}` : 'shell.files.accepted', { types });
}

/** "a video" / "an image" / "a file" — used in prompts like "Add a video to continue". */
/** What kind of file a step takes: video, audio, image, document, or null for any file. */
export function fileKind(accept?: string): Kind {
  return kindOf(acceptList(accept).map((a) => a.replace(/^\./, '')));
}

export function fileNoun(accept?: string): string {
  return tr(`shell.noun.${fileKind(accept) ?? 'file'}`);
}

function extensionOf(p: string): string {
  const name = baseName(p);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function isListed(p: string, allowed: string[]): boolean {
  const ext = extensionOf(p);
  return allowed.some((a) => a === ext || a === '.*' || a === '*');
}

/**
 * The accepted types are a hint, not a wall: files outside the list are still
 * taken, with a quiet note. Returns null when every file is on the list.
 */
export function unlistedNote(paths: string[], accept?: string): string | null {
  const allowed = acceptList(accept);
  if (allowed.length === 0) return null;
  const outside = paths.filter((p) => !isListed(p, allowed));
  if (outside.length === 0) return null;
  const exts = [...new Set(outside.map(extensionOf).filter(Boolean))];
  if (exts.length === 0 || exts.length > 3) return tr('shell.files.unlistedSome');
  return tr('shell.files.unlisted', { types: exts.join(', ') });
}

export function DragDropFile({ multiple, directory, accept, value, onChange, label, description }: Props) {
  const t = useT();
  const [dragging, setDragging] = useState(false);
  // One stable element keeps focus when the file list changes: the zone when
  // empty, the "Change file" / "Add more" button otherwise.
  const anchorRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);

  useEffect(() => {
    if (refocus.current) {
      refocus.current = false;
      anchorRef.current?.focus();
    }
  }, [value]);

  const handleFiles = useCallback((incoming: string[]) => {
    if (incoming.length === 0) return;
    refocus.current = true;
    const picked = multiple ? incoming : incoming.slice(0, 1);
    onChange(multiple ? [...value, ...picked.filter((p) => !value.includes(p))] : picked);
  }, [multiple, value, onChange]);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    // Paths were resolved by the preload's capture-phase drop listener using
    // webUtils.getPathForFile (Electron 32+ — File.path is gone).
    const paths = window.electronAPI.files.getLastDroppedPaths();
    if (paths.length > 0) handleFiles(paths);
  }

  async function openPicker() {
    const exts = acceptList(accept).map((a) => a.replace(/^\./, ''));
    // Accepted types are listed first; "All files" stays one choice away.
    const res = await window.electronAPI.files.pick({
      title: t('shell.files.chooseTitle', { label }),
      filters: !directory && exts.length ? [{ name: t('shell.files.suggested'), extensions: exts }, { name: t('shell.files.all'), extensions: ['*'] }] : undefined,
      properties: directory ? ['openDirectory'] : multiple ? ['openFile', 'multiSelections'] : ['openFile'],
    });
    if (!res.canceled) handleFiles(res.filePaths);
  }

  function removeFile(index: number) {
    refocus.current = true;
    onChange(value.filter((_, i) => i !== index));
  }

  const hasFiles = value.length > 0;
  const which = directory ? 'Folder' : multiple ? 'Files' : 'File';
  const changeLabel = directory ? t('shell.drop.changeFolder') : multiple ? t('shell.drop.addMore') : t('shell.drop.changeFile');
  const hint = directory ? null : typeHint(accept);
  const note = directory ? null : unlistedNote(value, accept);

  const zone = (
    <button
      type="button"
      ref={anchorRef}
      aria-label={t(`shell.drop.aria${which}`, { label })}
      className={`ddf__zone ${dragging ? 'ddf__zone--drag' : ''}`}
      onClick={() => void openPicker()}
    >
      <span className="ddf__zone-icon"><Icon name={directory ? 'folder' : 'download'} size={28} /></span>
      <span className="ddf__zone-title">{t(`shell.drop.${which.toLowerCase()}`)}</span>
      <span className="ddf__zone-sub">{t(`shell.drop.choose${which}`)}</span>
      {hint && <span className="ddf__hint">{hint}</span>}
    </button>
  );

  return (
    <div
      className={`ddf ${dragging ? 'ddf--drag' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={handleDrop}
    >
      <div className="ddf__head">
        <div className="ddf__label">{label}</div>
        {description && <div className="ddf__desc">{description}</div>}
      </div>
      {hasFiles ? (
        <div className="ddf__list">
          {value.map((p, i) => {
            const name = baseName(p);
            return (
              <div key={p} className="ddf__file">
                <span className="ddf__file-icon"><Icon name={directory ? 'folder' : iconForText(name)} size={18} /></span>
                <span className="ddf__file-name" title={p}>{name}</span>
                {!multiple && <button type="button" ref={anchorRef} className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => void openPicker()}>{changeLabel}</button>}
                <IconButton icon="close" label={t('shell.drop.remove', { name })} onClick={() => removeFile(i)} />
              </div>
            );
          })}
          {multiple && <button type="button" ref={anchorRef} className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => void openPicker()}>
            <Icon name="plus" size={14} />{changeLabel}
          </button>}
        </div>
      ) : zone}
      {note && <div className="ddf__note" role="status">{note}</div>}
    </div>
  );
}
