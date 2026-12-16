// What a setting's field takes, in words (_plans/claude-api-key-per-use.md, 1.2): a string_list
// that takes only some values says which.

import type { SettingDescriptor } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { defaultHint } from './settingsModel';

function list(over: Partial<SettingDescriptor>): SettingDescriptor {
  return {
    key: 'harnesses.claudeCode.apiKeyFor',
    owner: 'harnesses',
    kind: 'string_list',
    description: 'Which uses run on the key.',
    default: ['work_items', 'intake'],
    min: null,
    max: null,
    maxLength: null,
    maxItems: null,
    options: null,
    scopes: ['global'],
    effect: 'live',
    env: null,
    envOnly: false,
    formerly: [],
    ...over,
  };
}

describe('defaultHint', () => {
  it('names the values a string_list with options takes', () => {
    expect(defaultHint(list({ options: ['work_items', 'intake', 'cr_work', 'judges'] }))).toBe(
      'Default: work_items, intake. One per line, from: work_items, intake, cr_work, judges.',
    );
  });

  it('says nothing more for a free list', () => {
    expect(defaultHint(list({ default: [], maxItems: 10 }))).toMatch(
      / One per line, at most 10\.$/,
    );
  });
});
