// The pure rules of a work item's change requests and an Epic's plan
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d): where a
// CR linked by hand goes in the plan's waves, a plan without an unlinked CR,
// what a hand link on an Epic comes after by default, and the "Done when"
// lines. The link rules themselves are proved through the stores
// (`WorkItemChangeRequests.contract.ts`).

import type { StoredEpicPlan } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { criteriaLines } from '../../../src/work-tracking/core/work-items/done-when.js';
import {
  defaultAfter,
  MANUAL_SOURCE,
  placeInPlan,
  type StoredLink,
  statusOnLink,
  withoutInPlan,
} from '../../../src/work-tracking/core/work-items/links.js';

const plan = (...waves: string[][]): StoredEpicPlan => ({
  goals: ['kept as it was'],
  waves: waves.map((changeRequests) => ({ changeRequests, why: 'why' })),
});

const waves = (p: StoredEpicPlan | null) => p?.waves.map((w) => w.changeRequests) ?? null;

function link(changeRequestId: string, after: string[] = []): StoredLink {
  return {
    workItemId: 'e',
    changeRequestId,
    repositoryId: 'r',
    position: 1,
    covers: [],
    after,
    planVersion: null,
    source: MANUAL_SOURCE,
    createdAt: new Date(0),
  };
}

describe('placeInPlan', () => {
  it('puts a CR in the wave after the last one holding what it comes after', () => {
    expect(waves(placeInPlan(plan(['a'], ['b']), 'x', ['a']))).toEqual([['a'], ['b', 'x']]);
    expect(waves(placeInPlan(plan(['a'], ['b']), 'x', ['a', 'b']))).toEqual([['a'], ['b'], ['x']]);
  });

  it('puts a CR that comes after nothing in the first wave', () => {
    expect(waves(placeInPlan(plan(['a'], ['b']), 'x', []))).toEqual([['a', 'x'], ['b']]);
  });

  it('keeps the rest of the plan, and makes a new wave with its reason', () => {
    const placed = placeInPlan(plan(['a']), 'x', ['a']);
    expect(placed?.['goals']).toEqual(['kept as it was']);
    expect(placed?.waves.at(-1)).toEqual({ changeRequests: ['x'], why: 'Linked by hand.' });
  });

  it('answers null when the plan places it there already', () => {
    expect(placeInPlan(plan(['a'], ['x']), 'x', ['a'])).toBeNull();
  });
});

describe('withoutInPlan', () => {
  it('drops the CR, and a wave it empties', () => {
    expect(waves(withoutInPlan(plan(['a'], ['x'], ['b']), 'x'))).toEqual([['a'], ['b']]);
    expect(waves(withoutInPlan(plan(['a', 'x']), 'x'))).toEqual([['a']]);
  });

  it('answers null when the plan does not name it', () => {
    expect(withoutInPlan(plan(['a']), 'x')).toBeNull();
  });
});

describe('defaultAfter', () => {
  it("is every linked CR of the plan's last wave", () => {
    expect(defaultAfter([link('a'), link('b'), link('c')], plan(['a'], ['b', 'c']))).toEqual([
      'b',
      'c',
    ]);
  });

  it('is the CRs nothing comes after, with no plan', () => {
    expect(defaultAfter([link('a'), link('b', ['a']), link('c')], null)).toEqual(['b', 'c']);
    expect(defaultAfter([], null)).toEqual([]);
  });
});

describe('statusOnLink', () => {
  it('moves To Do to In Progress, and nothing else', () => {
    expect(statusOnLink('todo')).toBe('in_progress');
    expect(statusOnLink('in_progress')).toBeNull();
    expect(statusOnLink('done')).toBeNull();
    expect(statusOnLink('canceled')).toBeNull();
  });
});

describe('criteriaLines', () => {
  it('reads one criterion per line, blank lines and spaces left out', () => {
    expect(criteriaLines(' It works \r\n\n It is fast')).toEqual(['It works', 'It is fast']);
    expect(criteriaLines(null)).toEqual([]);
  });
});
