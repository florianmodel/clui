import type { FileAction } from '@gui-bridge/shared';
import { Button, Icon, iconForText } from '../../../ui/index.js';
import { useT } from '../../../../i18n/index.js';
import '../Finder.css';

interface Props {
  primary: FileAction | null;
  others: FileAction[];
  onAction: (action: FileAction) => void;
}

export function FileSuggestions({ primary, others, onAction }: Props) {
  const t = useT();
  return (
    <section className="finder-section" aria-labelledby="finder-do">
      <h2 id="finder-do" className="ui-h3">{t('jobs.file.whatToDo')}</h2>
      {!primary ? (
        <p className="ui-muted ui-small">{t('jobs.file.noSuggestion')}</p>
      ) : (
        <>
          <div className="finder-suggest">
            <div className="ui-row">
              <Button variant="primary" size="lg" onClick={() => onAction(primary)}>{primary.label}</Button>
            </div>
            {primary.description && <p className="finder-suggest__desc">{primary.description}</p>}
          </div>
          {others.length > 0 && (
            <div className="ui-stack" style={{ gap: 8 }}>
              {others.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="ui-card ui-card--interactive finder-row"
                  onClick={() => onAction(action)}
                >
                  <Icon name={iconForText(`${action.label} ${action.description}`)} size={18} />
                  <span className="finder-row__text">
                    <span className="finder-row__title">{action.label}</span>
                    {action.description && <span className="ui-muted ui-small">{action.description}</span>}
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
