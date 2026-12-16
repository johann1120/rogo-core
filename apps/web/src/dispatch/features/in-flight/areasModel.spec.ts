// The Functional areas view's model: the filters over the touches (State by a
// change request's state, a work item open or finished; Type by the work
// item's kind; the search), the tree's counts taken again over what passes —
// a parent counting its children's work once —, the Project filter on the
// tabs, and the answer's question and sentence. Across repositories: a
// capability's row counted over the touches that pass, each once; the one the
// link names or else the first; and its members' answers merged into one.

import type { InFlightAreaRow, InFlightCapabilityAnswer } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW, type FlightFilters, OPEN_STATES } from '@/dispatch/lib/flightFilters';
import {
  CR,
  changeRequestRefs,
  inFlightAreas,
  inFlightView,
  orchestrationAnswer,
  PROJECT_ADMIN,
  REPO_ADMIN,
  REPO_MVP,
  REPO_SITE,
  repositoryAnswer,
  uid,
  WI,
} from './__fixtures__/inFlightView';
import {
  answerLists,
  answerQuestion,
  answerSummary,
  areaTree,
  type CapabilityRow,
  capabilityAreaNames,
  capabilityList,
  capabilityLists,
  capabilityQuestion,
  capabilityShown,
  type FoldedRow,
  foldTree,
  keepWork,
  repositoriesShown,
} from './areasModel';

const view = inFlightView();

function keep(filters: Partial<FlightFilters> = {}) {
  return keepWork({ ...DEFAULT_VIEW, ...filters }, inFlightAreas(), view);
}

function counts(filters: Partial<FlightFilters> = {}): Record<string, number> {
  const tree = areaTree(inFlightAreas(), keep(filters));
  return Object.fromEntries(tree.rows.map((r) => [r.row.id, r.count]));
}

describe('keepWork', () => {
  it('keeps open work by default, and a change request by its state', () => {
    expect(keep()('work_item', WI.E7)).toBe(true);
    expect(keep()('change_request', CR[41])).toBe(true);
    expect(keep({ states: ['stuck'] })('change_request', CR[41])).toBe(false);
    expect(keep({ states: ['stuck'] })('change_request', CR[43])).toBe(true);
    // A work item has no pipeline state: open, it stays while an open state is picked.
    expect(keep({ states: ['stuck'] })('work_item', WI.E7)).toBe(true);
    expect(keep({ states: ['done'] })('work_item', WI.E7)).toBe(false);
  });

  it('keeps by the work item’s kind, a change request by its work item’s', () => {
    expect(keep({ kinds: ['bug'] })('change_request', CR[43])).toBe(true);
    expect(keep({ kinds: ['bug'] })('change_request', CR[41])).toBe(false);
    expect(keep({ kinds: ['epic'] })('work_item', WI.E7)).toBe(true);
  });

  it('searches numbers and titles, a change request’s work item’s too', () => {
    expect(keep({ q: 'E-7' })('change_request', CR[41])).toBe(true);
    expect(keep({ q: 'E-7' })('change_request', CR[43])).toBe(false);
    expect(keep({ q: 'price every' })('work_item', WI.E19)).toBe(true);
  });

  it('drops work it cannot name', () => {
    expect(keep()('change_request', WI.E7)).toBe(false);
  });
});

describe('areaTree', () => {
  it('counts distinct work, itself and under it', () => {
    expect(counts()).toEqual({
      orchestration: 3,
      workflow: 2,
      'change-requests': 1,
      deploy: 1,
      observability: 1,
    });
    const tree = areaTree(inFlightAreas(), keep());
    expect(tree.max).toBe(3);
    expect(tree.unclaimed).toHaveLength(1);
    // E-7, E-19, CR-41, CR-43, CR-45 and CR-48.
    expect(tree.total).toBe(6);
  });

  it('counts again over what the filters leave, and drops their chips', () => {
    expect(counts({ kinds: ['bug'] })).toEqual({
      orchestration: 1,
      workflow: 1,
      'change-requests': 0,
      deploy: 1,
      observability: 0,
    });
    const tree = areaTree(inFlightAreas(), keep({ kinds: ['bug'] }));
    expect(tree.rows.find((r) => r.row.id === 'orchestration')?.touches).toEqual([]);
    expect(tree.unclaimed).toEqual([]);
  });
});

function node(id: string, parent: string | null, depth: number): InFlightAreaRow {
  return { id, name: id, parent, depth, crossCutting: false, touches: [], count: 0 };
}

// A folded row as the specs read it: its id, then "-" open, "+" closed, nothing for a leaf.
function marked(row: FoldedRow): string {
  if (!row.hasChildren) return row.row.id;
  return `${row.row.id}${row.open ? '-' : '+'}`;
}

// functional-area-hierarchy 4.5: a deep map folds. Platform › Agents › Harnesses › ACP, Platform ›
// Billing, and Docs at the root with nothing under it.
describe('foldTree', () => {
  const rows = [
    node('platform', null, 0),
    node('agents', 'platform', 1),
    node('harnesses', 'agents', 2),
    node('acp', 'harnesses', 3),
    node('billing', 'platform', 1),
    node('docs', null, 0),
  ].map((row) => ({ row, touches: [], count: 0 }));
  const shown = (toggled = new Map<string, boolean>(), picked: string | null = null) =>
    foldTree(rows, toggled, picked).map((r) => marked(r));

  it('opens the roots and hides the third level and below', () => {
    expect(shown()).toEqual(['platform-', 'agents+', 'billing', 'docs']);
  });

  it('opens the picked one’s ancestors, so it is in view', () => {
    expect(shown(new Map(), 'acp')).toEqual([
      'platform-',
      'agents-',
      'harnesses-',
      'acp',
      'billing',
      'docs',
    ]);
  });

  it('lets a person’s click win over the default and the pick', () => {
    expect(shown(new Map([['agents', true]]))).toEqual([
      'platform-',
      'agents-',
      'harnesses+',
      'billing',
      'docs',
    ]);
    expect(shown(new Map([['platform', false]]), 'acp')).toEqual(['platform+', 'docs']);
  });

  it('treats a row whose parent is not in the list as a root, and survives a cycle', () => {
    const orphan = [node('child', 'missing', 2), node('a', 'b', 1), node('b', 'a', 1)].map(
      (row) => ({ row, touches: [], count: 0 }),
    );
    expect(foldTree(orphan, new Map(), null).map((r) => r.row.id)).toEqual(['child']);
    expect(
      foldTree(
        orphan,
        new Map([
          ['a', true],
          ['b', true],
        ]),
        null,
      ).map((r) => r.row.id),
    ).toEqual(['child', 'a', 'b']);
  });
});

describe('repositoriesShown', () => {
  it('narrows the tabs to the picked projects’ repositories', () => {
    const { repositories } = inFlightAreas();
    expect(repositoriesShown(repositories, [], view)).toHaveLength(3);
    // rogo-site is not in the line's read, so it cannot be placed: it stays.
    expect(repositoriesShown(repositories, [PROJECT_ADMIN], view).map((r) => r.id)).toEqual([
      REPO_ADMIN,
      REPO_SITE,
    ]);
  });
});

describe('the answer', () => {
  it('asks about the functional area and the functional areas under it', () => {
    // Pin flipped by functional-area-hierarchy 4.5: "functional area", never "area" alone.
    expect(answerQuestion(orchestrationAnswer())).toEqual({
      subject: 'Orchestration',
      where: 'in rogo-mvp, and the 1 functional area under it',
    });
    expect(answerQuestion(repositoryAnswer())).toEqual({
      subject: 'rogo-mvp',
      where: 'the whole repository',
    });
    // What touches a functional area includes what touches those above it: a deeper one says so.
    const workflow = { id: 'workflow', name: 'Workflow' };
    const orchestration = { id: 'orchestration', name: 'Orchestration' };
    expect(
      answerQuestion(
        orchestrationAnswer({ area: workflow, path: [orchestration, workflow], under: [] }),
      ),
    ).toEqual({
      subject: 'Orchestration › Workflow',
      where: 'in rogo-mvp, and the 1 functional area above it',
    });
    expect(
      answerQuestion(
        orchestrationAnswer({
          area: workflow,
          path: [{ id: 'core', name: 'Core' }, orchestration, workflow],
          under: [{ id: 'replay', name: 'Replay' }],
        }),
      ),
    ).toEqual({
      subject: 'Core › Orchestration › Workflow',
      where: 'in rogo-mvp, the 2 functional areas above it and the 1 functional area under it',
    });
  });

  it('says its counts in one sentence', () => {
    const lists = answerLists(orchestrationAnswer(), keep());
    expect(answerSummary(lists, true)).toBe(
      '1 work item and 2 change requests. 1 of them has already changed files here.',
    );
    const whole = answerLists(repositoryAnswer(), keep());
    expect(answerSummary(whole, true)).toBe(
      '2 work items and 4 change requests. 3 of them have already changed files here.',
    );
  });

  it('narrows with the filters, and says when nothing is left', () => {
    const lists = answerLists(orchestrationAnswer(), keep({ kinds: ['bug'] }));
    expect(lists.targets).toEqual([]);
    expect(lists.changed).toEqual([]);
    expect(lists.declared.map((d) => d.id)).toEqual([CR[43]]);
    const none = answerLists(orchestrationAnswer(), keep({ kinds: ['tech_debt'] }));
    expect(answerSummary(none, true)).toBe('No open work touches it.');
    expect(answerSummary(none, false)).toBe('No work touches it.');
  });

  it('keeps finished work items only when Done is asked for', () => {
    const e7 = orchestrationAnswer().workItems[WI.E7];
    if (e7 === undefined) throw new Error('no E-7');
    const answer = orchestrationAnswer({ workItems: { [WI.E7]: { ...e7, status: 'done' } } });
    const refs = { workItems: answer.workItems, changeRequests: answer.changeRequests };
    const open = keepWork(DEFAULT_VIEW, refs, view);
    const withDone = keepWork({ ...DEFAULT_VIEW, states: [...OPEN_STATES, 'done'] }, refs, view);
    expect(answerLists(answer, open).targets).toEqual([]);
    expect(answerLists(answer, withDone).targets).toHaveLength(1);
  });
});

describe('across repositories', () => {
  const PAYMENTS = uid(900);
  const row: CapabilityRow = {
    id: PAYMENTS,
    name: 'Payments',
    members: [
      { repositoryId: REPO_MVP, functionalAreaId: 'orchestration' },
      { repositoryId: REPO_ADMIN, functionalAreaId: 'projections' },
    ],
    count: 3,
    touches: [
      {
        kind: 'work_item',
        id: WI.E7,
        how: 'targets',
        repositoryId: REPO_MVP,
        functionalAreaId: 'orchestration',
      },
      {
        kind: 'change_request',
        id: CR[41],
        how: 'changed',
        files: 12,
        repositoryId: REPO_MVP,
        functionalAreaId: 'orchestration',
      },
      // The same touch twice (a member listed under another) is one chip.
      {
        kind: 'change_request',
        id: CR[41],
        how: 'changed',
        files: 12,
        repositoryId: REPO_MVP,
        functionalAreaId: 'orchestration',
      },
      {
        kind: 'change_request',
        id: CR[42],
        how: 'declared',
        repositoryId: REPO_ADMIN,
        functionalAreaId: 'projections',
      },
    ],
  };
  const empty: CapabilityRow = { ...row, id: uid(901), name: 'Empty', touches: [], count: 0 };

  it('counts each capability’s distinct work over the touches that pass, each touch once', () => {
    const list = capabilityList([row, empty], keep());
    expect(
      list.rows.map((r) => [r.capability.name, r.count, r.touches.length, r.repositories]),
    ).toEqual([
      ['Payments', 3, 3, 2],
      ['Empty', 0, 0, 2],
    ]);
    expect(list.max).toBe(3);
    const bugs = capabilityList([row], keep({ q: 'CR-42' }));
    expect(bugs.rows[0]?.count).toBe(1);
    expect(capabilityList([], keep()).max).toBe(1);
  });

  it('shows the link’s capability, else the first, else none', () => {
    expect(capabilityShown([row, empty], empty.id)?.name).toBe('Empty');
    expect(capabilityShown([row, empty], uid(999))?.name).toBe('Payments');
    expect(capabilityShown([], null)).toBeNull();
  });

  const merged: InFlightCapabilityAnswer = {
    capability: { id: PAYMENTS, name: 'Payments' },
    members: [
      {
        repositoryId: REPO_MVP,
        repositoryName: 'rogo-mvp',
        functionalAreaId: 'orchestration',
        area: { id: 'orchestration', name: 'Orchestration' },
        under: [{ id: 'workflow', name: 'Workflow' }],
        targets: [{ id: WI.E7, through: ['orchestration'] }],
        changed: [{ id: CR[41], files: [{ areaId: 'workflow', files: 4, undeclared: false }] }],
        declared: [{ id: CR[43], through: ['workflow'] }],
      },
      {
        repositoryId: REPO_ADMIN,
        repositoryName: 'rogo-admin',
        functionalAreaId: 'projections',
        area: { id: 'projections', name: 'Projections' },
        under: [],
        // E-7 through a second member, and CR-43 changing here: one entry each, CR-43 changed.
        targets: [{ id: WI.E7, through: ['projections'] }],
        changed: [{ id: CR[43], files: [{ areaId: 'projections', files: 2, undeclared: true }] }],
        declared: [{ id: CR[42], through: ['projections'] }],
      },
      {
        repositoryId: REPO_ADMIN,
        repositoryName: 'rogo-admin',
        functionalAreaId: 'gone',
        area: null,
        under: [],
        targets: [],
        changed: [],
        declared: [],
      },
    ],
    workItems: inFlightAreas().workItems,
    changeRequests: changeRequestRefs(),
  };

  it('merges the members’ answers: one entry per piece of work, changed anywhere is changed', () => {
    const lists = capabilityLists(merged, keep());
    expect(lists.targets).toEqual([
      {
        id: WI.E7,
        through: [
          { repositoryId: REPO_MVP, areaId: 'orchestration' },
          { repositoryId: REPO_ADMIN, areaId: 'projections' },
        ],
      },
    ]);
    expect(
      lists.changed.map((c) => [c.id, c.files.map((f) => `${f.areaId}:${String(f.files)}`)]),
    ).toEqual([
      [CR[41], ['workflow:4']],
      [CR[43], ['projections:2']],
    ]);
    expect(lists.declared.map((d) => d.id)).toEqual([CR[42]]);
    expect(capabilityLists(merged, keep({ q: 'CR-42' })).declared.map((d) => d.id)).toEqual([
      CR[42],
    ]);
    expect(capabilityLists(merged, keep({ q: 'CR-42' })).targets).toEqual([]);
  });

  it('asks about every member, one gone from its code map by its id', () => {
    expect(capabilityQuestion(merged)).toEqual({
      subject: 'Payments',
      where:
        'a capability: Orchestration and the 1 functional area under it in rogo-mvp, Projections in rogo-admin and gone (not in the code map) in rogo-admin',
    });
    expect(capabilityAreaNames(merged).get(`${REPO_MVP}:workflow`)).toBe('Workflow');
    expect(capabilityAreaNames(merged).get(`${REPO_ADMIN}:gone`)).toBeUndefined();
  });
});
