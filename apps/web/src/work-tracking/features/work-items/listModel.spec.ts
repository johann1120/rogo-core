// The list model: the sections in order (Initiatives with their Epics and
// "Add epic", lone Epics, then Requests, Bugs, Tech debt), context rows, the
// folds, empty sections left out; each filter menu's options with their
// counts (the area tree as far as it is in use, a parent counting each work
// item under it once); Created by, people then each system (stage 4, 11); the
// Status presets and summaries; the view as the URL and the memory hold it; a
// search that names a number.

import type {
  RepositoryFunctionalAreas,
  WorkItemListResponse,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  areaOptions,
  canReset,
  createdByOptions,
  createdBySummary,
  everythingView,
  kindOptions,
  kindSummary,
  type ListView,
  listSections,
  numberQuery,
  projectOptions,
  rememberedOf,
  resetView,
  restoreUpdates,
  statusChipValues,
  statusOptions,
  statusPreset,
  statusSummary,
  switchUpdates,
  viewParams,
} from './listModel';

const REPO = '00000000-0000-4000-8000-0000000000aa';
const SYSTEM_A = '00000000-0000-4000-8000-0000000000c1';
const SYSTEM_B = '00000000-0000-4000-8000-0000000000c2';

function row(
  over: Partial<WorkItemListRow> & Pick<WorkItemListRow, 'id' | 'kind'>,
): WorkItemListRow {
  const prefix = { initiative: 'I', epic: 'E', request: 'RQ', bug: 'B', tech_debt: 'TD' }[
    over.kind
  ];
  const number = over.number ?? 1;
  return {
    number,
    displayNumber: `${prefix}-${String(number)}`,
    title: `${over.kind} ${String(number)}`,
    status: 'todo',
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [],
    functionalAreas: [],
    severity: null,
    changeRequestIds: [],
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-20T10:00:00.000Z',
    ...over,
  };
}

const ROLLUP = {
  epicCount: 2,
  statusCounts: { todo: 1, in_progress: 0, done: 1, canceled: 0 },
  functionalAreas: [],
  projectIds: [],
  changeRequestCount: 0,
};

const I3 = row({ id: 'i3', kind: 'initiative', number: 3, rollup: ROLLUP });
const I4 = row({ id: 'i4', kind: 'initiative', number: 4, context: true, rollup: ROLLUP });
const E7 = row({ id: 'e7', kind: 'epic', number: 7, initiativeId: 'i3' });
const E8 = row({ id: 'e8', kind: 'epic', number: 8, initiativeId: 'i3' });
const E9 = row({ id: 'e9', kind: 'epic', number: 9, initiativeId: 'i4' });
const E10 = row({ id: 'e10', kind: 'epic', number: 10 });
const RQ22 = row({ id: 'rq22', kind: 'request', number: 22 });
const B17 = row({ id: 'b17', kind: 'bug', number: 17, severity: 'high' });
const TD5 = row({ id: 'td5', kind: 'tech_debt', number: 5 });

// In the api's order: the trees, the lone Epics, then the later kinds.
const ROWS = [I3, E7, E8, I4, E9, E10, RQ22, B17, TD5];

const keys = (entries: readonly { key: string }[]) => entries.map((entry) => entry.key);

// What a later work item names of one it comes after.
function comesAfterOne(r: WorkItemListRow) {
  return { id: r.id, displayNumber: r.displayNumber, intaken: false };
}

describe('listSections', () => {
  it('orders the sections and counts what matched in each', () => {
    const sections = listSections(ROWS, []);
    expect(sections.map((s) => [s.id, s.title, s.count])).toEqual([
      ['plan', 'Initiatives and epics', 4],
      ['epics', 'Epics without an initiative', 1],
      ['requests', 'Requests', 1],
      ['bugs', 'Bugs', 1],
      ['tech-debt', 'Tech debt', 1],
    ]);
    expect(sections.map((s) => s.kind)).toEqual([
      'initiative',
      'epic',
      'request',
      'bug',
      'tech_debt',
    ]);
  });

  it('puts each Initiative before its Epics, then "Add epic"; a context row has no footer', () => {
    const [plan] = listSections(ROWS, []);
    expect(keys(plan?.rows ?? [])).toEqual(['i3', 'e7', 'e8', 'add:i3', 'i4', 'e9']);
    const entries = plan?.rows ?? [];
    expect(entries.find((e) => e.key === 'i3')).toMatchObject({
      level: 0,
      expanded: true,
      context: false,
    });
    expect(entries.find((e) => e.key === 'e7')).toMatchObject({ level: 1 });
    expect(entries.find((e) => e.key === 'add:i3')).toMatchObject({
      level: 1,
      footer: true,
      row: I3,
    });
    expect(entries.find((e) => e.key === 'i4')).toMatchObject({ context: true });
  });

  it('leaves out a folded Initiative’s Epics and footer, still counting them', () => {
    const [plan] = listSections(ROWS, ['I-3']);
    expect(keys(plan?.rows ?? [])).toEqual(['i3', 'i4', 'e9']);
    expect(plan?.rows[0]).toMatchObject({ expanded: false });
    expect(plan?.count).toBe(4);
  });

  it('gives a folded section its rows (the list folds it), and hides an empty one', () => {
    const sections = listSections([RQ22, TD5], ['requests']);
    expect(sections.map((s) => s.id)).toEqual(['requests', 'tech-debt']);
    expect(keys(sections[0]?.rows ?? [])).toEqual(['rq22']);
    expect(listSections([], [])).toEqual([]);
  });

  it('treats an Epic whose Initiative is not in the list as one without an initiative', () => {
    const orphan = row({ id: 'e11', kind: 'epic', number: 11, initiativeId: 'gone' });
    const sections = listSections([orphan], []);
    expect(sections.map((s) => s.id)).toEqual(['epics']);
  });

  it('nests what a work item comes after under it, whatever its kind, each once', () => {
    const RQ23 = row({ id: 'rq23', kind: 'request', number: 23 });
    const TD6 = row({ id: 'td6', kind: 'tech_debt', number: 6 });
    const RQ19 = row({
      id: 'rq19',
      kind: 'request',
      number: 19,
      comesAfter: [comesAfterOne(TD5), comesAfterOne(RQ23)],
    });
    const B18 = row({
      id: 'b18',
      kind: 'bug',
      number: 18,
      comesAfter: [comesAfterOne(TD5), comesAfterOne(TD6)],
    });
    // TD6 comes after a work item the list does not show: it stays where it is too.
    const TD6Rows = [
      RQ19,
      RQ23,
      B18,
      TD5,
      row({ ...TD6, comesAfter: [{ id: 'gone', displayNumber: 'RQ-1', intaken: false }] }),
    ];
    const sections = listSections(TD6Rows, []);
    expect(sections.map((s) => [s.id, s.count, s.rows.map((e) => [e.key, e.level])])).toEqual([
      [
        'requests',
        3,
        [
          ['rq19', 0],
          ['td5', 1],
          ['rq23', 1],
        ],
      ],
      [
        'bugs',
        2,
        [
          ['b18', 0],
          ['td6', 1],
        ],
      ],
    ]);
  });
});

const COUNTS: WorkItemListResponse['counts'] = {
  kind: { request: 4, bug: 2 },
  status: { todo: 5, in_progress: 1 },
  functionalArea: {
    [`${REPO}:harnesses`]: 2,
    [`${REPO}:sessions`]: 1,
    [`${REPO}:retired`]: 1,
  },
  project: { p1: 3 },
  createdBy: {},
};

const REPOSITORIES: RepositoryFunctionalAreas[] = [
  {
    repositoryId: REPO,
    repositoryName: 'rogo-mvp',
    hasCodeMap: true,
    warnings: [],
    refreshedAt: '2026-09-27T00:00:00.000Z',
    areas: [
      {
        id: 'agents',
        name: 'Agents',
        purpose: '',
        features: [],
        // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
        dirs: ['a'],
        parent: null,
        depth: 0,
        crossCutting: false,
        formerly: [],
      },
      {
        id: 'web',
        name: 'Web',
        purpose: '',
        features: [],
        dirs: ['w'],
        parent: null,
        depth: 0,
        crossCutting: false,
        formerly: [],
      },
      {
        id: 'harnesses',
        name: 'Harnesses',
        purpose: '',
        features: [],
        dirs: ['a/h'],
        parent: 'agents',
        depth: 1,
        crossCutting: false,
        formerly: [],
      },
      {
        id: 'sessions',
        name: 'Sessions',
        purpose: '',
        features: [],
        dirs: ['a/s'],
        parent: 'agents',
        depth: 1,
        crossCutting: false,
        formerly: [],
      },
    ],
  },
];

describe('filter options', () => {
  it('lists every status and kind with its count, in the list’s order', () => {
    expect(statusOptions(COUNTS).map((o) => [o.value, o.label, o.count])).toEqual([
      ['todo', 'To Do', 5],
      ['in_progress', 'In Progress', 1],
      ['done', 'Done', 0],
      ['canceled', 'Canceled', 0],
    ]);
    expect(kindOptions(COUNTS).map((o) => [o.value, o.count])).toEqual([
      ['initiative', 0],
      ['epic', 0],
      ['request', 4],
      ['bug', 2],
      ['tech_debt', 0],
    ]);
  });

  it('lists the areas in use and their ancestors as a tree, a parent counting each item once', () => {
    const area = (id: string) => ({ repositoryId: REPO, functionalAreaId: id });
    // RQ-22 names both children of Agents: counted once under it.
    const items = [
      row({ id: 'a', kind: 'request', functionalAreas: [area('harnesses'), area('sessions')] }),
      row({ id: 'b', kind: 'bug', functionalAreas: [area('harnesses')] }),
      row({ id: 'c', kind: 'bug', functionalAreas: [area('retired')] }),
    ];
    const options = areaOptions(REPOSITORIES, COUNTS, items, []);
    expect(options.map((o) => [o.label, o.depth, o.count])).toEqual([
      ['Agents', 0, 2],
      ['Harnesses', 1, 2],
      ['Sessions', 1, 1],
      ['retired', 0, 1],
    ]);
    expect(options[0]).toMatchObject({ value: `${REPO}:agents`, group: 'rogo-mvp' });
    expect(options[3]).toMatchObject({ description: 'not in the code map' });
    // Web is in no work item: not offered.
    expect(options.some((o) => o.label === 'Web')).toBe(false);
  });

  it('keeps a filtered area listed even when no work item names it', () => {
    const options = areaOptions(
      REPOSITORIES,
      { ...COUNTS, functionalArea: {} },
      [],
      [`${REPO}:web`],
    );
    expect(options.map((o) => [o.label, o.count])).toEqual([['Web', 0]]);
  });

  it('lists the projects under their products with their counts', () => {
    const options = projectOptions(
      [
        {
          id: 'prod',
          name: 'Rogo',
          projects: [
            { id: 'p1', name: 'rogo-mvp', repositories: [] },
            { id: 'p2', name: 'rogo-admin', repositories: [] },
          ],
        },
      ],
      COUNTS,
    );
    expect(options.map((o) => [o.group, o.label, o.count])).toEqual([
      ['Rogo', 'rogo-mvp', 3],
      ['Rogo', 'rogo-admin', 0],
    ]);
  });
});

describe('status presets and summaries', () => {
  it('names the presets, and every status or none as All', () => {
    expect(statusPreset(['in_progress', 'todo'])).toBe('open');
    expect(statusPreset(['done', 'canceled'])).toBe('closed');
    expect(statusPreset(['todo', 'in_progress', 'done', 'canceled'])).toBe('all');
    expect(statusPreset([])).toBe('all');
    expect(statusPreset(['todo'])).toBeNull();
  });

  it('summarises the chip', () => {
    expect(statusSummary(['todo', 'in_progress'])).toBe('Open');
    expect(statusSummary(['done', 'canceled'])).toBe('Closed');
    expect(statusSummary(['todo', 'done'])).toBe('To Do, Done');
    expect(statusSummary(['todo', 'in_progress', 'done'])).toBe('3 statuses');
    expect(kindSummary(['bug'])).toBe('Bug');
    expect(kindSummary(['bug', 'epic', 'request'])).toBe('3 types');
  });

  it('shows every status as the chip off', () => {
    expect(statusChipValues(['todo', 'in_progress', 'done', 'canceled'])).toEqual([]);
    expect(statusChipValues(['todo'])).toEqual(['todo']);
  });
});

const OPEN_VIEW: ListView = {
  statuses: ['todo', 'in_progress'],
  kinds: [],
  functionalAreas: [],
  projectIds: [],
  createdBy: [],
  q: '',
  folded: [],
};

describe('the view in the URL and in memory', () => {
  it('writes Open as nothing (the server’s default), and All in full', () => {
    expect(viewParams(OPEN_VIEW)).toEqual({
      status: null,
      kind: [],
      area: [],
      project: [],
      by: [],
      q: null,
      fold: [],
    });
    expect(viewParams({ ...OPEN_VIEW, statuses: [] })['status']).toEqual([
      'todo',
      'in_progress',
      'done',
      'canceled',
    ]);
    expect(viewParams({ ...OPEN_VIEW, statuses: ['done', 'todo'] })['status']).toEqual([
      'todo',
      'done',
    ]);
  });

  it('remembers the filters and folds as a query string, nothing as null', () => {
    expect(rememberedOf(OPEN_VIEW)).toBeNull();
    expect(rememberedOf({ ...OPEN_VIEW, kinds: ['bug', 'epic'], folded: ['bugs'] })).toBe(
      'kind=bug%2Cepic&fold=bugs',
    );
  });

  it('restores the remembered filters, and its folds only when the URL folds nothing', () => {
    expect(restoreUpdates('kind=bug&fold=bugs', false)).toEqual({ kind: ['bug'], fold: ['bugs'] });
    expect(restoreUpdates('kind=bug&fold=bugs', true)).toEqual({ kind: ['bug'] });
    expect(restoreUpdates(null, false)).toBeNull();
    expect(restoreUpdates('item=B-17', false)).toBeNull();
  });

  it('on a customer switch sets every key from the memory or clears it', () => {
    expect(switchUpdates('status=done')).toEqual({
      status: ['done'],
      kind: null,
      area: null,
      project: null,
      by: null,
      q: null,
      fold: null,
    });
  });

  it('keeps Created by under `by`, remembers it, and Reset clears it', () => {
    const bySystem: ListView = { ...OPEN_VIEW, createdBy: ['people', SYSTEM_A] };
    expect(viewParams(bySystem)['by']).toEqual(['people', SYSTEM_A]);
    expect(rememberedOf(bySystem)).toBe(`by=people%2C${SYSTEM_A}`);
    expect(restoreUpdates(`by=${SYSTEM_A}`, false)).toEqual({ by: [SYSTEM_A] });
    expect(canReset(bySystem)).toBe(true);
    expect(resetView(bySystem).createdBy).toEqual([]);
  });

  it('resets to Open with the folds kept; "Clear filters" shows every status', () => {
    const busy: ListView = {
      ...OPEN_VIEW,
      statuses: ['done'],
      kinds: ['bug'],
      q: 'login',
      folded: ['bugs'],
    };
    expect(canReset(busy)).toBe(true);
    expect(canReset(OPEN_VIEW)).toBe(false);
    expect(resetView(busy)).toEqual({ ...OPEN_VIEW, folded: ['bugs'] });
    expect(everythingView(busy).statuses).toEqual(['todo', 'in_progress', 'done', 'canceled']);
  });
});

describe('createdByOptions', () => {
  const list = {
    counts: { ...COUNTS, createdBy: { people: 7, [SYSTEM_A]: 2, [SYSTEM_B]: 1 } },
    names: {
      projects: {},
      functionalAreas: {},
      systems: { [SYSTEM_A]: { name: 'Postmortems' }, [SYSTEM_B]: { name: 'Pager alerts' } },
    },
  };

  it('offers People first, then each system by name under Systems, with its count', () => {
    expect(createdByOptions(list, [])).toEqual([
      { value: 'people', label: 'People', count: 7 },
      { value: SYSTEM_B, label: 'Pager alerts', group: 'Systems', count: 1 },
      { value: SYSTEM_A, label: 'Postmortems', group: 'Systems', count: 2 },
    ]);
  });

  it('offers People alone when no system filed anything, and keeps a system the URL names', () => {
    const none = {
      counts: { ...COUNTS, createdBy: { people: 3 } },
      names: { ...list.names, systems: {} },
    };
    expect(createdByOptions(none, [])).toEqual([{ value: 'people', label: 'People', count: 3 }]);
    expect(createdByOptions(none, [SYSTEM_A]).map((option) => option.value)).toEqual([
      'people',
      SYSTEM_A,
    ]);
  });

  it('sums up as the one choice, Systems for every system, else names or how many', () => {
    const options = createdByOptions(list, []);
    expect(createdBySummary(options, ['people'])).toBe('People');
    expect(createdBySummary(options, [SYSTEM_A])).toBe('Postmortems');
    expect(createdBySummary(options, [SYSTEM_A, SYSTEM_B])).toBe('Systems');
    expect(createdBySummary(options, ['people', SYSTEM_A])).toBe('People, Postmortems');
    expect(createdBySummary(options, ['people', SYSTEM_A, SYSTEM_B])).toBe('3 choices');
  });
});

describe('numberQuery', () => {
  it('finds a work item by its display number, a hash or a bare number', () => {
    expect(numberQuery('b-17', ROWS)).toBe('B-17');
    expect(numberQuery(' RQ-22 ', ROWS)).toBe('RQ-22');
    expect(numberQuery('#22', ROWS)).toBe('RQ-22');
    expect(numberQuery('7', ROWS)).toBe('E-7');
  });

  it('is null for words and for a number nobody has', () => {
    expect(numberQuery('login fails', ROWS)).toBeNull();
    expect(numberQuery('B-99', ROWS)).toBeNull();
    expect(numberQuery('', ROWS)).toBeNull();
  });
});
