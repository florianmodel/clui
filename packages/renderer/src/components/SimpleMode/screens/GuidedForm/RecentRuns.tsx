import { useEffect, useState } from 'react';
import type { RunRecord } from '@gui-bridge/shared';
import { Button } from '../../../ui/index.js';

const MAX_SHOWN = 5;

function baseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'Just now';
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  if (d < 30) return d === 1 ? 'Yesterday' : `${d} days ago`;
  return new Date(t).toLocaleDateString();
}

function resultLabel(run: RunRecord): string {
  if (!run.success) return "Didn't finish";
  if (run.outputFiles.length === 0) return 'Finished';
  const first = baseName(run.outputFiles[0]);
  return run.outputFiles.length > 1 ? `${first} and ${run.outputFiles.length - 1} more` : first;
}

interface Props {
  projectId: string;
  workflowId: string;
  /** Fills the form with a past run's values; running still needs the normal button. */
  onRedo: (inputs: NonNullable<RunRecord['inputs']>) => void;
}

/** The last few runs of this job, with "Open" and "Do it again". Hidden when there is none. */
export function RecentRuns({ projectId, workflowId, onRedo }: Props) {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [existing, setExisting] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    void window.electronAPI.projects.getHistory({ projectId }).then(async (res) => {
      if (cancelled || !res.ok || !res.records) return;
      const mine = res.records.filter((r) => r.workflowId === workflowId).slice(0, MAX_SHOWN);
      setRuns(mine);
      const exists: Record<string, boolean> = {};
      await Promise.all(mine.filter((r) => r.success && r.outputFiles[0]).map(async (r) => {
        const info = await window.electronAPI.files.getInfo({ filePath: r.outputFiles[0] }).catch(() => null);
        exists[r.id] = !!info?.ok;
      }));
      if (!cancelled) setExisting(exists);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [projectId, workflowId]);

  if (runs.length === 0) return null;

  return (
    <section className="gf-recent" aria-labelledby="gf-recent-title">
      <h2 className="ui-label" id="gf-recent-title">Recent</h2>
      <ul className="gf-recent__list">
        {runs.map((run) => (
          <li key={run.id} className="gf-recent__item">
            <div className="gf-recent__text">
              <div className="gf-recent__name">{resultLabel(run)}</div>
              <div className="ui-small ui-muted">{relativeTime(run.startedAt)}</div>
            </div>
            {run.success && existing[run.id] && (
              <Button variant="ghost" size="sm" onClick={() => void window.electronAPI.files.open(run.outputFiles[0])}>Open</Button>
            )}
            {run.inputs && (
              <Button variant="secondary" size="sm" onClick={() => onRedo(run.inputs!)}>Do it again</Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
