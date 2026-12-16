import { describe, expect, it } from 'vitest';

import { designAreaChanges, readDesignAreaChanges } from './area-changes.js';

const LISTED = [
  {
    status: 'existing',
    functionalAreaId: 'billing',
    role: 'primary',
    reason: 'the change lands there',
  },
  {
    status: 'new',
    functionalAreaId: 'rounding',
    role: 'touched',
    reason: 'a home for the rounding rules',
    name: 'Rounding',
    purpose: 'Rounds amounts the one way.',
    parent: 'billing',
    crossCutting: false,
  },
  {
    status: 'amend',
    functionalAreaId: 'ledger',
    role: 'touched',
    reason: 'its folder moves',
    dir: 'src/ledger',
    changes: {},
  },
];

describe('designAreaChanges — the one derivation of what a design changes in the map', () => {
  it('reads the list when the design carries one: new entries created, amend entries amended', () => {
    expect(
      designAreaChanges({
        functionalAreas: LISTED,
        mapProposal: [{ kind: 'add', functionalArea: 'ignored' }],
      }),
    ).toEqual({ created: ['rounding'], amended: ['ledger'] });
  });

  it("reads a design from before the list by its mapProposal's adds and amends", () => {
    expect(
      designAreaChanges({
        mapProposal: [
          { kind: 'add', functionalArea: 'rounding' },
          { kind: 'amend', functionalArea: 'ledger' },
          { kind: 'add', functionalArea: 'fx' },
        ],
      }),
    ).toEqual({ created: ['rounding', 'fx'], amended: ['ledger'] });
  });

  it('a design with neither changes nothing', () => {
    expect(designAreaChanges({})).toEqual({ created: [], amended: [] });
  });
});

describe('readDesignAreaChanges — off a stored payload, entry by entry', () => {
  it('reads a stored list through its entry schema', () => {
    expect(readDesignAreaChanges({ functionalAreas: LISTED })).toEqual({
      created: ['rounding'],
      amended: ['ledger'],
    });
  });

  it('leaves an entry out that no longer parses, without hiding the others', () => {
    expect(
      readDesignAreaChanges({
        functionalAreas: [{ status: 'new', functionalAreaId: 7 }, LISTED[1]],
      }),
    ).toEqual({ created: ['rounding'], amended: [] });
  });

  it('an array list wins even when no entry parses; otherwise the mapProposal is read', () => {
    expect(
      readDesignAreaChanges({
        functionalAreas: [{ nonsense: true }],
        mapProposal: [{ kind: 'add', functionalArea: 'fx', reason: 'x', name: 'FX', purpose: 'p' }],
      }),
    ).toEqual({ created: [], amended: [] });
    expect(
      readDesignAreaChanges({
        mapProposal: [
          { kind: 'add', functionalArea: 'Not Kebab', reason: 'refused by its schema' },
          { kind: 'amend', functionalArea: 'ledger', dir: 'src/ledger', reason: 'r' },
        ],
      }),
    ).toEqual({ created: [], amended: ['ledger'] });
  });

  it('no payload, or one with neither part, changes nothing', () => {
    expect(readDesignAreaChanges(null)).toEqual({ created: [], amended: [] });
    expect(readDesignAreaChanges({ components: [] })).toEqual({ created: [], amended: [] });
  });
});
