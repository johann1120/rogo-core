// The CR functional area list's schema and core (15-functional-domain-gates, 15.2): the entry
// arms and the list's refines, the one conversion to a map proposal, the reader every consumer
// goes through, the map files per format, the writer, and the `assessment/areas.md` document.

import {
  type CrFunctionalAreaEntry,
  crFunctionalAreaEntrySchema,
  crFunctionalAreaListSchema,
  mapProposalSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { nullRequestIntakePayload } from '../../../src/change-requests/core/activities/request-intake/null-payload.js';
import {
  crFunctionalAreasOf,
  diffFunctionalAreaLists,
  intakeFunctionalAreaList,
  listMapFiles,
  renderFunctionalAreaList,
  reviseFunctionalAreaList,
  toMapProposal,
} from '../../../src/change-requests/core/domain/functional-area-list.js';
import { recordOf } from '../../../src/change-requests/core/pipeline/intake-result-writer.js';
import { TestFunctionalAreaList } from '../../_helpers/store-records.js';

const EXISTING: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'arithmetic',
  role: 'primary',
  reason: 'it adds numbers',
};
const NEW: CrFunctionalAreaEntry = {
  status: 'new',
  functionalAreaId: 'rounding',
  role: 'touched',
  reason: 'rounding is its own capability',
  name: 'Rounding',
  purpose: 'Rounds a sum to a precision.',
  parent: 'arithmetic',
  crossCutting: false,
  dir: 'src/rounding',
  rigor: 'full',
};
const AMEND: CrFunctionalAreaEntry = {
  status: 'amend',
  functionalAreaId: 'reliability',
  role: 'touched',
  reason: 'its purpose now covers rounding errors',
  changes: { purpose: 'Refusing bad input and reporting rounding errors.' },
};

describe('the entry schema', () => {
  it('parses each arm', () => {
    for (const entry of [EXISTING, NEW, AMEND]) {
      expect(crFunctionalAreaEntrySchema.safeParse(entry).success).toBe(true);
    }
  });

  it('refuses a new id that is not kebab-case and an amend that changes nothing', () => {
    expect(
      crFunctionalAreaEntrySchema.safeParse({ ...NEW, functionalAreaId: 'Rounding_Area' }).success,
    ).toBe(false);
    expect(crFunctionalAreaEntrySchema.safeParse({ ...AMEND, changes: {} }).success).toBe(false);
    expect(
      crFunctionalAreaEntrySchema.safeParse({ ...AMEND, changes: {}, dir: 'src/x' }).success,
    ).toBe(true);
  });

  it('refuses an entry without a status', () => {
    expect(crFunctionalAreaEntrySchema.safeParse({ ...EXISTING, status: undefined }).success).toBe(
      false,
    );
  });
});

describe('the list schema', () => {
  it('needs a primary, unique ids, and unmapped only as existing', () => {
    expect(crFunctionalAreaListSchema.safeParse([EXISTING, NEW, AMEND]).success).toBe(true);
    expect(crFunctionalAreaListSchema.safeParse([{ ...EXISTING, role: 'touched' }]).success).toBe(
      false,
    );
    expect(crFunctionalAreaListSchema.safeParse([EXISTING, EXISTING]).success).toBe(false);
    expect(
      crFunctionalAreaListSchema.safeParse([EXISTING, { ...NEW, functionalAreaId: 'unmapped' }])
        .success,
    ).toBe(false);
    expect(
      crFunctionalAreaListSchema.safeParse([{ ...EXISTING, functionalAreaId: 'unmapped' }]).success,
    ).toBe(true);
    expect(crFunctionalAreaListSchema.safeParse([]).success).toBe(false);
  });
});

describe('toMapProposal', () => {
  it('turns a new entry into an add the map writer takes', () => {
    const proposal = toMapProposal(NEW);
    expect(proposal).toEqual({
      kind: 'add',
      functionalArea: 'rounding',
      name: 'Rounding',
      purpose: 'Rounds a sum to a precision.',
      parent: 'arithmetic',
      dir: 'src/rounding',
      features: [],
      crossCutting: false,
      rigor: 'full',
      reason: 'rounding is its own capability',
    });
    expect(mapProposalSchema.safeParse(proposal).success).toBe(true);
  });

  it('turns an amend entry into an amend, and an existing one into nothing', () => {
    const proposal = toMapProposal(AMEND);
    expect(proposal).toEqual({
      kind: 'amend',
      functionalArea: 'reliability',
      changes: { purpose: 'Refusing bad input and reporting rounding errors.' },
      reason: 'its purpose now covers rounding errors',
    });
    expect(mapProposalSchema.safeParse(proposal).success).toBe(true);
    expect(toMapProposal(EXISTING)).toBeNull();
  });
});

describe('crFunctionalAreasOf', () => {
  const intake = {
    request_intake: recordOf({
      ...nullRequestIntakePayload('minimal'),
      areas: [{ area: 'payments', role: 'primary' as const, reason: 'it records payments' }],
    }),
  };

  it('reads the list when the CR has one: the first primary, then the rest', () => {
    expect(
      crFunctionalAreasOf({ entries: [NEW, EXISTING, { ...AMEND, role: 'primary' }] }, intake),
    ).toEqual({ primary: 'arithmetic', touched: ['reliability', 'rounding'] });
  });

  it('falls back to the intake classification for a CR with no list (pre-15)', () => {
    expect(crFunctionalAreasOf(null, intake)).toEqual({ primary: 'payments', touched: [] });
    expect(crFunctionalAreasOf(null, {})).toBeNull();
  });
});

describe('listMapFiles', () => {
  it('central (and none, where the writer starts a list): the list and the folder pointer', () => {
    expect(listMapFiles(NEW, 'central')).toEqual([
      '_rogo/functional-area-list.yaml',
      'src/rounding/_rogo/policy.yaml',
    ]);
    expect(listMapFiles(NEW, 'none')).toEqual([
      '_rogo/functional-area-list.yaml',
      'src/rounding/_rogo/policy.yaml',
    ]);
    const folderless: CrFunctionalAreaEntry = { ...NEW, dir: undefined, rigor: undefined };
    expect(listMapFiles(folderless, 'central')).toEqual(['_rogo/functional-area-list.yaml']);
  });

  it('central: an amend of the definition is the list; of folder fields only, the folder', () => {
    expect(listMapFiles(AMEND, 'central')).toEqual(['_rogo/functional-area-list.yaml']);
    expect(
      listMapFiles({ ...AMEND, changes: { rigor: 'full' }, dir: 'src/validation' }, 'central'),
    ).toEqual(['src/validation/_rogo/policy.yaml']);
  });

  it('folders: the folder policy; an amend with no folder its defining policy', () => {
    expect(listMapFiles(NEW, 'folders')).toEqual(['src/rounding/_rogo/policy.yaml']);
    expect(listMapFiles(AMEND, 'folders', 'src/validation/_rogo/policy.yaml')).toEqual([
      'src/validation/_rogo/policy.yaml',
    ]);
    expect(listMapFiles(EXISTING, 'folders')).toEqual([]);
  });
});

describe('intakeFunctionalAreaList', () => {
  it('reads an entry with no status as existing, and a named new one as a proposal', () => {
    expect(
      intakeFunctionalAreaList([
        { area: 'arithmetic', role: 'primary', reason: 'adds' },
        {
          area: 'rounding',
          role: 'touched',
          reason: 'rounds',
          status: 'new',
          name: 'Rounding',
          purpose: 'Rounds.',
          parent: 'arithmetic',
        },
      ]),
    ).toEqual([
      { status: 'existing', functionalAreaId: 'arithmetic', role: 'primary', reason: 'adds' },
      {
        status: 'new',
        functionalAreaId: 'rounding',
        role: 'touched',
        reason: 'rounds',
        name: 'Rounding',
        purpose: 'Rounds.',
        parent: 'arithmetic',
        crossCutting: false,
        proposed: true,
      },
    ]);
  });
});

describe('reviseFunctionalAreaList and the diff', () => {
  it('parses the list before the store sees it', async () => {
    const store = new TestFunctionalAreaList();
    await expect(
      reviseFunctionalAreaList(store, {
        changeRequestId: 'cr-1',
        entries: [{ ...EXISTING, role: 'touched' }],
        revisedBy: 'person',
      }),
    ).rejects.toThrow(/primary/);
    expect(store.revisions.size).toBe(0);
    const revision = await reviseFunctionalAreaList(store, {
      changeRequestId: 'cr-1',
      entries: [EXISTING],
      revisedBy: 'cr_intake',
    });
    expect(revision.revision).toBe(1);
  });

  it('names added, dropped and changed ids', () => {
    expect(diffFunctionalAreaLists([EXISTING, AMEND], [{ ...EXISTING, reason: 'x' }, NEW])).toEqual(
      { added: ['rounding'], dropped: ['reliability'], changed: ['arithmetic'] },
    );
  });
});

describe('renderFunctionalAreaList', () => {
  it('renders the current list by role, the new and amended, and every revision', () => {
    expect(
      renderFunctionalAreaList([
        {
          revision: 1,
          revisedBy: 'cr_intake',
          actor: null,
          entries: [EXISTING],
          dropped: [],
          changes: { added: ['arithmetic'], dropped: [], changed: [] },
        },
        {
          revision: 2,
          revisedBy: 'solution_architect',
          actor: null,
          entries: [EXISTING, NEW, AMEND],
          dropped: [{ functionalAreaId: 'styling', reason: 'no output changes' }],
          changes: { added: ['rounding', 'reliability'], dropped: [], changed: [] },
        },
      ]),
    ).toMatchInlineSnapshot(`
      "# Functional areas

      The functional areas this change request involves (revision 2, by the high-level design). **new** is a functional area this change creates; **amend** one it changes.

      ## Primary

      | Functional area | Status | Reason |
      |---|---|---|
      | \`arithmetic\` | existing | it adds numbers |

      ## Touched

      | Functional area | Status | Reason |
      |---|---|---|
      | \`rounding\` | **new** | rounding is its own capability |
      | \`reliability\` | **amend** | its purpose now covers rounding errors |

      ## New and amended

      - **rounding** — Rounding: Rounds a sum to a precision. (under \`arithmetic\`, folder \`src/rounding\`)
      - **reliability** amended — purpose: "Refusing bad input and reporting rounding errors."

      ## Revisions

      - 1. intake: added \`arithmetic\`
      - 2. the high-level design: added \`rounding\`, \`reliability\`
        - dropped \`styling\`: no output changes
      "
    `);
  });

  it('says so when there is no list', () => {
    expect(renderFunctionalAreaList([])).toBe(
      '# Functional areas\n\nNo functional area list was recorded.\n',
    );
  });
});
