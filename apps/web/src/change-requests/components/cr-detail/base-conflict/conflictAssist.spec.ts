// The merge conflict as a form for the assistant (_plans/merge-conflict-with-main.md 4.5): one text
// field per text conflict keyed by its id, the drafts as the person sees them — their own, else
// Claude's suggestion — with the conflict open beside, and an accepted value back as a draft.

import { FORM_MAX_FIELDS, formDescriptorSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { conflictView, withItem } from './__fixtures__/conflict';
import {
  assistable,
  conflictApply,
  conflictDescriptor,
  conflictState,
  draftOf,
  suggestionText,
} from './conflictAssist';

const WHY = ['Keeps both.'];

describe('conflictAssist', () => {
  it('describes one text field per text conflict, by its id; a whole-file conflict has none', () => {
    const descriptor = conflictDescriptor(conflictView());
    expect(formDescriptorSchema.safeParse(descriptor).success).toBe(true);
    expect(descriptor.version).toBe(1);
    expect(descriptor.purpose).toContain('between develop (left) and this change request (right)');
    expect(descriptor.fields).toEqual([
      {
        key: 'c1',
        label: 'c1 — apps/web/src/components/TenantSwitcher.tsx, line 12',
        kind: 'text',
        maxLength: 40_000,
      },
      {
        key: 'c2',
        label: 'c2 — apps/web/src/components/TenantSwitcher.tsx, line 40',
        kind: 'text',
        maxLength: 40_000,
      },
    ]);
  });

  it('holds no more fields than a form takes', () => {
    const base = conflictView();
    const [first] = base.items;
    if (first === undefined) throw new Error('no item');
    const many = {
      ...base,
      items: Array.from({ length: FORM_MAX_FIELDS + 5 }, (_, i) => ({
        ...first,
        id: `item-${String(i)}`,
        key: `c${String(i + 1)}`,
        ordinal: i,
      })),
    };
    expect(assistable(many)).toHaveLength(FORM_MAX_FIELDS);
    expect(formDescriptorSchema.safeParse(conflictDescriptor(many)).success).toBe(true);
  });

  it('reads Claude’s suggestion as text: its merged text, or the side it chose', () => {
    const view = withItem(
      withItem(conflictView(), 'c1', { proposal: { choice: 'merged', text: 'both\n', why: WHY } }),
      'c2',
      { proposal: { choice: 'left', text: null, why: WHY } },
    );
    const [c1, c2, c3] = view.items;
    if (c1 === undefined || c2 === undefined || c3 === undefined) throw new Error('no items');
    expect(suggestionText(c1)).toBe('both\n');
    expect(suggestionText(c2)).toBe("develop's line 2\n");
    expect(suggestionText(c3)).toBeNull();
  });

  it('the state: each draft as the person sees it, the conflict they have open', () => {
    const view = withItem(conflictView(), 'c1', {
      proposal: { choice: 'merged', text: 'both\n', why: WHY },
    });
    const drafts = new Map([['c2', 'mine\n']]);
    expect(conflictState(view, drafts, 'c2')).toEqual({
      c1: 'both\n',
      c2: 'mine\n',
      selected: 'c2',
    });
    expect(conflictState(conflictView(), new Map(), null)).toEqual({
      c1: null,
      c2: null,
      selected: null,
    });
    const [c1] = view.items;
    if (c1 === undefined) throw new Error('no item');
    expect(draftOf(c1, new Map([['c1', 'edited\n']]))).toBe('edited\n');
  });

  it('an accepted value is that conflict’s draft', () => {
    expect([...conflictApply({ c1: 'merged by Claude\n', c2: null })]).toEqual([
      ['c1', 'merged by Claude\n'],
      ['c2', ''],
    ]);
  });
});
