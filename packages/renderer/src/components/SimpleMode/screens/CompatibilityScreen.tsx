import type { ProjectMeta } from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button, Disclosure } from '../../ui/index.js';
import './ProjectFlow.css';

interface Props {
  project: ProjectMeta;
  onBack: () => void;
  onFindAlternative: (intent: string) => void;
}

/** Turn the internal reason into one plain sentence. */
function plainReason(raw: string): string {
  if (/web (app|application)|dev server|npm|node/i.test(raw) && /(fail|could not|couldn|unable|no runnable)/i.test(raw)) {
    return 'It is a web app, and CLUI could not get it to start on this Mac.';
  }
  if (/entrypoint|command.?line|no compatible|cli/i.test(raw)) {
    return 'CLUI could not find a way to use it from a simple screen.';
  }
  if (/docker|container/i.test(raw)) {
    return 'It needs extra software that CLUI does not use yet.';
  }
  if (/platform|architecture|unsupported os|macos|darwin|arm64|x64/i.test(raw)) {
    return 'It does not work on this kind of Mac.';
  }
  return 'CLUI could not set it up to run on this Mac.';
}

export function CompatibilityScreen({ project, onBack, onFindAlternative }: Props) {
  const name = friendlyProjectName(project.repo);
  const raw = project.supportReason ?? project.error ?? 'No compatible command-line entrypoint or runnable web application was detected.';
  const intent = project.description?.trim() || name;

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} />
      <h1 className="ui-h1">CLUI can&rsquo;t run {name} yet</h1>
      <p className="ui-lead">{plainReason(raw)}</p>
      <div className="ui-row">
        <Button variant="primary" onClick={() => onFindAlternative(intent)}>Find something similar</Button>
        <Button variant="secondary" onClick={onBack}>Back</Button>
      </div>
      <Disclosure label="Details">
        <div className="ui-small ui-muted">{raw}</div>
        <div style={{ marginTop: 8 }}>
          <Button
            variant="ghost"
            size="sm"
            iconAfter="external"
            onClick={() => void window.electronAPI.app.openExternal(`https://github.com/${project.owner}/${project.repo}`)}
          >
            View project page
          </Button>
        </div>
      </Disclosure>
    </div>
  );
}
