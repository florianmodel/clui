import type { FileContext } from '@gui-bridge/shared';
import { Button, Icon, iconForText } from '../../../ui/index.js';
import { getLanguage, useT, type MessageKey } from '../../../../i18n/index.js';
import '../Finder.css';

const KIND_LABEL: Record<FileContext['kind'], MessageKey> = {
  image: 'jobs.file.kind.image', video: 'jobs.file.kind.video', audio: 'jobs.file.kind.audio',
  document: 'jobs.file.kind.document', data: 'jobs.file.kind.data', other: 'jobs.file.kind.other',
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(getLanguage(), { dateStyle: 'medium' });
}

interface Props {
  context: FileContext;
  onOpen: () => void;
  onReveal: () => void;
}

export function FileHeader({ context, onOpen, onReveal }: Props) {
  const t = useT();
  const icon = context.kind === 'other' ? iconForText(context.fileName) : iconForText(`${context.kind} ${context.fileName}`);
  return (
    <header className="finder-header">
      <Icon name={icon} size={28} className="finder-header__icon" />
      <div className="finder-header__text">
        <h1 className="ui-h1 finder-header__name" title={context.filePath}>{context.fileName}</h1>
        <p className="ui-muted ui-small">
          {context.sizeLabel} · {t(KIND_LABEL[context.kind])} · {t('jobs.file.modified', { date: formatDate(context.modifiedAt) })}
        </p>
        <div className="ui-row">
          <Button size="sm" variant="secondary" icon="external" onClick={onOpen}>{t('jobs.open')}</Button>
          <Button size="sm" variant="secondary" icon="folder" onClick={onReveal}>{t('jobs.file.showInFinder')}</Button>
        </div>
      </div>
    </header>
  );
}
