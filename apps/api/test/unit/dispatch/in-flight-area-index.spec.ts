// What open work touches a functional area
// (_plans/initiatives-and-epics/detailed-design-stage3.md, chunk 5): the area
// index and the question over it, pure. Targets, declared and changed; a CR
// that declared and changed an area is one touch; a parent covers its
// children and not its siblings, and a child meets its parents (step 2.2); a
// cross-cutting area; a repository with no code map. Placing files in areas (superseded phases and pipeline files left
// out) is the CR workflow's, proved with PipelineView.

import { describe, expect, it } from 'vitest';

import {
  type AreaNode,
  areaIndex,
  areaRows,
  areasUnder,
  repositoryCount,
  type TouchingChangeRequest,
  touching,
  treeOrder,
} from '../../../src/dispatch/core/in-flight/area-index.js';

const REPO = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const WI = '00000000-0000-4000-8000-0000000000a1';
const CR1 = '00000000-0000-4000-8000-0000000000c1';
const CR2 = '00000000-0000-4000-8000-0000000000c2';
const CR3 = '00000000-0000-4000-8000-0000000000c3';

const node = (id: string, parent: string | null = null, crossCutting = false): AreaNode => ({
  id,
  name: id,
  parent,
  depth: parent === null ? 0 : 1,
  crossCutting,
});

// orchestration ⊃ scheduler; api a sibling; observability cross-cutting.
const AREAS: AreaNode[] = [
  node('observability', null, true),
  node('orchestration'),
  node('scheduler', 'orchestration'),
  node('api'),
];

function cr(
  id: string,
  declared: string[],
  changed: [string, number, boolean?][] = [],
  unclaimed = 0,
  repositoryId = REPO,
): TouchingChangeRequest {
  return {
    id,
    repositoryId,
    areas: {
      declared,
      changed: changed.map(([areaId, files, undeclared]) => ({
        areaId,
        files,
        undeclared: undeclared ?? false,
      })),
      unclaimed,
    },
  };
}

const workItem = {
  workItemId: WI,
  targets: [{ repositoryId: REPO, functionalAreaId: 'orchestration' }],
};

describe('the tree', () => {
  it('puts each area under its parent and cross-cutting ones last', () => {
    expect(treeOrder(AREAS).map((a) => a.id)).toEqual([
      'orchestration',
      'scheduler',
      'api',
      'observability',
    ]);
  });

  it('reads the areas under an area at any depth', () => {
    const deep = [...AREAS, node('queue', 'scheduler')];
    expect(areasUnder(deep, 'orchestration')).toEqual(['scheduler', 'queue']);
    expect(areasUnder(deep, 'api')).toEqual([]);
  });
});

describe('areaIndex', () => {
  it('records targets, declared and changed, one touch for declared and changed', () => {
    const index = areaIndex([workItem], [cr(CR1, ['orchestration'], [['orchestration', 3]])]);
    expect(index.touches.get(`${REPO}:orchestration`)).toEqual([
      { kind: 'work_item', id: WI, how: 'targets' },
      { kind: 'change_request', id: CR1, how: 'changed', files: 3, undeclared: false },
    ]);
  });

  it('keeps a change in an area not declared as a fact', () => {
    const index = areaIndex([], [cr(CR1, ['api'], [['scheduler', 2, true]])]);
    expect(index.touches.get(`${REPO}:scheduler`)).toEqual([
      { kind: 'change_request', id: CR1, how: 'changed', files: 2, undeclared: true },
    ]);
    expect(index.touches.get(`${REPO}:api`)).toEqual([
      { kind: 'change_request', id: CR1, how: 'declared' },
    ]);
  });

  it('keeps files no area claims per repository', () => {
    const index = areaIndex([], [cr(CR1, [], [], 4)]);
    expect(index.unclaimed.get(REPO)).toEqual([{ id: CR1, files: 4 }]);
  });
});

describe('touching', () => {
  const index = areaIndex(
    [workItem],
    [
      // Declared the parent, changed only the child.
      cr(CR1, ['orchestration'], [['scheduler', 5]]),
      // Declared the child, nothing committed yet.
      cr(CR2, ['scheduler']),
      // A sibling, and a cross-cutting area.
      cr(
        CR3,
        ['api'],
        [
          ['api', 1],
          ['observability', 2, true],
        ],
      ),
    ],
  );

  it('asked of a parent, covers its children and not its siblings', () => {
    expect(touching(index, REPO, 'orchestration', AREAS)).toEqual({
      targets: [{ id: WI, through: ['orchestration'] }],
      changed: [{ id: CR1, files: [{ areaId: 'scheduler', files: 5, undeclared: false }] }],
      declared: [{ id: CR2, through: ['scheduler'] }],
      unclaimed: [],
    });
  });

  // Step 2.2 (_plans/functional-areas/functional-area-hierarchy.md): the question meets, so
  // work on the parent touches the child too (it was "sees only the child" before).
  it('asked of the child, sees the child and what touches the areas above it', () => {
    expect(touching(index, REPO, 'scheduler', AREAS)).toEqual({
      targets: [{ id: WI, through: ['orchestration'] }],
      changed: [{ id: CR1, files: [{ areaId: 'scheduler', files: 5, undeclared: false }] }],
      declared: [{ id: CR2, through: ['scheduler'] }],
      unclaimed: [],
    });
  });

  it('asked of a child, lists the areas it is touched through: itself, under it, then above', () => {
    const deep = [...AREAS, node('queue', 'scheduler')];
    const both = areaIndex(
      [],
      [cr(CR1, ['orchestration']), cr(CR2, ['queue']), cr(CR3, ['scheduler', 'orchestration'])],
    );
    // Work in the order its first area is met.
    expect(touching(both, REPO, 'scheduler', deep).declared).toEqual([
      { id: CR3, through: ['scheduler', 'orchestration'] },
      { id: CR2, through: ['queue'] },
      { id: CR1, through: ['orchestration'] },
    ]);
    // A sibling of an ancestor is not met.
    expect(touching(both, REPO, 'api', deep).declared).toEqual([]);
  });

  it('asked of a cross-cutting area, sees what changed there', () => {
    expect(touching(index, REPO, 'observability', AREAS).changed).toEqual([
      { id: CR3, files: [{ areaId: 'observability', files: 2, undeclared: true }] },
    ]);
  });

  it('asked of the whole repository, adds what no area claims', () => {
    const withUnclaimed = areaIndex([], [cr(CR1, [], [['api', 1]], 3)]);
    const answer = touching(withUnclaimed, REPO, null, AREAS);
    expect(answer.changed.map((c) => c.id)).toEqual([CR1]);
    expect(answer.unclaimed).toEqual([{ id: CR1, files: 3 }]);
    expect(touching(withUnclaimed, REPO, 'api', AREAS).unclaimed).toEqual([]);
  });

  it('answers nothing for a repository with no code map', () => {
    expect(touching(index, OTHER, null, [])).toEqual({
      targets: [],
      changed: [],
      declared: [],
      unclaimed: [],
    });
  });
});

describe('areaRows', () => {
  it('counts distinct work in an area and under it, touches its own only', () => {
    const index = areaIndex(
      [workItem],
      [cr(CR1, ['orchestration'], [['scheduler', 5]]), cr(CR2, ['scheduler'])],
    );
    const rows = areaRows(index, REPO, AREAS);
    const orchestration = rows.find((r) => r.id === 'orchestration');
    const scheduler = rows.find((r) => r.id === 'scheduler');
    // WI and CR1 on the parent; CR1 and CR2 under it: three pieces of work.
    expect(orchestration?.count).toBe(3);
    expect(orchestration?.touches.map((t) => t.id)).toEqual([WI, CR1]);
    expect(scheduler?.count).toBe(2);
    expect(rows.find((r) => r.id === 'api')?.count).toBe(0);
    expect(repositoryCount(index, REPO)).toBe(3);
    expect(repositoryCount(index, OTHER)).toBe(0);
  });
});
