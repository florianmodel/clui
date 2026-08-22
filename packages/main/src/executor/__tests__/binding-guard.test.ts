import { describe, expect, it } from 'vitest';
import type { InputBinding } from '@gui-bridge/shared';
import { assertSafeBindingIds } from '../binding-guard.js';

function binding(stepId: string): InputBinding {
  return {
    stepId,
    type: 'file_input',
    multiple: false,
    sourcePaths: ['/tmp/photo.jpg'],
    containerDir: `/input/${stepId}`,
    containerValue: `/input/${stepId}/photo.jpg`,
  };
}

describe('binding guard', () => {
  it('accepts conservative step ids', () => {
    expect(() => assertSafeBindingIds([binding('photos'), binding('Output-2')])).not.toThrow();
  });

  it('refuses ids that would escape the input tree', () => {
    expect(() => assertSafeBindingIds([binding('../../.ssh')])).toThrow(/blocked for safety/);
    expect(() => assertSafeBindingIds([binding('..')])).toThrow(/blocked for safety/);
  });

  it('refuses ids with path separators or shell metacharacters', () => {
    for (const bad of ['a/b', 'a;b', 'a b', '`x`', '$(y)', 'a\nb']) {
      expect(() => assertSafeBindingIds([binding(bad)])).toThrow(/blocked for safety/);
    }
  });
});
