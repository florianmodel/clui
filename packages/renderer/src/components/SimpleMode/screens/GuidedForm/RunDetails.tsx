import { useEffect, useState } from 'react';
import type { ExecPreviewResponse, Workflow } from '@gui-bridge/shared';
import { LogBox } from '../../../ui/index.js';
import { useT } from '../../../../i18n/index.js';

interface Props {
  workflow: Workflow;
  values: Record<string, unknown>;
  dockerImage: string;
  dockerfilePath?: string;
  projectId: string;
  destination: string;
  /** False while the form is incomplete: nothing to preview yet. */
  ready: boolean;
  logLines?: string[];
}

/**
 * Previews the resolved command and its read/write paths before the job button is clicked.
 */
export function RunDetails({ workflow, values, dockerImage, dockerfilePath, projectId, destination, ready, logLines = [] }: Props) {
  const t = useT();
  const [result, setResult] = useState<{
    workflow: Workflow; values: Props['values']; destination: string; preview: ExecPreviewResponse;
  }>();
  const preview = ready && result?.workflow === workflow && result.values === values && result.destination === destination
    ? result.preview : undefined;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const outputDir = destination || await window.electronAPI.app.getDesktopPath();
        if (!live) return;
        const res = await window.electronAPI.exec.preview({ workflow, dockerImage, dockerfilePath, inputs: values, outputDir, projectId });
        if (live) setResult(res.ok ? { workflow, values, destination, preview: res } : undefined);
      } catch {
        if (live) setResult(undefined);
      }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [ready, workflow, values, dockerImage, dockerfilePath, projectId, destination]);

  if (!preview?.command && !logLines.length) return null;

  return (
    <div className="gf-details">
      <div className="gf-details__row">
        <button type="button" className="gf-details__toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t('jobs.runDetails.hide') : t('jobs.details')}
        </button>
      </div>
      {open && (
        <div className="gf-details__body">
          {preview?.command && <pre className="ui-mono gf-details__cmd">{preview.command}</pre>}
          {(preview?.reads?.length ?? 0) > 0 && <div className="gf-details__line">{t('jobs.runDetails.reads', { paths: preview?.reads?.join(', ') ?? '' })}</div>}
          {(preview?.writes?.length ?? 0) > 0 && <div className="gf-details__line">{t('jobs.runDetails.writes', { paths: preview?.writes?.join(', ') ?? '' })}</div>}
          {preview?.network && <div className="gf-details__line">{t('jobs.runDetails.network')}</div>}
          {preview?.needsConfirm && <div className="gf-details__line">{t('jobs.runDetails.needsConfirm')}</div>}
          {logLines.length > 0 && <LogBox lines={logLines} />}
        </div>
      )}
    </div>
  );
}
