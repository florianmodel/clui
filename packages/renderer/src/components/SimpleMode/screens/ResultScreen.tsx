import { useState, useEffect } from 'react';
import type { ExecLogEvent, FileInfo } from '@gui-bridge/shared';
import { Button, Disclosure, Icon, LogBox, iconForText } from '../../ui/index.js';
import { sizeSummary } from './resultSizes.js';
import { t as translateNow, useT } from '../../../i18n/index.js';
import './ResultScreen.css';

interface Props {
  jobTitle?: string;
  outputFiles: string[];
  outputDir: string;
  logs: ExecLogEvent[];
  /** Files the person chose as inputs, for the before/after size line. */
  inputFiles?: string[];
  onRunAgain: () => void;
  onDone: () => void;
}

/** Path helpers that work for both / and \ separators. */
function baseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

function fileUrl(p: string): string {
  const normalized = p.replace(/\\/g, '/');
  return encodeURI(`file://${normalized.startsWith('/') ? '' : '/'}${normalized}`).replace(/#/g, '%23');
}

function parentFolder(filePath: string): string {
  const end = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (end === -1) return '';
  const folder = filePath.slice(0, end);
  return folder === '' || /^[a-z]:$/i.test(folder) ? filePath.slice(0, end + 1) : folder;
}

function savedLabel(outputDir: string): string {
  const name = baseName(outputDir);
  return translateNow('setup.result.savedTo', { folder: name === 'Desktop' ? translateNow('setup.result.desktop') : name });
}

export function ResultScreen({ jobTitle, outputFiles, outputDir, logs, inputFiles, onRunAgain, onDone }: Props) {
  const t = useT();
  const [infos, setInfos] = useState<Record<string, FileInfo>>({});
  const [inputSizes, setInputSizes] = useState<number[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    for (const filePath of outputFiles) {
      void window.electronAPI.files.getInfo({ filePath }).then((res) => {
        if (!cancelled && res.ok && res.info) setInfos((prev) => ({ ...prev, [filePath]: res.info! }));
      }).catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [outputFiles]);

  const inputKey = (inputFiles ?? []).join('\n');
  useEffect(() => {
    let cancelled = false;
    setInputSizes(null);
    if (inputKey === '') return;
    void Promise.all(inputKey.split('\n').map((filePath) => window.electronAPI.files.getInfo({ filePath })
      .then((res) => (res.ok && res.info ? res.info.size : null)).catch(() => null)))
      .then((sizes) => { if (!cancelled && sizes.every((n): n is number => n !== null)) setInputSizes(sizes); });
    return () => { cancelled = true; };
  }, [inputKey]);

  const outputSizes = outputFiles.length > 0 && outputFiles.every((f) => infos[f]) ? outputFiles.map((f) => infos[f].size) : null;
  const summary = inputFiles && inputFiles.length > 0 ? sizeSummary(inputSizes, outputSizes) : null;

  const open = (p: string) => void window.electronAPI.files.open(p);
  const reveal = (p: string) => void window.electronAPI.files.showInFinder(p);
  const outputFolders = [...new Set(outputFiles.map((filePath) => parentFolder(filePath) || outputDir))];
  const folder = outputFolders.length === 1 ? outputFolders[0] : '';
  const folderLabel = folder ? savedLabel(folder) : t('jobs.result.multipleFolders');

  function renderBig(filePath: string) {
    const info = infos[filePath];
    const name = baseName(filePath);
    return (
      <div className="ui-card rs-big">
        <div className="rs-preview">
          {info?.previewable && info.type === 'image'
            ? <img src={fileUrl(filePath)} alt={name} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
            : <Icon name={info?.type === 'video' ? 'video' : info?.type === 'audio' ? 'audio' : iconForText(name)} size={48} />}
        </div>
        <div>
          <div className="rs-name">{name}</div>
          <div className="ui-small ui-muted">
            {[info?.sizeLabel, folderLabel].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="ui-row">
          <Button variant="primary" icon="external" onClick={() => open(filePath)}>{t('setup.open')}</Button>
          <Button variant="secondary" icon="folder" onClick={() => reveal(filePath)}>{t('setup.result.showInFinder')}</Button>
        </div>
      </div>
    );
  }

  function renderRow(filePath: string) {
    const info = infos[filePath];
    const name = baseName(filePath);
    return (
      <div key={filePath} className="ui-card rs-row">
        <div className="rs-thumb">
          {info?.previewable && info.type === 'image'
            ? <img src={fileUrl(filePath)} alt="" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
            : <Icon name={iconForText(name)} size={20} />}
        </div>
        <div className="rs-grow">
          <div className="rs-name" title={filePath}>{name}</div>
          <div className="ui-small ui-muted">
            {[info?.sizeLabel, !folder && parentFolder(filePath) ? savedLabel(parentFolder(filePath)) : ''].filter(Boolean).join(' · ')}
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={() => open(filePath)}>{t('setup.open')}</Button>
        <Button variant="ghost" size="sm" onClick={() => reveal(filePath)}>{t('setup.result.showInFinder')}</Button>
      </div>
    );
  }

  return (
    <div className="ui-page ui-page--narrow">
      <div className="rs-head" role="status">
        <span className="rs-check"><Icon name="check" size={20} /></span>
        <h1 className="ui-h1">{jobTitle ? t('setup.result.jobDone', { job: jobTitle }) : t('setup.result.done')}</h1>
      </div>

      {summary && <p className="rs-summary" role="status">{summary}</p>}

      {outputFiles.length === 0 && <p className="ui-lead">{t('jobs.result.noFiles')}</p>}
      {outputFiles.length === 1 && renderBig(outputFiles[0])}
      {outputFiles.length > 1 && (
        <div className="ui-stack">
          <div className="ui-row">
            <span className="ui-small ui-muted rs-grow">{t('setup.result.fileCount', { count: outputFiles.length })} · {folderLabel}</span>
            {folder && <Button variant="primary" icon="folder" onClick={() => reveal(folder)}>{t('setup.result.showInFinder')}</Button>}
          </div>
          {outputFiles.map(renderRow)}
        </div>
      )}

      <div className="rs-footer">
        <Button variant="secondary" onClick={onRunAgain}>{t('setup.result.again')}</Button>
        <Button variant="ghost" onClick={onDone}>{t('setup.result.done')}</Button>
      </div>

      {logs.length > 0 && (
        <Disclosure label={t('setup.details')}>
          <LogBox lines={logs.map((l) => l.line)} />
        </Disclosure>
      )}
    </div>
  );
}
