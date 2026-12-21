import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, shell: {}, WebContentsView: class {} }));

import { isAllowedPageRequest } from '../CreationView.js';

const PAGE = 'file:///Users/me/Library/Application%20Support/CLUI/creations/4249ea89-5555-464d-b56f-bd2fe19e8162/index.html';

describe('isAllowedPageRequest (made page shown in CLUI)', () => {
  it('lets the page load itself, inline data and its own blobs', () => {
    expect(isAllowedPageRequest(PAGE, PAGE)).toBe(true);
    expect(isAllowedPageRequest(`${PAGE}#results`, PAGE)).toBe(true);
    expect(isAllowedPageRequest('data:image/png;base64,AAAA', PAGE)).toBe(true);
    expect(isAllowedPageRequest('blob:file:///0b1c', PAGE)).toBe(true);
  });

  it('cancels the network, other local files and look-alike paths', () => {
    for (const url of [
      'https://example.com/collect?d=1',
      'http://127.0.0.1:8080/',
      'ws://127.0.0.1:9333/devtools',
      'file:///etc/passwd',
      'file:///Users/me/Library/Application%20Support/CLUI/config.json',
      PAGE.replace('index.html', 'other.html'),
      `${PAGE}?x=1`,
      `${PAGE}/../../secret.key`,
      'chrome://settings',
      'javascript:alert(1)',
    ]) {
      expect(isAllowedPageRequest(url, PAGE), url).toBe(false);
    }
  });
});
