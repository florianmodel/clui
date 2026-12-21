import { BrowserWindow } from 'electron';

/**
 * The consent prompt for runs, shown as a sheet on the CLUI window.
 *
 * It replaces the system alert so the plain-language summary can lead and
 * the full command and paths can sit under "Details". It keeps the alert's
 * guarantees:
 *   - main-owned: the renderer only supplies a run request; the sheet's
 *     content is built here from main-resolved values and HTML-escaped;
 *   - inert: scripts are disabled and a CSP forbids every load, so nothing
 *     in the (untrusted) job name, command or paths can execute;
 *   - fixed answers: the buttons are plain form submits to two fixed URLs
 *     that never load; the answer is read from the intercepted navigation;
 *   - safe default: Cancel has focus, Escape and closing the sheet cancel.
 */

export interface ConsentContent {
  title: string;
  message: string;
  detail: string;
  /** Button labels, primary first. Index = response, like dialog.showMessageBox. */
  buttons: string[];
  cancelId: number;
  warning?: boolean;
}

const ANSWER_ORIGIN = 'https://consent.invalid';
const WIDTH = 460;
const MIN_HEIGHT = 180;
const MAX_HEIGHT = 560;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function renderConsentHtml(content: ConsentContent): string {
  const primary = 0;
  const cancel = content.cancelId;
  // A first plain sentence ("It will run with your user permissions …:")
  // reads as prose; the command and paths after it stay monospaced.
  const split = content.detail.indexOf('\n\n');
  const intro = split > 0 && !content.detail.slice(0, split).includes('\n') ? content.detail.slice(0, split) : '';
  const technical = intro ? content.detail.slice(split + 2) : content.detail;
  const button = (index: number, cls: string, autofocus: boolean) => `
      <form action="${ANSWER_ORIGIN}/${index}" method="get">
        <button type="submit" class="${cls}"${autofocus ? ' autofocus' : ''}>${escapeHtml(content.buttons[index] ?? '')}</button>
      </form>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(content.title)}</title>
<style>
  :root { color-scheme: light dark; --bg: #f4f4f5; --surface: #fff; --text: #111213; --muted: rgba(0,0,0,.62);
          --border: rgba(0,0,0,.12); --primary: #111213; --primary-text: #fff; --code: #eeeeef; --focus: rgba(0,0,0,.85); }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #1a1b1e; --surface: #232528; --text: #ececed; --muted: rgba(255,255,255,.6);
            --border: rgba(255,255,255,.12); --primary: #ececed; --primary-text: #111213; --code: #111213; --focus: rgba(255,255,255,.85); }
  }
  * { box-sizing: border-box; margin: 0; }
  html, body { background: var(--bg); color: var(--text); font: 14px/1.5 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
               -webkit-font-smoothing: antialiased; -webkit-user-select: none; user-select: none; }
  body { padding: 22px 24px 18px; display: flex; flex-direction: column; gap: 12px; }
  h1 { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  .warn h1::before { content: "⚠︎ "; }
  p { color: var(--text); overflow-wrap: anywhere; }
  details { border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
  summary { cursor: pointer; padding: 8px 12px; color: var(--muted); font-size: 13px; list-style-position: inside; }
  summary:focus-visible, button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .intro { margin: 0 12px 8px; color: var(--muted); font-size: 13px; }
  pre { margin: 0 12px 12px; padding: 10px 12px; max-height: 260px; overflow: auto; background: var(--code); border-radius: 8px;
        font: 12px/1.5 'SF Mono', Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; -webkit-user-select: text; user-select: text; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 6px; }
  button { font: inherit; font-weight: 600; min-width: 96px; height: 34px; padding: 0 16px; border-radius: 8px; cursor: pointer;
           border: 1px solid var(--border); background: var(--surface); color: var(--text); }
  button.primary { background: var(--primary); color: var(--primary-text); border-color: var(--primary); }
</style>
</head>
<body class="${content.warning ? 'warn' : ''}">
  <h1>${escapeHtml(content.title)}</h1>
  <p>${escapeHtml(content.message)}</p>
  <details>
    <summary>Details</summary>
    ${intro ? `<p class="intro">${escapeHtml(intro)}</p>` : ''}
    <pre>${escapeHtml(technical)}</pre>
  </details>
  <div class="actions">${button(cancel, '', true)}${button(primary, 'primary', false)}
  </div>
</body>
</html>`;
}

/** Map a navigation the sheet attempted to a button index, or null. */
export function answerFromUrl(url: string, buttonCount: number): number | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.origin !== ANSWER_ORIGIN) return null;
  const match = /^\/(\d)$/.exec(parsed.pathname);
  if (!match) return null;
  const index = Number(match[1]);
  return index < buttonCount ? index : null;
}

export function showConsentSheet(parent: BrowserWindow, content: ConsentContent, signal?: AbortSignal): Promise<{ response: number }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sheet = new BrowserWindow({
      parent, modal: true, show: false,
      width: WIDTH, height: 240, useContentSize: true,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      title: content.title,
      backgroundColor: '#1a1b1e',
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        javascript: false, webviewTag: false, spellcheck: false, devTools: false,
        enablePreferredSizeMode: true,
        // Its own in-memory session, so nothing here touches the app's session.
        partition: 'consent-sheet',
      },
    });
    const contents = sheet.webContents;

    const cancel = () => finish(content.cancelId);
    const finish = (response: number) => {
      if (settled) return;
      signal?.removeEventListener('abort', cancel);
      settled = true;
      resolve({ response });
      if (!sheet.isDestroyed()) sheet.close();
    };

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) return cancel();
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    const onNavigate = (event: Electron.Event, url: string) => {
      event.preventDefault();
      const answer = answerFromUrl(url, content.buttons.length);
      if (answer !== null) finish(answer);
    };
    contents.on('will-navigate', onNavigate);
    contents.on('will-redirect', onNavigate);
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); finish(content.cancelId); }
    });
    contents.on('preferred-size-changed', (_event, size) => {
      if (sheet.isDestroyed()) return;
      sheet.setContentSize(WIDTH, Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(size.height))));
    });
    contents.once('did-finish-load', () => { if (!sheet.isDestroyed()) sheet.show(); });
    contents.on('render-process-gone', () => finish(content.cancelId));
    sheet.on('closed', () => finish(content.cancelId));

    const html = renderConsentHtml(content);
    sheet.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch((error: unknown) => {
      if (settled) return;
      signal?.removeEventListener('abort', cancel);
      settled = true;
      if (!sheet.isDestroyed()) sheet.destroy();
      reject(error instanceof Error ? error : new Error('The confirmation could not be shown.'));
    });
  });
}
