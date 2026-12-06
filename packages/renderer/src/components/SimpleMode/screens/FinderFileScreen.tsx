import { useEffect, useMemo, useState } from 'react';
import type { FileAction, FileContext } from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button, Disclosure, Notice } from '../../ui/index.js';
import { FileHeader } from './finder/FileHeader.js';
import { FileSuggestions } from './finder/FileSuggestions.js';
import { FileDetailsEditor } from './finder/FileDetailsEditor.js';
import { FileTechnicalDetails } from './finder/FileTechnicalDetails.js';
import { normalizeTags, useFileDraft } from './finder/useFileDraft.js';
import './Finder.css';

interface Props {
  filePath: string;
  onBack: () => void;
  onOpenProject: (projectId: string, filePath: string) => void;
  onInstall: (owner: string, repo: string, name: string, filePath: string) => void;
}

export function FinderFileScreen({ filePath, onBack, onOpenProject, onInstall }: Props) {
  const [context, setContext] = useState<FileContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const draft = useFileDraft(context);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setErrorDetail(null);
    (async () => {
      try {
        const result = await window.electronAPI.files.scan({ filePath });
        if (!alive) return;
        if (!result.ok || !result.context) {
          setContext(null);
          setError('CLUI could not read this file.');
          setErrorDetail(result.error ?? null);
        } else {
          setContext(result.context);
        }
      } catch {
        if (alive) setError('CLUI could not read this file.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [filePath]);

  const primary = useMemo(
    () => context?.actions.find((a) => a.id === context.primaryActionId) ?? context?.actions[0] ?? null,
    [context],
  );
  const others = useMemo(() => context?.actions.filter((a) => a.id !== primary?.id) ?? [], [context, primary]);

  async function save(): Promise<boolean> {
    if (!context || !draft.dirty) return true;
    const has = (id: string) => context.editableFields.some((f) => f.id === id);
    setSaving(true);
    setSaveError(null);
    try {
      const response = await window.electronAPI.files.applyChanges({
        filePath: context.filePath,
        changes: {
          tags: has('tags') ? normalizeTags(draft.tags) : undefined,
          locked: has('locked') ? draft.locked : undefined,
          hideExtension: has('hideExtension') ? draft.hideExtension : undefined,
        },
      });
      if (!response.ok || !response.context) {
        setSaveError(response.error ?? 'CLUI could not save these details.');
        return false;
      }
      setContext(response.context);
      return true;
    } catch {
      setSaveError('CLUI could not save these details.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  function leaveVia(go: () => void) {
    if (draft.dirty) { setPendingLeave(() => go); return; }
    go();
  }

  function handleAction(action: FileAction) {
    leaveVia(() => performAction(action));
  }

  function performAction(action: FileAction) {
    if (action.type === 'open-project' && action.projectId) {
      onOpenProject(action.projectId, filePath);
    } else if (action.type === 'install-project' && action.owner && action.repo) {
      onInstall(action.owner, action.repo, friendlyProjectName(action.repo), filePath);
    }
  }

  async function run(fn: () => Promise<unknown>) {
    setActionError(null);
    try { await fn(); } catch { setActionError('CLUI could not do that. Please try again.'); }
  }

  function handleBack() {
    leaveVia(onBack);
  }

  if (loading) {
    return (
      <div className="ui-page ui-page--narrow">
        <BackButton onClick={onBack} />
        <div className="ui-row ui-muted" role="status"><span className="ui-spinner" aria-hidden /> Looking at this file…</div>
      </div>
    );
  }

  if (error || !context) {
    return (
      <div className="ui-page ui-page--narrow">
        <BackButton onClick={onBack} />
        <h1 className="ui-h2">CLUI couldn&apos;t read this file</h1>
        <Notice tone="danger">Check that the file still exists and that CLUI is allowed to open it, then try choosing it again.</Notice>
        {errorDetail && <Disclosure label="Details"><p className="ui-small ui-muted ui-mono">{errorDetail}</p></Disclosure>}
      </div>
    );
  }

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={handleBack} />

      {pendingLeave && (
        <Notice
          action={
            <span className="ui-row">
              <Button size="sm" variant="primary" loading={saving} onClick={async () => { if (await save()) pendingLeave(); else setPendingLeave(null); }}>Save</Button>
              <Button size="sm" variant="secondary" onClick={pendingLeave}>Discard</Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingLeave(null)}>Keep editing</Button>
            </span>
          }
        >
          You have unsaved changes to this file&apos;s details.
        </Notice>
      )}

      <FileHeader
        context={context}
        onOpen={() => void run(() => window.electronAPI.files.open(filePath))}
        onReveal={() => void run(() => window.electronAPI.files.showInFinder(filePath))}
      />
      {actionError && <Notice tone="danger">{actionError}</Notice>}

      <FileSuggestions primary={primary} others={others} onAction={handleAction} />

      <section className="finder-section" aria-labelledby="finder-sees">
        <h2 id="finder-sees" className="ui-h3">What CLUI sees</h2>
        <p>{context.summary}</p>
        {context.details && <p className="ui-muted ui-small">{context.details}</p>}
      </section>

      <div className="ui-stack">
        <Disclosure label="Edit tags and details">
          <FileDetailsEditor
            context={context}
            draft={draft}
            saving={saving}
            saveError={saveError}
            onSave={() => void save()}
          />
        </Disclosure>
        <Disclosure label="Details">
          <FileTechnicalDetails context={context} />
        </Disclosure>
      </div>
    </div>
  );
}
