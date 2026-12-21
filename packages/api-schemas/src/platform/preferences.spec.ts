import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  PREFERENCE_KEYS,
  preferenceKeySchema,
  preferenceValueAfter,
} from './preferences.js';

describe('delivery.list preference', () => {
  it('defaults to Status grouping with Done folded in every grouping', () => {
    expect(DEFAULT_PREFERENCES['delivery.list']).toEqual({
      groupBy: 'status',
      folded: { status: ['done'], area: ['done'], work_item: ['done'], project: ['done'] },
    });
    expect(preferenceKeySchema.parse('delivery.list')).toBe('delivery.list');
  });
  it('fills what a stored value leaves out, and keeps an unfolded Done', () => {
    expect(PREFERENCE_KEYS['delivery.list'].parse({ groupBy: 'area' })).toEqual({
      groupBy: 'area',
      folded: { status: ['done'], area: ['done'], work_item: ['done'], project: ['done'] },
    });
    expect(
      PREFERENCE_KEYS['delivery.list'].parse({ folded: { status: [], area: ['done', 'x'] } }),
    ).toEqual({
      groupBy: 'status',
      folded: { status: [], area: ['done', 'x'], work_item: ['done'], project: ['done'] },
    });
  });
  it('refuses an unknown grouping', () => {
    expect(PREFERENCE_KEYS['delivery.list'].safeParse({ groupBy: 'repository' }).success).toBe(
      false,
    );
  });
  it('replaces the prior value on write', () => {
    const next = {
      groupBy: 'work_item' as const,
      folded: { status: [], area: [], work_item: [], project: [] },
    };
    expect(
      preferenceValueAfter('delivery.list', DEFAULT_PREFERENCES['delivery.list'], next),
    ).toEqual(next);
  });
});
