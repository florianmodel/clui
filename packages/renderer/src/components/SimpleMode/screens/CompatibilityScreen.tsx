import { ReportProblem } from '../../common/FeedbackSection.js';
import type { ProjectMeta } from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button } from '../../ui/index.js';
import { t as translateNow, useT } from '../../../i18n/index.js';
import './ProjectFlow.css';

interface Props {
  project: ProjectMeta;
  onBack: () => void;
  onRetry?: () => void;
  onFindAlternative: (intent: string) => void;
}

/** Turn the internal reason into one plain sentence. */
function plainReason(raw: string): string {
  if (/entrypoint/i.test(raw)) return translateNow('setup.compat.reasonCli');
  if (/web (app|application)|dev server|npm|node/i.test(raw) && /(fail|could not|couldn|unable|no runnable)/i.test(raw)) {
    return translateNow('setup.compat.reasonWeb');
  }
  if (/entrypoint|command.?line|no compatible|cli/i.test(raw)) {
    return translateNow('setup.compat.reasonCli');
  }
  if (/docker|container/i.test(raw)) {
    return translateNow('setup.compat.reasonDocker');
  }
  if (/platform|architecture|unsupported os|macos|darwin|arm64|x64/i.test(raw)) {
    return translateNow('setup.compat.reasonPlatform');
  }
  return translateNow('setup.compat.reasonGeneric');
}

export function CompatibilityScreen({ project, onBack, onRetry, onFindAlternative }: Props) {
  const t = useT();
  const name = friendlyProjectName(project.repo);
  const raw = project.supportReason ?? project.error ?? 'No compatible command-line entrypoint or runnable web application was detected.';
  const intent = name;
  const retry = project.status === 'error' ? onRetry : undefined;

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} />
      <h1 className="ui-h1">{t('setup.compat.title', { name })}</h1>
      <p className="ui-lead">{plainReason(raw)}</p>
      {retry && <p className="ui-small ui-muted">{project.owner}/{project.repo} · {t('setup.discovery.confirmDetail')}</p>}
      <div className="ui-row">
        {retry && <Button variant="primary" onClick={retry}>{t('common.tryAgain')}</Button>}
        <Button variant={retry ? 'secondary' : 'primary'} onClick={() => onFindAlternative(intent)}>{t('jobs.task.searchAI')}</Button>
      </div>
      <ReportProblem area="compatibility" error={raw} />
      <Button variant="ghost" size="sm" iconAfter="external"
        onClick={() => void window.electronAPI.app.openExternal(`https://github.com/${project.owner}/${project.repo}`)}>
        {t('setup.compat.viewPage')}
      </Button>
    </div>
  );
}
