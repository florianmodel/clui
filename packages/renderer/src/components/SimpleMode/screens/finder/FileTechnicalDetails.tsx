import type { FileContext, FileMetadataEntry } from '@gui-bridge/shared';
import { getLanguage, useT } from '../../../../i18n/index.js';
import '../Finder.css';

function MetadataRow({ entry }: { entry: FileMetadataEntry }) {
  const t = useT();
  return (
    <div className="finder-meta__row">
      <div className="finder-meta__key">{entry.label}</div>
      <div className="finder-meta__val">
        {entry.kind === 'text'
          ? (entry.value ?? t('jobs.file.empty'))
          : <>
              {entry.value ?? t('jobs.file.binary')}
              {typeof entry.byteLength === 'number' && ` · ${t('jobs.file.bytes', { count: entry.byteLength })}`}
              {entry.hexPreview ? ` · ${entry.hexPreview}${entry.hexPreview.length >= 64 ? '…' : ''}` : ''}
            </>}
      </div>
    </div>
  );
}

export function FileTechnicalDetails({ context }: { context: FileContext }) {
  const t = useT();
  return (
    <>
      <div className="finder-meta__row">
        <div className="finder-meta__key">{t('jobs.file.location')}</div>
        <div className="finder-meta__val">{context.filePath}</div>
      </div>
      <div className="finder-meta__row">
        <div className="finder-meta__key">{t('jobs.file.created')}</div>
        <div className="finder-meta__val">{new Date(context.createdAt).toLocaleString(getLanguage())}</div>
      </div>
      {context.metadataSections.length === 0 ? (
        <p className="ui-muted ui-small">{t('jobs.file.noMetadata')}</p>
      ) : (
        context.metadataSections.map((section) => (
          <div key={section.id}>
            <div className="finder-meta__title">{section.label}</div>
            {section.description && <div className="ui-muted ui-small">{section.description}</div>}
            {section.entries.map((entry) => <MetadataRow key={`${section.id}:${entry.key}`} entry={entry} />)}
          </div>
        ))
      )}
    </>
  );
}
