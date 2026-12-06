import { useState } from 'react';
import type { FileContext } from '@gui-bridge/shared';
import { Button, Field, IconButton, Notice, Toggle } from '../../../ui/index.js';
import { normalizeTags } from './useFileDraft.js';
import type { FileDraft } from './useFileDraft.js';
import '../Finder.css';

interface Props {
  context: FileContext;
  draft: FileDraft;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
}

export function FileDetailsEditor({ context, draft, saving, saveError, onSave }: Props) {
  const [tagInput, setTagInput] = useState('');
  const has = (id: string) => context.editableFields.some((f) => f.id === id);

  function addTag(raw: string) {
    draft.setTags(normalizeTags([...draft.tags, ...raw.split(',')]));
    setTagInput('');
  }

  if (context.editableFields.length === 0) {
    return <p className="ui-muted ui-small">Tags and details can only be edited on a Mac for now.</p>;
  }

  return (
    <>
      {has('tags') && (
        <Field label="Tags" hint="Short labels that make the file easier to find later.">
          {({ inputId, describedBy }) => (
            <>
              <div className="finder-tags">
                {draft.tags.map((tag) => (
                  <span key={tag} className="finder-tag">
                    {tag}
                    <IconButton icon="close" size={14} label={`Remove tag ${tag}`} onClick={() => draft.setTags(draft.tags.filter((t) => t !== tag))} />
                  </span>
                ))}
                {draft.tags.length === 0 && <span className="ui-muted ui-small">No tags yet.</span>}
              </div>
              <div className="ui-row">
                <input
                  id={inputId}
                  aria-describedby={describedBy}
                  className="ui-input"
                  style={{ flex: 1, minWidth: 160 }}
                  type="text"
                  value={tagInput}
                  placeholder="Add a tag"
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      if (tagInput.trim()) addTag(tagInput);
                    }
                  }}
                />
                <Button size="sm" onClick={() => addTag(tagInput)} disabled={!tagInput.trim()}>Add</Button>
              </div>
            </>
          )}
        </Field>
      )}

      {has('locked') && (
        <div className="finder-switch">
          <div>
            <div className="ui-h3" style={{ fontSize: 'var(--fs-md)' }}>Locked</div>
            <div className="ui-muted ui-small">Marks the file as locked so it is harder to change by accident.</div>
          </div>
          <Toggle label="Locked" checked={draft.locked} onChange={draft.setLocked} />
        </div>
      )}

      {has('hideExtension') && (
        <div className="finder-switch">
          <div>
            <div className="ui-h3" style={{ fontSize: 'var(--fs-md)' }}>Hide file extension</div>
            <div className="ui-muted ui-small">Hides the file ending (like .png) in the name shown in Finder.</div>
          </div>
          <Toggle label="Hide file extension" checked={draft.hideExtension} onChange={draft.setHideExtension} />
        </div>
      )}

      {saveError && <Notice tone="danger">{saveError} Your edits are still here; try saving again.</Notice>}

      <div className="ui-row">
        <Button variant="secondary" size="sm" loading={saving} disabled={!draft.dirty} onClick={onSave}>Save</Button>
        <Button variant="ghost" size="sm" disabled={!draft.dirty || saving} onClick={draft.reset}>Discard</Button>
      </div>
    </>
  );
}
