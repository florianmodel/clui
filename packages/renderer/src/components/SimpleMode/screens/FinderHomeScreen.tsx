import { useEffect, useMemo, useState } from 'react';
import type { RecentFolder, RecentFile } from '@gui-bridge/shared';
import { BackButton, Button, Icon, Notice, iconForText } from '../../ui/index.js';
import type { IconName } from '../../ui/index.js';
import { useT } from '../../../i18n/index.js';
import './Finder.css';

interface Props {
  onOpenFolder: (folderPath: string) => void;
  onOpenFile: (filePath: string) => void;
  onBack: () => void;
}

interface RecentItem {
  key: string;
  path: string;
  name: string;
  summary: string;
  icon: IconName;
  isFolder: boolean;
  lastOpenedAt: string;
}

function toItems(folders: RecentFolder[], files: RecentFile[]): RecentItem[] {
  const items: RecentItem[] = [
    ...folders.map((f): RecentItem => ({
      key: `d:${f.folderPath}`, path: f.folderPath, name: f.folderName, summary: f.summary,
      icon: 'folder', isFolder: true, lastOpenedAt: f.lastOpenedAt,
    })),
    ...files.map((f): RecentItem => ({
      key: `f:${f.filePath}`, path: f.filePath, name: f.fileName, summary: f.summary,
      icon: iconForText(f.fileName), isFolder: false, lastOpenedAt: f.lastOpenedAt,
    })),
  ];
  return items.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
}

export function FinderHomeScreen({ onOpenFolder, onOpenFile, onBack }: Props) {
  const t = useT();
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [files, setFiles] = useState<RecentFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [f, g] = await Promise.all([
          window.electronAPI.folder.listRecents(),
          window.electronAPI.files.listRecents(),
        ]);
        if (!alive) return;
        setFolders(f.recents);
        setFiles(g.recents);
      } catch {
        if (alive) setError(t('jobs.finder.recentsFailed'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [t]);

  const items = useMemo(() => toItems(folders, files), [folders, files]);

  async function pick(kind: 'file' | 'folder') {
    try {
      const result = await window.electronAPI.files.pick({
        title: kind === 'file' ? t('jobs.finder.pickFileTitle') : t('jobs.finder.pickFolderTitle'),
        properties: [kind === 'file' ? 'openFile' : 'openDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return;
      if (kind === 'file') onOpenFile(result.filePaths[0]);
      else onOpenFolder(result.filePaths[0]);
    } catch {
      setError(t('jobs.finder.pickerFailed'));
    }
  }

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} label={t('jobs.finder.home')} />
      <div className="ui-stack" style={{ gap: 8 }}>
        <h1 className="ui-h1">{t('jobs.finder.title')}</h1>
        <p className="ui-lead">{t('jobs.finder.lead')}</p>
      </div>

      <div className="finder-pick">
        <Button icon="file" onClick={() => void pick('file')}>{t('jobs.finder.chooseFile')}</Button>
        <Button icon="folder" onClick={() => void pick('folder')}>{t('jobs.finder.chooseFolder')}</Button>
      </div>

      {error && <Notice tone="danger">{error}</Notice>}

      <section className="ui-stack" aria-labelledby="finder-recent">
        <h2 id="finder-recent" className="ui-label">{t('jobs.recent')}</h2>
        {loading ? (
          <div className="ui-row ui-muted ui-small" role="status"><span className="ui-spinner" aria-hidden /> {t('jobs.finder.loading')}</div>
        ) : items.length === 0 ? (
          <p className="ui-muted ui-small">{t('jobs.finder.empty')}</p>
        ) : (
          <div className="ui-stack" style={{ gap: 8 }}>
            {items.map((item) => (
              <button
                key={item.key}
                type="button"
                className="ui-card ui-card--interactive"
                title={item.path}
                onClick={() => (item.isFolder ? onOpenFolder(item.path) : onOpenFile(item.path))}
              >
                <Icon name={item.icon} size={20} />
                <span className="finder-recent__text">
                  <span className="finder-recent__name">{item.name}</span>
                  {item.summary && <span className="ui-muted ui-small finder-recent__line">{item.summary}</span>}
                  <span className="ui-muted finder-recent__path"><bdi>{item.path}</bdi></span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
