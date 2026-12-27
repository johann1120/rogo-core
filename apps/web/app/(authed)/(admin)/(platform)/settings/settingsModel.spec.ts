// What a setting's field takes, in words (_plans/claude-api-key-per-use.md, 1.2): a string_list
// that takes only some values says which.

import type { SettingDescriptor } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { defaultHint, effectHint, parseFieldText, valueText } from './settingsModel';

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

describe('a switch', () => {
  const evidence = list({
    key: 'review-and-ship.detailedDesignReview.independentEvidence',
    owner: 'review-and-ship',
    kind: 'boolean',
    default: false,
    scopes: ['global', 'customer', 'repository'],
    effect: 'change_request',
  });

  it('reads on and off, and nothing else', () => {
    expect(parseFieldText(evidence, 'true')).toEqual({ ok: true, value: true });
    expect(parseFieldText(evidence, ' false ')).toEqual({ ok: true, value: false });
    expect(parseFieldText(evidence, 'on')).toEqual({ ok: false, problem: 'True or false.' });
  });

  it('says its default and that a change reaches new change requests', () => {
    expect(defaultHint(evidence)).toBe('Default: false. True or false.');
    expect(valueText(true)).toBe('true');
    expect(effectHint(evidence.effect)).toBe('Applies to change requests started after you save.');
  });
});
