import type { FileContext } from '@gui-bridge/shared';
import { Button, Icon, iconForText } from '../../../ui/index.js';
import '../Finder.css';

const KIND_LABEL: Record<FileContext['kind'], string> = {
  image: 'Image', video: 'Video', audio: 'Audio', document: 'Document', data: 'Data file', other: 'File',
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

interface Props {
  context: FileContext;
  onOpen: () => void;
  onReveal: () => void;
}

export function FileHeader({ context, onOpen, onReveal }: Props) {
  const icon = context.kind === 'other' ? iconForText(context.fileName) : iconForText(`${context.kind} ${context.fileName}`);
  return (
    <header className="finder-header">
      <Icon name={icon} size={28} className="finder-header__icon" />
      <div className="finder-header__text">
        <h1 className="ui-h1 finder-header__name" title={context.filePath}>{context.fileName}</h1>
        <p className="ui-muted ui-small">
          {context.sizeLabel} · {KIND_LABEL[context.kind]} · Modified {formatDate(context.modifiedAt)}
        </p>
        <div className="ui-row">
          <Button size="sm" variant="secondary" icon="external" onClick={onOpen}>Open</Button>
          <Button size="sm" variant="secondary" icon="folder" onClick={onReveal}>Show in Finder</Button>
        </div>
      </div>
    </header>
  );
}
