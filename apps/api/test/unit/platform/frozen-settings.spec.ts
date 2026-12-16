// A change request's frozen value of a setting (_plans/settings-registry/settings-registry.md, 1.3,
// 1.9 and Phase 3): the snapshot's value when the declaration accepts it, the code default
// otherwise — no snapshot (started before the freeze), a missing key, a wrong type or a value out of
// bounds. A former key resolves; the current key wins over it.

import { describe, expect, it } from 'vitest';

import {
  type FrozenSettings,
  frozenValue,
} from '../../../src/platform/core/domain/settings/frozen.js';
import { defineSetting } from '../../../src/platform/core/domain/settings/setting.js';

const MAX_STEPS = defineSetting({
  key: 'planning.max-steps',
  owner: 'planning',
  kind: 'integer',
  description: 'spec',
  default: 20,
  min: 1,
  max: 50,
  scopes: ['global'],
  effect: 'change_request',
  formerly: ['planning.step-cap', 'planning-the-work.max-steps'],
});

const ENABLED = defineSetting({
  key: 'review-and-ship.enabled',
  owner: 'review-and-ship',
  kind: 'boolean',
  description: 'spec',
  default: true,
  scopes: ['global'],
  effect: 'change_request',
});

const ACTS = defineSetting({
  key: 'review-and-ship.acts',
  owner: 'review-and-ship',
  kind: 'string_list',
  description: 'spec',
  default: ['plan'],
  maxItems: 3,
  scopes: ['global'],
  effect: 'change_request',
});

describe('frozenValue', () => {
  it('answers the value the snapshot holds', () => {
    const frozen: FrozenSettings = {
      'planning.max-steps': 12,
      'review-and-ship.enabled': false,
      'review-and-ship.acts': ['plan', 'code'],
    };
    expect(frozenValue(frozen, MAX_STEPS)).toBe(12);
    expect(frozenValue(frozen, ENABLED)).toBe(false);
    expect(frozenValue(frozen, ACTS)).toEqual(['plan', 'code']);
  });

  it('answers the default when the snapshot does not hold the setting', () => {
    expect(frozenValue({ 'other.key': 3 }, MAX_STEPS)).toBe(20);
    expect(frozenValue({}, ENABLED)).toBe(true);
  });

  it('answers the default when the stored value is of the wrong type, never a coerced one', () => {
    expect(frozenValue({ 'planning.max-steps': '12' }, MAX_STEPS)).toBe(20);
    expect(frozenValue({ 'planning.max-steps': 12.5 }, MAX_STEPS)).toBe(20);
    expect(frozenValue({ 'review-and-ship.enabled': 0 }, ENABLED)).toBe(true);
    expect(frozenValue({ 'review-and-ship.acts': 'plan,code' }, ACTS)).toEqual(['plan']);
    expect(frozenValue({ 'planning.max-steps': null }, MAX_STEPS)).toBe(20);
  });

  it('answers the default when the stored value is out of bounds', () => {
    expect(frozenValue({ 'planning.max-steps': 0 }, MAX_STEPS)).toBe(20);
    expect(frozenValue({ 'planning.max-steps': 51 }, MAX_STEPS)).toBe(20);
    expect(frozenValue({ 'review-and-ship.acts': ['a', 'b', 'c', 'd'] }, ACTS)).toEqual(['plan']);
    // The bounds themselves are inside.
    expect(frozenValue({ 'planning.max-steps': 50 }, MAX_STEPS)).toBe(50);
  });

  it('answers the code default with no snapshot — never an override (started before the freeze)', () => {
    expect(frozenValue(null, MAX_STEPS)).toBe(20);
    expect(frozenValue(null, ENABLED)).toBe(true);
    expect(frozenValue(null, ACTS)).toEqual(['plan']);
  });

  it('resolves a value kept under a former key (a snapshot keeps its original key)', () => {
    expect(frozenValue({ 'planning.step-cap': 7 }, MAX_STEPS)).toBe(7);
    expect(frozenValue({ 'planning-the-work.max-steps': 9 }, MAX_STEPS)).toBe(9);
    // The first former key listed wins over a later one.
    expect(
      frozenValue({ 'planning-the-work.max-steps': 9, 'planning.step-cap': 7 }, MAX_STEPS),
    ).toBe(7);
    // A former key's value is checked like any other.
    expect(frozenValue({ 'planning.step-cap': 99 }, MAX_STEPS)).toBe(20);
  });

  it('lets the current key win over a former one', () => {
    expect(frozenValue({ 'planning.step-cap': 7, 'planning.max-steps': 12 }, MAX_STEPS)).toBe(12);
  });
});
