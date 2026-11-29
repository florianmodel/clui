import { useEffect, useMemo, useState } from 'react';
import type { FileContext, FileEditableField } from '@gui-bridge/shared';

export function fieldValue<T>(fields: FileEditableField[], id: FileEditableField['id'], fallback: T): T {
  const field = fields.find((item) => item.id === id);
  return (field?.value as T | undefined) ?? fallback;
}

export function normalizeTags(tags: string[]): string[] {
  return Array.from(new Set(tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0)));
}

/** Editable Finder details held as a draft until saved or discarded. */
export function useFileDraft(context: FileContext | null) {
  const [tags, setTags] = useState<string[]>([]);
  const [locked, setLocked] = useState(false);
  const [hideExtension, setHideExtension] = useState(false);

  function reset() {
    if (!context) return;
    setTags(fieldValue(context.editableFields, 'tags', []));
    setLocked(fieldValue(context.editableFields, 'locked', false));
    setHideExtension(fieldValue(context.editableFields, 'hideExtension', false));
  }

  useEffect(reset, [context]);

  const dirty = useMemo(() => {
    if (!context) return false;
    return JSON.stringify(normalizeTags(tags)) !== JSON.stringify(normalizeTags(fieldValue(context.editableFields, 'tags', [])))
      || locked !== fieldValue(context.editableFields, 'locked', false)
      || hideExtension !== fieldValue(context.editableFields, 'hideExtension', false);
  }, [context, tags, locked, hideExtension]);

  return { tags, setTags, locked, setLocked, hideExtension, setHideExtension, dirty, reset };
}

export type FileDraft = ReturnType<typeof useFileDraft>;
