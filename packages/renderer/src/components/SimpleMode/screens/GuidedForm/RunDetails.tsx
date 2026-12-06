import { useEffect, useState } from 'react';
import type { ExecPreviewResponse, Workflow } from '@gui-bridge/shared';
import { useT } from '../../../../i18n/index.js';

interface Props {
  workflow: Workflow;
  values: Record<string, unknown>;
  dockerImage: string;
  dockerfilePath?: string;
  projectId: string;
  /** Null while the form is incomplete: nothing to preview yet. */
  ready: boolean;
}

/**
 * The quiet line under a job's button: where the result goes, and — one
 * click away — exactly what the click will run, as the main process
 * resolves it. Clicking the job's button is the confirmation.
 */
export function RunDetails({ workflow, values, dockerImage, dockerfilePath, projectId, ready }: Props) {
  const t = useT();
  const [preview, setPreview] = useState<ExecPreviewResponse | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!ready) { setPreview(null); return; }
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const outputDir = await window.electronAPI.app.getDesktopPath();
        const res = await window.electronAPI.exec.preview({ workflow, dockerImage, dockerfilePath, inputs: values, outputDir, projectId });
        if (live) setPreview(res.ok ? res : null);
      } catch {
        if (live) setPreview(null);
      }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [ready, workflow, values, dockerImage, dockerfilePath, projectId]);

  const summary = preview?.summary ?? t('jobs.runDetails.savedToDesktop');

  return (
    <div className="gf-details">
      <div className="gf-details__row">
        <span className="gf-saved">{summary}</span>
        {preview?.command && (
          <button type="button" className="gf-details__toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? t('jobs.runDetails.hide') : t('jobs.details')}
          </button>
        )}
      </div>
      {open && preview?.command && (
        <div className="gf-details__body">
          <pre className="ui-mono gf-details__cmd">{preview.command}</pre>
          {(preview.reads?.length ?? 0) > 0 && <div className="gf-details__line">{t('jobs.runDetails.reads', { paths: preview.reads!.join(', ') })}</div>}
          {(preview.writes?.length ?? 0) > 0 && <div className="gf-details__line">{t('jobs.runDetails.writes', { paths: preview.writes!.join(', ') })}</div>}
          {preview.network && <div className="gf-details__line">{t('jobs.runDetails.network')}</div>}
          {preview.needsConfirm && <div className="gf-details__line">{t('jobs.runDetails.needsConfirm')}</div>}
        </div>
      )}
    </div>
  );
}
