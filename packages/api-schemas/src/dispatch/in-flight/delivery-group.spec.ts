import { describe, expect, it } from 'vitest';
import { deliveryGroupOf } from './delivery-group.js';

describe('deliveryGroupOf', () => {
  it.each([
    ['yours', 'needs_you'],
    ['stuck', 'needs_you'],
    ['moving', 'running'],
    ['held', 'running'],
    ['paused', 'running'],
    ['queued', 'up_next'],
    ['done', 'done'],
    [null, 'done'],
  ] as const)('%s → %s', (state, group) => {
    expect(deliveryGroupOf({ state })).toBe(group);
  });
});
