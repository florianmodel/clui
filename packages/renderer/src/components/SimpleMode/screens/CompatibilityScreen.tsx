import type { ProjectMeta } from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button, Disclosure } from '../../ui/index.js';
import { t as translateNow, useT } from '../../../i18n/index.js';
import './ProjectFlow.css';

interface Props {
  project: ProjectMeta;
  onBack: () => void;
  onFindAlternative: (intent: string) => void;
}

/** Turn the internal reason into one plain sentence. */
function plainReason(raw: string): string {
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

export function CompatibilityScreen({ project, onBack, onFindAlternative }: Props) {
  const t = useT();
  const name = friendlyProjectName(project.repo);
  const raw = project.supportReason ?? project.error ?? 'No compatible command-line entrypoint or runnable web application was detected.';
  const intent = project.description?.trim() || name;

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} />
      <h1 className="ui-h1">{t('setup.compat.title', { name })}</h1>
      <p className="ui-lead">{plainReason(raw)}</p>
      <div className="ui-row">
        <Button variant="primary" onClick={() => onFindAlternative(intent)}>{t('setup.compat.findSimilar')}</Button>
        <Button variant="secondary" onClick={onBack}>{t('common.back')}</Button>
      </div>
      <Disclosure label={t('setup.details')}>
        <div className="ui-small ui-muted">{raw}</div>
        <div style={{ marginTop: 8 }}>
          <Button
            variant="ghost"
            size="sm"
            iconAfter="external"
            onClick={() => void window.electronAPI.app.openExternal(`https://github.com/${project.owner}/${project.repo}`)}
          >
            {t('setup.compat.viewPage')}
          </Button>
        </div>
      </Disclosure>
    </div>
  );
}
