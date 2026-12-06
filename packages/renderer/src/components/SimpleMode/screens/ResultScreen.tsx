import { useState, useEffect } from 'react';
import type { ExecLogEvent, FileInfo } from '@gui-bridge/shared';
import { Button, Disclosure, Icon, LogBox, iconForText } from '../../ui/index.js';
import { sizeSummary } from './resultSizes.js';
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

function savedLabel(outputDir: string): string {
  const name = baseName(outputDir);
  return name === 'Desktop' ? 'Saved to Desktop' : `Saved to ${name}`;
}

export function ResultScreen({ jobTitle, outputFiles, outputDir, logs, inputFiles, onRunAgain, onDone }: Props) {
  const [infos, setInfos] = useState<Record<string, FileInfo>>({});
  const [inputSizes, setInputSizes] = useState<number[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    for (const filePath of outputFiles) {
      void window.electronAPI.files.getInfo({ filePath }).then((res) => {
        if (!cancelled && res.ok && res.info) setInfos((prev) => ({ ...prev, [filePath]: res.info! }));
      });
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
  const folderName = outputDir ? baseName(outputDir) : 'your Desktop';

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
            {[info?.sizeLabel, savedLabel(outputDir)].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="ui-row">
          <Button variant="primary" icon="external" onClick={() => open(filePath)}>Open</Button>
          <Button variant="secondary" icon="folder" onClick={() => reveal(filePath)}>Show in Finder</Button>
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
          {info && <div className="ui-small ui-muted">{info.sizeLabel}</div>}
        </div>
        <Button variant="secondary" size="sm" onClick={() => open(filePath)}>Open</Button>
        <Button variant="ghost" size="sm" onClick={() => reveal(filePath)}>Show in Finder</Button>
      </div>
    );
  }

  return (
    <div className="ui-page ui-page--narrow">
      <div className="rs-head" role="status">
        <span className="rs-check"><Icon name="check" size={20} /></span>
        <h1 className="ui-h1">{jobTitle ? `${jobTitle} is done` : 'Done'}</h1>
      </div>

      {summary && <p className="rs-summary" role="status">{summary}</p>}

      {outputFiles.length === 0 && (
        <div className="ui-stack">
          <p className="ui-lead">The result is in {folderName}.</p>
          {outputDir && <div><Button variant="secondary" icon="folder" onClick={() => reveal(outputDir)}>Show folder</Button></div>}
        </div>
      )}
      {outputFiles.length === 1 && renderBig(outputFiles[0])}
      {outputFiles.length > 1 && (
        <div className="ui-stack">
          <div className="ui-row">
            <span className="ui-small ui-muted rs-grow">{outputFiles.length} files · {savedLabel(outputDir)}</span>
            <Button variant="primary" icon="folder" onClick={() => reveal(outputDir || outputFiles[0])}>Show in Finder</Button>
          </div>
          {outputFiles.map(renderRow)}
        </div>
      )}

      <div className="rs-footer">
        <Button variant="secondary" onClick={onRunAgain}>Do it again</Button>
        <Button variant="ghost" onClick={onDone}>Done</Button>
      </div>

      {logs.length > 0 && (
        <Disclosure label="Details">
          <LogBox lines={logs.map((l) => l.line)} />
        </Disclosure>
      )}
    </div>
  );
}
