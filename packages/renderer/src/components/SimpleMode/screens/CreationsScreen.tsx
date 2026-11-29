import { useCallback, useEffect, useState } from 'react';
import type { Creation } from '@gui-bridge/shared';

interface Props {
  onAskForSomething: () => void;
}

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || date.getTime() === 0) return '';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Everything CLUI has made for the person, newest first. */
export function CreationsScreen({ onAskForSomething }: Props) {
  const [items, setItems] = useState<Creation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setItems(await window.electronAPI.creations.list());
    } catch {
      setItems([]);
      setError('Your things could not be loaded.');
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function run(action: Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    const result = await action.catch(() => ({ ok: false, error: 'That did not work.' }));
    if (!result.ok) setError(result.error ?? 'That did not work.');
    return result.ok;
  }

  async function remove(item: Creation) {
    const answer = await window.electronAPI.dialog.confirm({
      title: 'Remove',
      message: `Move “${item.title}” to the Trash?`,
      confirmLabel: 'Move to Trash',
    });
    if (!answer.confirmed) return;
    await run(window.electronAPI.creations.remove({ id: item.id }));
    await refresh();
  }

  return (
    <div style={styles.root}>
      <h1 style={styles.title}>Made for you</h1>
      <p style={styles.subtitle}>Everything I’ve made for you is kept here.</p>

      {error && <div style={styles.error} role="alert">{error}</div>}

      {items !== null && items.length === 0 && (
        <div style={styles.empty}>
          <p style={styles.emptyText}>Nothing here yet. Ask for something and it will show up here.</p>
          <button type="button" style={styles.primaryBtn} onClick={onAskForSomething}>Ask for something</button>
        </div>
      )}

      <ul style={styles.list}>
        {(items ?? []).map((item) => (
          <li key={item.id} style={styles.item}>
            <div style={styles.itemText}>
              <div style={styles.itemTitle}>{item.title}</div>
              <div style={styles.itemDate}>{when(item.createdAt)}</div>
            </div>
            <div style={styles.actions}>
              <button type="button" style={styles.primaryBtn} onClick={() => void run(window.electronAPI.creations.open({ id: item.id }))}>Open</button>
              <button type="button" style={styles.secondaryBtn} onClick={() => void run(window.electronAPI.creations.showInFolder({ id: item.id }))}>Show file</button>
              <button type="button" style={styles.secondaryBtn} onClick={() => void remove(item)}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { flex: 1, width: '100%', maxWidth: 720, margin: '0 auto', padding: '40px 24px', boxSizing: 'border-box' },
  title: { fontSize: 24, fontWeight: 700, color: 'var(--text)', margin: 0 },
  subtitle: { fontSize: 14, color: 'var(--text-muted)', margin: '6px 0 24px' },
  error: { fontSize: 13, color: 'var(--red)', marginBottom: 16 },
  empty: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 },
  emptyText: { fontSize: 14, color: 'var(--text-muted)', margin: 0 },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 },
  item: {
    display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', padding: 16, borderRadius: 14,
    background: 'var(--surface)', border: '1px solid var(--border)',
  },
  itemText: { flex: 1, minWidth: 200 },
  itemTitle: { fontSize: 15, fontWeight: 600, color: 'var(--text)' },
  itemDate: { fontSize: 12, color: 'var(--text-muted)', marginTop: 4 },
  actions: { display: 'flex', gap: 8, flexWrap: 'wrap' },
  primaryBtn: {
    padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--accent)',
    color: 'var(--bg)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  },
  secondaryBtn: {
    padding: '8px 16px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent',
    color: 'var(--text)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
  },
};
