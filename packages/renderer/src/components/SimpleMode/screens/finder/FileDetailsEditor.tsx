import { useState } from 'react';
import type { FileContext } from '@gui-bridge/shared';
import { Button, Field, IconButton, Notice, Toggle } from '../../../ui/index.js';
import { normalizeTags } from './useFileDraft.js';
import type { FileDraft } from './useFileDraft.js';
import { useT } from '../../../../i18n/index.js';
import '../Finder.css';

interface Props {
  context: FileContext;
  draft: FileDraft;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
}

export function FileDetailsEditor({ context, draft, saving, saveError, onSave }: Props) {
  const t = useT();
  const [tagInput, setTagInput] = useState('');
  const has = (id: string) => context.editableFields.some((f) => f.id === id);

  function addTag(raw: string) {
    draft.setTags(normalizeTags([...draft.tags, ...raw.split(',')]));
    setTagInput('');
  }

  if (context.editableFields.length === 0) {
    return <p className="ui-muted ui-small">{t('jobs.file.macOnly')}</p>;
  }

  return (
    <>
      {has('tags') && (
        <Field label={t('jobs.file.tags')} hint={t('jobs.file.tagsHint')}>
          {({ inputId, describedBy }) => (
            <>
              <div className="finder-tags">
                {draft.tags.map((tag) => (
                  <span key={tag} className="finder-tag">
                    {tag}
                    <IconButton icon="close" size={14} label={t('jobs.file.removeTag', { tag })} onClick={() => draft.setTags(draft.tags.filter((other) => other !== tag))} />
                  </span>
                ))}
                {draft.tags.length === 0 && <span className="ui-muted ui-small">{t('jobs.file.noTags')}</span>}
              </div>
              <div className="ui-row">
                <input
                  id={inputId}
                  aria-describedby={describedBy}
                  className="ui-input"
                  style={{ flex: 1, minWidth: 160 }}
                  type="text"
                  value={tagInput}
                  placeholder={t('jobs.file.addTagPlaceholder')}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      if (tagInput.trim()) addTag(tagInput);
                    }
                  }}
                />
                <Button size="sm" onClick={() => addTag(tagInput)} disabled={!tagInput.trim()}>{t('jobs.file.add')}</Button>
              </div>
            </>
          )}
        </Field>
      )}

      {has('locked') && (
        <div className="finder-switch">
          <div>
            <div className="ui-h3" style={{ fontSize: 'var(--fs-md)' }}>{t('jobs.file.locked')}</div>
            <div className="ui-muted ui-small">{t('jobs.file.lockedHint')}</div>
          </div>
          <Toggle label={t('jobs.file.locked')} checked={draft.locked} onChange={draft.setLocked} />
        </div>
      )}

      {has('hideExtension') && (
        <div className="finder-switch">
          <div>
            <div className="ui-h3" style={{ fontSize: 'var(--fs-md)' }}>{t('jobs.file.hideExt')}</div>
            <div className="ui-muted ui-small">{t('jobs.file.hideExtHint')}</div>
          </div>
          <Toggle label={t('jobs.file.hideExt')} checked={draft.hideExtension} onChange={draft.setHideExtension} />
        </div>
      )}

      {saveError && <Notice tone="danger">{saveError} {t('jobs.file.saveAgain')}</Notice>}

      <div className="ui-row">
        <Button variant="secondary" size="sm" loading={saving} disabled={!draft.dirty} onClick={onSave}>{t('jobs.save')}</Button>
        <Button variant="ghost" size="sm" disabled={!draft.dirty || saving} onClick={draft.reset}>{t('jobs.discard')}</Button>
      </div>
    </>
  );
}
