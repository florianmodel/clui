import type { Step } from '@gui-bridge/shared';
import { Field, Choices, Toggle } from '../../../ui/index.js';
import { DragDropFile } from '../../components/DragDropFile.js';
import { jobTitle as sentenceCase } from '../../things.js';
import { getLanguage, useT } from '../../../../i18n/index.js';
import { currentRaw, fromPercent, numberProblem, PERCENT_SLIDER_STEP, rangeView, toPercent, type RangeView } from './numberRange.js';

interface Props {
  step: Step;
  value: unknown;
  onChange: (val: unknown) => void;
}

/** One workflow step rendered with the shared primitives. */
export function StepField({ step, value, onChange }: Props) {
  const t = useT();
  if (step.type === 'file_input' || step.type === 'directory_input') {
    const dir = step.type === 'directory_input';
    const paths = Array.isArray(value) ? value as string[] : value ? [String(value)] : [];
    return (
      <DragDropFile
        directory={dir}
        multiple={dir ? false : step.multiple}
        accept={dir ? undefined : step.accept}
        value={paths}
        onChange={(next) => onChange(!dir && step.multiple ? next : next[0])}
        label={sentenceCase(step.label)}
        description={step.description}
      />
    );
  }

  if ((step.type === 'dropdown' || step.type === 'radio') && step.options) {
    if (step.options.length > 6) {
      return (
        <Field label={sentenceCase(step.label)} hint={step.description}>
          {({ inputId, describedBy }) => (
            <select
              id={inputId} aria-describedby={describedBy} className="ui-input"
              value={value === undefined || value === null ? '' : String(value)}
              onChange={(e) => onChange(e.target.value)}
            >
              {(value === undefined || value === null || value === '') && <option value="" disabled>{t('jobs.field.choose')}</option>}
              {step.options!.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
            </select>
          )}
        </Field>
      );
    }
    return (
      <div className="ui-field">
        <div className="ui-field__label">{sentenceCase(step.label)}</div>
        {step.description && <div className="ui-field__hint">{step.description}</div>}
        <Choices
          label={sentenceCase(step.label)}
          value={value === undefined || value === null ? undefined : String(value)}
          onChange={onChange}
          options={step.options.map((o) => ({ value: String(o.value), label: o.label, description: o.description }))}
        />
      </div>
    );
  }

  if (step.type === 'toggle' || step.type === 'checkbox') {
    const checked = value === true || value === 'true';
    return (
      <Field label={sentenceCase(step.label)} hint={undefined}>
        {({ inputId }) => (
          <div className="gf-toggle-row">
            <span className="ui-field__hint">{step.description ?? (checked ? t('jobs.field.on') : t('jobs.field.off'))}</span>
            <Toggle id={inputId} label={sentenceCase(step.label)} checked={checked} onChange={onChange} />
          </div>
        )}
      </Field>
    );
  }

  if (step.type === 'textarea') {
    return (
      <Field label={sentenceCase(step.label)} hint={step.description}>
        {({ inputId, describedBy }) => (
          <textarea
            id={inputId} aria-describedby={describedBy} className="ui-input" rows={4}
            value={(value as string) ?? ''} placeholder={step.placeholder ?? ''}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </Field>
    );
  }

  if (step.type === 'number') {
    const view = rangeView(step);
    if (view) return <RangeField step={step} view={view} value={value} onChange={onChange} />;
    const problem = numberProblem(value, step);
    return (
      <Field label={sentenceCase(step.label)} hint={step.description} error={problem ?? undefined}>
        {({ inputId, describedBy }) => (
          <input
            id={inputId} aria-describedby={describedBy} aria-invalid={problem ? true : undefined}
            className="ui-input" type="text" inputMode="decimal"
            value={(value as string | number | undefined) ?? ''} placeholder={step.placeholder ?? ''}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </Field>
    );
  }

  return (
    <Field label={sentenceCase(step.label)} hint={step.description}>
      {({ inputId, describedBy }) => (
        <input
          id={inputId} aria-describedby={describedBy} className="ui-input" type="text"
          value={(value as string | number | undefined) ?? ''} placeholder={step.placeholder ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** A bounded number as a slider: in % when the schema says so, else the raw value. */
function RangeField({ step, view, value, onChange }: { step: Step; view: RangeView; value: unknown; onChange: (val: unknown) => void }) {
  const t = useT();
  const raw = currentRaw(value, step, view);
  const percent = toPercent(raw, view);
  const asPercent = (p: number) => new Intl.NumberFormat(getLanguage(), { style: 'percent' }).format(p / 100);
  const shown = view.percent ? asPercent(percent) : String(raw);
  const low = view.lowLabel ?? (view.percent ? asPercent(0) : String(view.min));
  const high = view.highLabel ?? (view.percent ? asPercent(100) : String(view.max));
  return (
    <Field label={sentenceCase(step.label)} hint={step.description}>
      {({ inputId, describedBy }) => (
        <div className="gf-range">
          <div className="gf-range__row">
            <input
              id={inputId} aria-describedby={describedBy} type="range" className="gf-range__input"
              min={view.percent ? 0 : view.min} max={view.percent ? 100 : view.max}
              step={view.percent ? PERCENT_SLIDER_STEP : view.rawStep}
              value={view.percent ? percent : raw}
              aria-valuetext={view.lowLabel || view.highLabel ? t('jobs.field.rangeText', { value: shown, low, high }) : shown}
              onChange={(e) => {
                const next = Number(e.target.value);
                onChange(String(view.percent ? fromPercent(next, view) : next));
              }}
            />
            <output htmlFor={inputId} className="gf-range__value">{shown}</output>
          </div>
          <div className="gf-range__ends" aria-hidden>
            <span>{low}</span>
            <span>{high}</span>
          </div>
        </div>
      )}
    </Field>
  );
}
