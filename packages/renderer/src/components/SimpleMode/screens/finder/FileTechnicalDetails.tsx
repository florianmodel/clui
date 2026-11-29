import type { FileContext, FileMetadataEntry } from '@gui-bridge/shared';
import '../Finder.css';

function MetadataRow({ entry }: { entry: FileMetadataEntry }) {
  return (
    <div className="finder-meta__row">
      <div className="finder-meta__key">{entry.label}</div>
      <div className="finder-meta__val">
        {entry.kind === 'text'
          ? (entry.value ?? '(empty)')
          : <>
              {entry.value ?? 'Binary data'}
              {typeof entry.byteLength === 'number' && ` · ${entry.byteLength} bytes`}
              {entry.hexPreview ? ` · ${entry.hexPreview}${entry.hexPreview.length >= 64 ? '…' : ''}` : ''}
            </>}
      </div>
    </div>
  );
}

export function FileTechnicalDetails({ context }: { context: FileContext }) {
  return (
    <>
      <div className="finder-meta__row">
        <div className="finder-meta__key">Location</div>
        <div className="finder-meta__val">{context.filePath}</div>
      </div>
      <div className="finder-meta__row">
        <div className="finder-meta__key">Created</div>
        <div className="finder-meta__val">{new Date(context.createdAt).toLocaleString()}</div>
      </div>
      {context.metadataSections.length === 0 ? (
        <p className="ui-muted ui-small">No further details were available for this file.</p>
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
