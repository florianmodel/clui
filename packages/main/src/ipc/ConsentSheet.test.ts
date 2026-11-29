import { describe, expect, it } from 'vitest';
import { answerFromUrl, renderConsentHtml } from './ConsentSheet.js';

const content = {
  title: 'Convert video?',
  message: 'CLUI will read clip.mp4 and save the result to Desktop.',
  detail: 'ffmpeg -i /input/clip.mp4 /output/out.mp4',
  buttons: ['Continue', 'Cancel'],
  cancelId: 1,
};

describe('consent sheet', () => {
  it('escapes every untrusted string and loads nothing', () => {
    const html = renderConsentHtml({
      ...content,
      title: '<img src=x onerror=alert(1)>?',
      message: '"><script>alert(1)</script>',
      detail: '</pre><form action="https://evil.example/0"><button>Cancel</button></form>',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('action="https://evil.example');
    expect(html).toContain('&lt;/pre&gt;&lt;form action=&quot;https://evil.example/0&quot;&gt;');
    expect(html).toContain("default-src 'none'");
  });

  it('shows the full command under Details and focuses Cancel', () => {
    const html = renderConsentHtml(content);
    expect(html).toContain('<summary>Details</summary>');
    expect(html).toContain('ffmpeg -i /input/clip.mp4 /output/out.mp4');
    expect(html).toMatch(/consent\.invalid\/1" method="get">\s*<button type="submit" class="" autofocus>Cancel/);
    expect(html).toMatch(/consent\.invalid\/0" method="get">\s*<button type="submit" class="primary">Continue/);
  });

  it('accepts only its own fixed answer URLs', () => {
    expect(answerFromUrl('https://consent.invalid/0?', 2)).toBe(0);
    expect(answerFromUrl('https://consent.invalid/1', 2)).toBe(1);
    expect(answerFromUrl('https://consent.invalid/2', 2)).toBeNull();
    expect(answerFromUrl('https://consent.invalid.evil.example/0', 2)).toBeNull();
    expect(answerFromUrl('https://evil.example/0', 2)).toBeNull();
    expect(answerFromUrl('https://consent.invalid/00', 2)).toBeNull();
    expect(answerFromUrl('not a url', 2)).toBeNull();
  });
});
