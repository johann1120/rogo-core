// `applyAreaEdit` — the operator's correction to the intake classification.
//
// The point of these tests is that the edit BINDS: downstream steps read a
// CR's areas off the intake activity's output, so a patch that missed either
// live shape would be honoured on some runs and silently dropped on others.

import { describe, expect, it } from 'vitest';

import { applyAreaEdit } from '../../../src/change-requests/core/domain/cr-areas.js';

const areas = [
  { area: 'invoicing', role: 'primary' as const, reason: 'where the behaviour lives' },
  { area: 'dashboard', role: 'touched' as const, reason: 'the total changes' },
];

describe('applyAreaEdit', () => {
  it('patches the live assessment shape (`submitted`)', () => {
    const patches = applyAreaEdit({
      current: {
        submitted: { areas: [{ area: 'old', role: 'primary', reason: 'x' }], kind: 'bug' },
      },
      metadata: null,
      areas,
      editedBy: 'jo',
      editedAt: '2026-09-12T00:00:00.000Z',
    });
    expect(patches.output['submitted']).toEqual({ areas, kind: 'bug' });
  });

  it('patches the contract shape (`payload`) and the hoisted `areas`', () => {
    const patches = applyAreaEdit({
      current: { payload: { areas: [], verdict: {} }, areas: [{ area: 'old', role: 'primary' }] },
      metadata: null,
      areas,
      editedBy: 'jo',
      editedAt: '2026-09-12T00:00:00.000Z',
    });
    expect(patches.output['payload']).toEqual({ areas, verdict: {} });
    expect(patches.output['areas']).toEqual(areas);
  });

  it('never invents a shape the record does not already carry', () => {
    const patches = applyAreaEdit({
      current: { shape: 'assessment' },
      metadata: null,
      areas,
      editedBy: 'jo',
      editedAt: '2026-09-12T00:00:00.000Z',
    });
    expect(patches.output).toEqual({});
  });

  it('stamps who and when, and keeps the analyst original on the FIRST edit only', () => {
    const original = [{ area: 'analyst-said', role: 'primary' as const, reason: 'r' }];
    const first = applyAreaEdit({
      current: null,
      metadata: { areas: original },
      areas,
      editedBy: 'jo',
      editedAt: '2026-09-12T00:00:00.000Z',
    });
    expect(first.metadata['areasFromAnalyst']).toEqual(original);
    expect(first.metadata['areasEditedBy']).toBe('jo');
    expect(first.metadata['areasEditedAt']).toBe('2026-09-12T00:00:00.000Z');

    // A second edit leaves the key OUT of the patch entirely. `mergeMetadata`
    // is a shallow merge, so an absent key keeps what is stored — whereas
    // re-deriving it would overwrite the analyst's original with the first
    // edit's result, and "what the analyst said" would be a lie after two
    // clicks.
    const second = applyAreaEdit({
      current: null,
      metadata: { areas, areasFromAnalyst: original },
      areas: [{ area: 'third', role: 'primary', reason: 'r' }],
      editedBy: 'sam',
      editedAt: '2026-09-12T01:00:00.000Z',
    });
    expect(Object.keys(second.metadata)).not.toContain('areasFromAnalyst');
  });

  it('drops any field the caller smuggled onto an area entry', () => {
    const patches = applyAreaEdit({
      current: { submitted: {} },
      metadata: null,
      areas: [
        { area: 'a', role: 'primary', reason: 'r', extra: 'nope' } as unknown as {
          area: string;
          role: 'primary';
          reason: string;
        },
      ],
      editedBy: 'jo',
      editedAt: '2026-09-12T00:00:00.000Z',
    });
    expect(patches.metadata['areas']).toEqual([{ area: 'a', role: 'primary', reason: 'r' }]);
  });
});
