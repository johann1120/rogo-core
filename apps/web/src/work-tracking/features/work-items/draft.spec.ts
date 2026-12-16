// The pane's draft: a new one's defaults, a stored one's round trip, the kind
// switch keeping what fits, and what is sent.

import { workItemInputSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { draftOf, emptyDraft, inputOf, isDirty, problemsByField, switchKind } from './draft';

const CLIENT = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const P1 = '00000000-0000-4000-8000-0000000000a1';
const P2 = '00000000-0000-4000-8000-0000000000a2';
const R1 = '00000000-0000-4000-8000-0000000000b1';
const R2 = '00000000-0000-4000-8000-0000000000b2';

const defaults = {
  clientId: CLIENT,
  customerId: CUSTOMER,
  reporter: 'ops@example.com',
  projectIds: [P1],
};
const repoOf = new Map([
  [P1, R1],
  [P2, R2],
]);
const repositoriesOf = (ids: readonly string[]) =>
  new Set(ids.map((id) => repoOf.get(id)).filter((r) => r !== undefined));

describe('emptyDraft', () => {
  it('defaults the status, the severity, the reporter and the project', () => {
    const draft = emptyDraft('bug', defaults);
    expect(draft).toMatchObject({
      status: 'todo',
      severity: 'medium',
      reporter: 'ops@example.com',
      projectIds: [P1],
    });
    expect(emptyDraft('initiative', defaults).projectIds).toEqual([]);
    expect(emptyDraft('epic', { ...defaults, initiativeId: 'i-1' }).initiativeId).toBe('i-1');
  });
});

describe('inputOf', () => {
  it('sends the kind’s own fields, blanks as null, and passes the schema once written', () => {
    const draft = {
      ...emptyDraft('bug', defaults),
      title: 'Login fails',
      description: 'It 500s',
      expected: 'It logs in',
      why: 'not a bug field',
    };
    const input = inputOf(draft);
    expect(input).toMatchObject({
      kind: 'bug',
      severity: 'medium',
      steps: null,
      environment: null,
    });
    expect(input).not.toHaveProperty('why');
    expect(workItemInputSchema.safeParse(input).success).toBe(true);
  });

  it('leaves a required field blank so the schema names it', () => {
    const result = workItemInputSchema.safeParse(
      inputOf({ ...emptyDraft('bug', defaults), title: 'T', description: 'D' }),
    );
    expect(result.error?.issues.map((i) => i.message)).toContain('Say what should happen.');
  });

  it('sends no "Done when" for an Initiative, and a reason only when canceled', () => {
    const initiative = {
      ...emptyDraft('initiative', defaults),
      acceptanceCriteria: 'x',
      cancelReason: 'wont_do' as const,
    };
    const input = inputOf(initiative);
    expect(input).not.toHaveProperty('acceptanceCriteria');
    expect(input['cancelReason']).toBeNull();
  });
});

describe('switchKind', () => {
  it('keeps the text, the first project and the areas that still fit', () => {
    const epic = {
      ...emptyDraft('epic', { ...defaults, projectIds: [P1, P2] }),
      title: 'T',
      description: 'D',
      acceptanceCriteria: 'It works',
      functionalAreas: [
        { repositoryId: R1, functionalAreaId: 'auth' },
        { repositoryId: R2, functionalAreaId: 'billing' },
      ],
      initiativeId: 'i-1',
    };
    const bug = switchKind(epic, 'bug', repositoriesOf);
    expect(bug).toMatchObject({
      kind: 'bug',
      title: 'T',
      description: 'D',
      acceptanceCriteria: 'It works',
      projectIds: [P1],
      functionalAreas: [{ repositoryId: R1, functionalAreaId: 'auth' }],
      initiativeId: null,
    });
    expect(switchKind(epic, 'initiative', repositoriesOf)).toMatchObject({
      projectIds: [],
      functionalAreas: [],
    });
  });

  it("drops Can't reproduce when the kind is no longer a Bug", () => {
    const bug = {
      ...emptyDraft('bug', defaults),
      status: 'canceled' as const,
      cancelReason: 'cannot_reproduce' as const,
    };
    expect(switchKind(bug, 'request', repositoriesOf)).toMatchObject({
      status: 'todo',
      cancelReason: null,
    });
  });
});

describe('draftOf and isDirty', () => {
  it('round-trips a stored work item, clean until something changes', () => {
    const draft = draftOf({
      id: '00000000-0000-4000-8000-0000000000c1',
      kind: 'tech_debt',
      clientId: CLIENT,
      customerId: CUSTOMER,
      number: 5,
      displayNumber: 'TD-5',
      title: 'Two copies',
      description: 'The draft tools exist twice',
      acceptanceCriteria: null,
      guidance: null,
      status: 'todo',
      cancelReason: null,
      duplicateOfId: null,
      reporter: null,
      projectIds: [P1],
      functionalAreas: [],
      createdBy: null,
      createdAt: '2026-09-27T10:00:00.000Z',
      updatedAt: '2026-09-27T10:00:00.000Z',
      cost: 'A fix lands in one copy only',
      proposedFix: null,
      foundIn: 'CR-39',
      category: 'code',
    });
    expect(draft).toMatchObject({
      cost: 'A fix lands in one copy only',
      proposedFix: '',
      foundIn: 'CR-39',
      category: 'code',
    });
    expect(isDirty(draft, draft)).toBe(false);
    expect(isDirty({ ...draft, proposedFix: '  ' }, draft)).toBe(false);
    expect(isDirty({ ...draft, title: 'Three copies' }, draft)).toBe(true);
  });

  it('round-trips a stored Bug’s proposed fix, sends an edit of it, and a blank one as null', () => {
    const draft = draftOf({
      id: '00000000-0000-4000-8000-0000000000c2',
      kind: 'bug',
      clientId: CLIENT,
      customerId: CUSTOMER,
      number: 6,
      displayNumber: 'B-6',
      title: 'Facts lost on restart',
      description: 'They never reach the audit record',
      acceptanceCriteria: null,
      guidance: null,
      status: 'todo',
      cancelReason: null,
      duplicateOfId: null,
      reporter: null,
      projectIds: [P1],
      functionalAreas: [],
      createdBy: null,
      createdAt: '2026-09-27T10:00:00.000Z',
      updatedAt: '2026-09-27T10:00:00.000Z',
      severity: 'high',
      expected: 'Every fact lands once',
      steps: null,
      environment: null,
      evidence: null,
      proposedFix: 'Flush the outbox before exit',
    });
    expect(draft.proposedFix).toBe('Flush the outbox before exit');
    expect(isDirty(draft, draft)).toBe(false);
    const edited = { ...draft, proposedFix: 'Drain the queue on SIGTERM' };
    expect(isDirty(edited, draft)).toBe(true);
    expect(inputOf(edited)).toMatchObject({ proposedFix: 'Drain the queue on SIGTERM' });
    expect(inputOf({ ...draft, proposedFix: '  ' })['proposedFix']).toBeNull();
  });
});

describe('problemsByField', () => {
  it('keeps the first message of each field, an area entry under its list', () => {
    expect(
      problemsByField([
        { field: 'functionalAreas.1', message: 'Not in the code map' },
        { field: 'functionalAreas.2', message: 'Named twice.' },
        { field: 'expected', message: 'Say what should happen.' },
      ]),
    ).toEqual(
      new Map([
        ['functionalAreas', 'Not in the code map'],
        ['expected', 'Say what should happen.'],
      ]),
    );
  });
});

// ── What a draft is and sends, pinned (target-chat-and-attachments, Phase 0) ─
//
// Characterization: the fields a new draft holds and the fields each kind
// sends. `attachmentIds` (_plans/target-chat-and-attachments.md, 2.4) is the
// only key either list gained, and a draft read without them does not send it.

const SHARED_INPUT = [
  'attachmentIds',
  'clientId',
  'customerId',
  'description',
  'duplicateOfId',
  'functionalAreas',
  'kind',
  'projectIds',
  'reporter',
  'status',
  'cancelReason',
  'title',
];

const sorted = (keys: readonly string[]) => keys.toSorted((a, b) => a.localeCompare(b));
const sent = (kind: Parameters<typeof emptyDraft>[0]) =>
  sorted(Object.keys(inputOf(emptyDraft(kind, defaults))));
const sends = (own: readonly string[], doneWhen = true) =>
  sorted([...SHARED_INPUT, ...(doneWhen ? ['acceptanceCriteria'] : []), ...own]);

describe('the draft’s shape (characterization)', () => {
  it('sends the shared fields, "Done when" but for an Initiative, and the kind’s own', () => {
    expect(sent('initiative')).toEqual(sends(['successMeasure'], false));
    expect(sent('epic')).toEqual(sends(['initiativeId', 'outOfScope']));
    expect(sent('request')).toEqual(sends(['requestType', 'why']));
    expect(sent('bug')).toEqual(
      sends(['severity', 'expected', 'steps', 'environment', 'evidence', 'proposedFix']),
    );
    expect(sent('tech_debt')).toEqual(sends(['cost', 'proposedFix', 'foundIn', 'category']));
  });

  it('is clean against itself, and dirty on any field that is sent — not on one that is not', () => {
    const base = emptyDraft('bug', defaults);
    expect(isDirty({ ...base }, base)).toBe(false);
    expect(isDirty({ ...base, steps: 'Restart it' }, base)).toBe(true);
    // A Bug sends no `why`: writing one does not make it dirty.
    expect(isDirty({ ...base, why: 'Because' }, base)).toBe(false);
  });

  it('is dirty when a file is attached or removed; one read without files sends none', () => {
    const base = emptyDraft('bug', defaults);
    const id = '33333333-3333-4333-8333-333333333333';
    expect(isDirty({ ...base, attachmentIds: [id] }, base)).toBe(true);
    const unknown = { ...base, attachmentIds: null };
    expect(Object.keys(inputOf(unknown))).not.toContain('attachmentIds');
    expect(isDirty(unknown, unknown)).toBe(false);
  });
});

// ── Each kind's payload, pinned (work-item-kind-fields, Phase 0) ─
//
// A written draft of each kind sends its description and own fields as written, passes the schema,
// and sends no field of another kind written on the same draft.

describe('each kind’s payload (characterization)', () => {
  it.each([
    {
      kind: 'request' as const,
      own: { requestType: 'feature' as const, why: 'Operators ask weekly.' },
      other: { proposedFix: 'Not a Request field' },
    },
    {
      kind: 'bug' as const,
      own: {
        severity: 'high' as const,
        expected: 'It logs in',
        steps: 'Sign in',
        environment: 'Safari 19',
        evidence: 'A recording',
        proposedFix: 'Retry the token refresh',
      },
      other: { cost: 'Not a Bug field', foundIn: 'Not a Bug field either' },
    },
    {
      kind: 'tech_debt' as const,
      own: {
        cost: 'Slow builds',
        proposedFix: 'Cache them',
        foundIn: 'CR-3',
        category: 'tests' as const,
      },
      other: { why: 'Not a Tech debt field' },
    },
  ])('$kind sends its own fields as written and no other kind’s', ({ kind, own, other }) => {
    const description = 'What it is.\n\nA second paragraph.';
    const input = inputOf({
      ...emptyDraft(kind, defaults),
      title: 'T',
      description,
      ...own,
      ...other,
    });
    expect(input).toMatchObject({ kind, description, ...own });
    for (const key of Object.keys(other)) expect(input).not.toHaveProperty(key);
    expect(workItemInputSchema.safeParse(input).success).toBe(true);
  });
});
