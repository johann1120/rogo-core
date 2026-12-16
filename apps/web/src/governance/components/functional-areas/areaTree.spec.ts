// The functional area tree as the picker and the chips read it: paths, names
// that need their path, the order a tree is listed in, the cross-cutting
// split, and a chosen area that has left its map (decision 12).

import type { FunctionalArea, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  ancestorPath,
  areaKey,
  chosenKeys,
  currentIdsOf,
  FOLDED_DEPTH,
  foldsOf,
  isStale,
  levelOneOf,
  nameRepeats,
  oldestRefresh,
  pathOf,
  rechoose,
  resolveArea,
  spansRepositories,
  splitCrossCutting,
  treeOrder,
} from './areaTree';

const ROGO = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0001';
const AUDIT = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0002';
const GONE = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0009';

function area(id: string, name: string, over: Partial<FunctionalArea> = {}): FunctionalArea {
  return {
    id,
    name,
    purpose: `${name} purpose`,
    features: [],
    // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
    dirs: [id],
    parent: null,
    depth: 0,
    crossCutting: false,
    formerly: [],
    ...over,
  };
}

// In the store's order: shallowest first, so children come after every root.
const AREAS: FunctionalArea[] = [
  area('orchestration', 'Orchestration'),
  area('agents', 'Agents'),
  area('observability', 'Observability', { crossCutting: true }),
  area('workbench', 'Workbench'),
  area('agents-harness', 'Harnesses', { parent: 'agents', depth: 1 }),
  area('agents-sessions', 'Sessions', { parent: 'agents', depth: 1 }),
  area('workbench-sessions', 'Sessions', { parent: 'workbench', depth: 1 }),
  area('harness-dsh', 'dsh', { parent: 'agents-harness', depth: 2 }),
];

function repository(
  repositoryId: string,
  repositoryName: string,
  areas: FunctionalArea[],
  refreshedAt = '2026-09-27T10:00:00.000Z',
): RepositoryFunctionalAreas {
  return {
    repositoryId,
    repositoryName,
    hasCodeMap: areas.length > 0,
    areas,
    warnings: [],
    refreshedAt,
  };
}

const CATALOG = [repository(ROGO, 'rogo', AREAS), repository(AUDIT, 'audit', [])];

const ids = (list: readonly { id: string }[]) => list.map((a) => a.id);

describe('areaKey', () => {
  it('is the repository and the area, as the picker values and React keys use it', () => {
    expect(areaKey({ repositoryId: ROGO, functionalAreaId: 'agents' })).toBe(`${ROGO}:agents`);
  });
});

describe('pathOf', () => {
  it('walks up to the root, root first', () => {
    expect(ids(pathOf(AREAS, 'harness-dsh'))).toEqual(['agents', 'agents-harness', 'harness-dsh']);
    expect(ids(pathOf(AREAS, 'agents'))).toEqual(['agents']);
  });

  it('is empty for an id the map does not declare', () => {
    expect(pathOf(AREAS, 'retired')).toEqual([]);
  });

  it('stops at a parent that names itself as its own ancestor', () => {
    const loop = [area('a', 'A', { parent: 'b' }), area('b', 'B', { parent: 'a' })];
    expect(ids(pathOf(loop, 'a'))).toEqual(['b', 'a']);
  });
});

describe('ancestorPath', () => {
  it('names the areas above, root first, as a path; empty for a root or an unknown id', () => {
    expect(ancestorPath(AREAS, 'harness-dsh')).toBe('Agents › Harnesses');
    expect(ancestorPath(AREAS, 'agents-harness')).toBe('Agents');
    expect(ancestorPath(AREAS, 'agents')).toBe('');
    expect(ancestorPath(AREAS, 'retired')).toBe('');
  });
});

describe('nameRepeats', () => {
  it('is true when another area of the same map has the name, whatever its case', () => {
    expect(nameRepeats(AREAS, 'agents-sessions')).toBe(true);
    expect(nameRepeats(AREAS, 'workbench-sessions')).toBe(true);
    expect(nameRepeats([area('a', 'Billing'), area('b', ' billing ')], 'a')).toBe(true);
  });

  it('is false for a unique name and an unknown id', () => {
    expect(nameRepeats(AREAS, 'agents-harness')).toBe(false);
    expect(nameRepeats(AREAS, 'retired')).toBe(false);
  });
});

describe('treeOrder', () => {
  it('lists each parent before its children, siblings in the code map order', () => {
    expect(treeOrder(AREAS).map((row) => `${String(row.depth)}:${row.area.id}`)).toEqual([
      '0:orchestration',
      '0:agents',
      '1:agents-harness',
      '2:harness-dsh',
      '1:agents-sessions',
      '0:observability',
      '0:workbench',
      '1:workbench-sessions',
    ]);
  });

  it('makes an area whose parent is not in the list a root of it', () => {
    const part = AREAS.filter((a) => a.id !== 'agents');
    const rows = treeOrder(part);
    expect(rows.find((row) => row.area.id === 'agents-harness')?.depth).toBe(0);
    expect(rows.find((row) => row.area.id === 'harness-dsh')?.depth).toBe(1);
  });

  it('still lists every area of a map with a cycle in it, once', () => {
    const loop = [area('a', 'A', { parent: 'b' }), area('b', 'B', { parent: 'a' })];
    expect(treeOrder(loop).map((row) => row.area.id)).toEqual(['a', 'b']);
  });
});

// Plan step 4.3 (functional-area-hierarchy): a picker folds level 3 under its level 2.
describe('foldsOf', () => {
  it('folds each row at level 3 or deeper under its level 2 ancestor, and nothing else', () => {
    expect(FOLDED_DEPTH).toBe(2);
    const deep = [
      ...AREAS,
      area('dsh-wire', 'Wire', { parent: 'harness-dsh', depth: 3 }),
      area('workbench-tabs', 'Tabs', { parent: 'workbench-sessions', depth: 2 }),
    ];
    expect(Object.fromEntries(foldsOf(treeOrder(deep)))).toEqual({
      'harness-dsh': 'agents-harness',
      'dsh-wire': 'agents-harness',
      'workbench-tabs': 'workbench-sessions',
    });
  });

  it('reads the indent within the list: a part of a map folds by where it sits in it', () => {
    const part = AREAS.filter((a) => a.id !== 'agents');
    expect(foldsOf(treeOrder(part)).size).toBe(0);
  });
});

describe('splitCrossCutting', () => {
  it('puts the cross-cutting concerns apart, each list in the map order', () => {
    const { functional, crossCutting } = splitCrossCutting(AREAS);
    expect(ids(crossCutting)).toEqual(['observability']);
    expect(ids(functional)).toEqual(ids(AREAS.filter((a) => !a.crossCutting)));
  });
});

describe('isStale', () => {
  it('marks a chosen area its repository map no longer declares', () => {
    expect(isStale(CATALOG, { repositoryId: ROGO, functionalAreaId: 'retired' })).toBe(true);
    // A repository with no code map declares nothing, so every chosen area has gone.
    expect(isStale(CATALOG, { repositoryId: AUDIT, functionalAreaId: 'landing' })).toBe(true);
  });

  it('never marks one that is there, or one of a repository not in the catalog', () => {
    expect(isStale(CATALOG, { repositoryId: ROGO, functionalAreaId: 'agents' })).toBe(false);
    expect(isStale(CATALOG, { repositoryId: GONE, functionalAreaId: 'anything' })).toBe(false);
  });
});

describe('resolveArea', () => {
  it('names an area, with its path, id, repository and purpose on hover', () => {
    const resolved = resolveArea(CATALOG, {
      repositoryId: ROGO,
      functionalAreaId: 'agents-harness',
    });
    expect(resolved.label).toBe('Harnesses');
    expect(resolved.title).toBe('Agents › Harnesses (agents-harness) in rogo: Harnesses purpose');
    expect(resolved.repositoryName).toBe('rogo');
    expect(resolved.stale).toBe(false);
  });

  it('shows the path of a child whose name repeats in its map', () => {
    expect(
      resolveArea(CATALOG, { repositoryId: ROGO, functionalAreaId: 'agents-sessions' }).label,
    ).toBe('Agents › Sessions');
    expect(
      resolveArea(CATALOG, { repositoryId: ROGO, functionalAreaId: 'workbench-sessions' }).label,
    ).toBe('Workbench › Sessions');
  });

  it('keeps the id of an area that has gone, and says so', () => {
    const resolved = resolveArea(CATALOG, { repositoryId: ROGO, functionalAreaId: 'retired' });
    expect(resolved).toMatchObject({ label: 'retired', stale: true, area: null });
    expect(resolved.title).toBe('retired is no longer in rogo’s code map');
  });

  it('shows the bare id of a repository not in the catalog, unmarked', () => {
    expect(resolveArea(CATALOG, { repositoryId: GONE, functionalAreaId: 'billing' })).toMatchObject(
      {
        label: 'billing',
        title: 'billing',
        stale: false,
        repositoryName: null,
      },
    );
  });
});

// A chosen area of a repository, and the one a picker value names.
const at = (functionalAreaId: string, repositoryId = ROGO) => ({ repositoryId, functionalAreaId });
function byKey(key: string): { repositoryId: string; functionalAreaId: string } {
  const [repositoryId = '', functionalAreaId = ''] = key.split(':');
  return { repositoryId, functionalAreaId };
}
const ONLY_AGENTS = new Map([[`${ROGO}:agents`, at('agents')]]);

// Plan step 2.4 (functional-area-hierarchy): a chosen id the map has since renamed or split has
// not left it; it reads as what it became.
describe('levelOneOf', () => {
  it('rolls chosen areas up to their level-1 areas, each once, in the order chosen', () => {
    expect(
      levelOneOf(AREAS, ['harness-dsh', 'workbench-sessions', 'agents-sessions', 'workbench']),
    ).toEqual([
      { id: 'agents', beneath: ['harness-dsh', 'agents-sessions'] },
      { id: 'workbench', beneath: ['workbench-sessions', 'workbench'] },
    ]);
  });

  it('keeps an id the map does not know as its own entry', () => {
    expect(levelOneOf(AREAS, ['gone', 'agents-harness'])).toEqual([
      { id: 'gone', beneath: ['gone'] },
      { id: 'agents', beneath: ['agents-harness'] },
    ]);
  });

  it('rolls a former id up through what it became', () => {
    const renamed = [
      area('agents', 'Agents'),
      area('agents-harness', 'Harnesses', { parent: 'agents', depth: 1, formerly: ['runners'] }),
    ];
    expect(levelOneOf(renamed, ['runners'])).toEqual([{ id: 'agents', beneath: ['runners'] }]);
  });
});

describe('former ids', () => {
  const RENAMED = [
    repository(ROGO, 'rogo', [
      area('agents', 'Agents', { formerly: ['ai'] }),
      area('agents-harness', 'Harnesses', { parent: 'agents', depth: 1, formerly: ['runners'] }),
      area('agents-sessions', 'Sessions', { parent: 'agents', depth: 1, formerly: ['runners'] }),
    ]),
  ];

  it('currentIdsOf: itself while defined, else every area listing it, else none', () => {
    const areas = RENAMED[0]?.areas ?? [];
    expect(currentIdsOf(areas, 'agents')).toEqual(['agents']);
    expect(currentIdsOf(areas, 'ai')).toEqual(['agents']);
    expect(currentIdsOf(areas, 'runners')).toEqual(['agents-harness', 'agents-sessions']);
    expect(currentIdsOf(areas, 'retired')).toEqual([]);
  });

  it('a former id is not stale, and is named as what it became', () => {
    expect(isStale(RENAMED, { repositoryId: ROGO, functionalAreaId: 'ai' })).toBe(false);
    const renamed = resolveArea(RENAMED, { repositoryId: ROGO, functionalAreaId: 'ai' });
    expect(renamed).toMatchObject({ id: 'ai', label: 'Agents', stale: false });
    expect(renamed.area?.id).toBe('agents');
    expect(renamed.title).toBe('Agents (agents, formerly ai) in rogo: Agents purpose');
  });

  it('a split id is named as every part', () => {
    const split = resolveArea(RENAMED, { repositoryId: ROGO, functionalAreaId: 'runners' });
    expect(split).toMatchObject({ label: 'Harnesses, Sessions', stale: false });
    expect(split.title).toBe(
      'Harnesses, Sessions (agents-harness, agents-sessions, formerly runners) in rogo',
    );
  });

  // Plan step 4.3: a picker ticks the row of what a former id became.
  it('chosenKeys: a former id ticks what it became, every part of a split; others tick themselves, once', () => {
    expect(
      chosenKeys(RENAMED, [at('ai'), at('runners'), at('agents'), at('retired'), at('x', GONE)]),
    ).toEqual([
      `${ROGO}:agents`,
      `${ROGO}:agents-harness`,
      `${ROGO}:agents-sessions`,
      `${ROGO}:retired`,
      `${GONE}:x`,
    ]);
  });

  it('rechoose: a former id stays unrewritten while what it ticks is picked; a new pick joins the end', () => {
    const chosen = [at('ai'), at('runners'), at('retired')];
    const keys = chosenKeys(RENAMED, chosen);
    expect(rechoose(RENAMED, chosen, keys, byKey)).toEqual(chosen);
    expect(rechoose(RENAMED, chosen, [...keys, `${ROGO}:workbench`], byKey)).toEqual([
      ...chosen,
      at('workbench'),
    ]);
  });

  it('rechoose: unpicking what a former id became drops it; unpicking one part of a split keeps the rest', () => {
    const chosen = [at('ai'), at('runners'), at('retired')];
    const without = (key: string) => chosenKeys(RENAMED, chosen).filter((k) => k !== key);
    expect(rechoose(RENAMED, chosen, without(`${ROGO}:agents`), byKey)).toEqual([
      at('runners'),
      at('retired'),
    ]);
    expect(rechoose(RENAMED, chosen, without(`${ROGO}:agents-harness`), byKey)).toEqual([
      at('ai'),
      at('agents-sessions'),
      at('retired'),
    ]);
    expect(rechoose(RENAMED, chosen, without(`${ROGO}:retired`), byKey)).toEqual([
      at('ai'),
      at('runners'),
    ]);
  });

  it('rechoose: a key nothing resolves is dropped, and an area is never listed twice', () => {
    expect(
      rechoose(RENAMED, [], ['nowhere', `${ROGO}:agents`], (key) => ONLY_AGENTS.get(key)),
    ).toEqual([at('agents')]);
    expect(
      rechoose(RENAMED, [at('runners'), at('agents-sessions')], [`${ROGO}:agents-sessions`], byKey),
    ).toEqual([at('agents-sessions')]);
  });
});

describe('spansRepositories', () => {
  it('is true only when the areas come from more than one repository', () => {
    const agents = { repositoryId: ROGO, functionalAreaId: 'agents' };
    expect(spansRepositories([agents, { repositoryId: ROGO, functionalAreaId: 'workbench' }])).toBe(
      false,
    );
    expect(spansRepositories([agents, { repositoryId: AUDIT, functionalAreaId: 'landing' }])).toBe(
      true,
    );
  });
});

describe('oldestRefresh', () => {
  it('is the least recent refresh, so the footer never overstates how fresh the list is', () => {
    expect(
      oldestRefresh([
        repository(ROGO, 'rogo', [], '2026-09-27T10:05:00.000Z'),
        repository(AUDIT, 'audit', [], '2026-09-27T09:55:00.000Z'),
      ]),
    ).toBe('2026-09-27T09:55:00.000Z');
    expect(oldestRefresh([])).toBeNull();
  });
});
