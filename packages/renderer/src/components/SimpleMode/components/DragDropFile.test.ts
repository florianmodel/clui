import { describe, expect, it } from 'vitest';
import { unlistedNote } from './DragDropFile.js';

describe('unlistedNote', () => {
  it('is quiet when every file is on the list or there is no list', () => {
    expect(unlistedNote(['/a/one.abc'], '.abc,.def')).toBeNull();
    expect(unlistedNote(['/a/one.xyz'], undefined)).toBeNull();
    expect(unlistedNote(['/a/one.xyz'], '.*')).toBeNull();
  });
  it('names the extension of a file outside the list', () => {
    expect(unlistedNote(['/a/one.XYZ'], '.abc')).toBe('This job may not handle .xyz files. CLUI will try.');
  });
  it('stays general with many or missing extensions', () => {
    expect(unlistedNote(['/a/readme'], '.abc')).toBe('This job may not handle some of these files. CLUI will try.');
  });
});
