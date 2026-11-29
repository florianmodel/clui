import { describe, expect, it } from 'vitest';
import { creationTitle } from '../CreationTitle.js';

describe('creationTitle', () => {
  it('prefers the page title', () => {
    expect(creationTitle('<html><title> Confetti button </title></html>', 'I’ll make something')).toBe('Confetti button');
  });
  it('strips the leading phrase and trims at a word boundary', () => {
    const t = creationTitle('', 'I’ll make a local HTML page with a button labeled “Confetti” that launches a colourful burst');
    expect(t.length).toBeLessThanOrEqual(48);
    expect(t).toMatch(/^[A-Z]/);
    expect(t).not.toMatch(/^I/);
    expect(t).not.toMatch(/[\s.,;:!?“”"]$/);
  });
  it('handles will/create phrasing and falls back', () => {
    expect(creationTitle('', 'I will create a timer for cooking.')).toBe('Timer for cooking');
    expect(creationTitle('', '')).toBe('Untitled');
  });
  it('decodes common HTML entities, named and numeric', () => {
    expect(creationTitle('<title>Tom &amp; Jerry &lt;3 &quot;x&quot; &#39;y&#39; &apos;z&apos;</title>', '')).toBe('Tom & Jerry <3 "x" \'y\' \'z');
    expect(creationTitle('<title>Caf&#233; &#x1F600; &#xE9;</title>', '')).toBe('Café 😀 é');
  });
  it('does not decode unknown or invalid entities into something else', () => {
    expect(creationTitle('<title>A &bogus; B &#0; C</title>', '')).toBe('A &bogus; B C');
  });
  it('strips control and bidi characters, including ones made by entities', () => {
    expect(creationTitle('<title>Plan\u202Egnp.exe\u2066 &#8238;ok&#x200E;</title>', '')).toBe('Plangnp.exe ok');
    expect(creationTitle('<title>A\u0007B\u007FC &#7;D</title>', '')).toBe('A B C D');
  });
});
