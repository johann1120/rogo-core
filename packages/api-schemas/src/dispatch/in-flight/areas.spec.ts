import { describe, expect, it } from 'vitest';
import { firstFunctionalArea, functionalAreasOf } from './areas.js';

describe('functionalAreasOf', () => {
  it('lists changed, then declared, then designed, each once', () => {
    expect(
      functionalAreasOf({
        declared: ['b', 'a'],
        changed: [{ areaId: 'c' }, { areaId: 'a' }],
        designed: ['d', 'b', 'e'],
      }),
    ).toEqual(['c', 'a', 'b', 'd', 'e']);
  });

  it('is empty with nothing determined', () => {
    expect(functionalAreasOf({ declared: [] })).toEqual([]);
  });

  it('reads declared and designed without changes', () => {
    expect(functionalAreasOf({ declared: ['a'], designed: ['a', 'b'] })).toEqual(['a', 'b']);
  });
});

describe('firstFunctionalArea', () => {
  it('is the first declared area', () => {
    expect(firstFunctionalArea({ declared: ['a', 'b'], designed: ['c'] })).toBe('a');
  });

  it('falls back to the first designed area', () => {
    expect(firstFunctionalArea({ declared: [], designed: ['c', 'd'] })).toBe('c');
  });

  it('ignores changed areas', () => {
    expect(firstFunctionalArea({ declared: [], changed: [{ areaId: 'x' }] })).toBeUndefined();
  });
});
