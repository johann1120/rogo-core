// The functional area store's tree (_plans/functional-areas/functional-area-hierarchy.md,
// steps 2.2 and 2.4): `areaTreeOf` carries each definition's former ids and the map's
// `invalid` and `hubs`; the walks over a tree (`treeAncestorsOf`, `treeDescendantsOf`,
// `treeMeet`) answer as hierarchy.ts does over an index, validated and cycle-safe;
// `resolveTreeIds` resolves former ids as `resolveIds` does; `instructionsFor` resolves former
// ids on both sides.

import { describe, expect, it } from 'vitest';

import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  type AreaTree,
  areaTreeOf,
  instructionsFor,
  type RepositoryAreaMap,
  resolveTreeIds,
  treeAncestorsOf,
  treeDescendantsOf,
  treeMeet,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  meet,
  resolveIds,
} from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import { compileDocumentIndexFromFiles } from '../../../src/governance/core/document-driven-governance/compile.js';

function doc(id: string, extra: string): string {
  return `---\nid: ${id}\ntitle: ${id}\ndescription: A document.\nkind: reference\nstatus: active\nconcerns: [correctness]\n${extra}\n---\nBody.\n`;
}

// money ⊃ billing ⊃ invoicing, money ⊃ refunds; billing was `payments`; `returns` split into
// refunds and invoicing; shared cuts across. A hub, and documents still bound to old ids.
const FILES = new Map([
  [
    '_rogo/functional-area-list.yaml',
    [
      'functionalAreas:',
      '  - { id: money, name: Money, purpose: Paid. }',
      '  - { id: billing, name: Billing, purpose: In., parent: money, formerly: [payments] }',
      '  - { id: invoicing, name: Invoicing, purpose: Bills., parent: billing, formerly: [returns] }',
      '  - { id: refunds, name: Refunds, purpose: Back., parent: money, formerly: [returns] }',
      '  - { id: shared, name: Shared, purpose: Kernel., crossCutting: true }',
      'hubs: [src/wiring.ts]',
      '',
    ].join('\n'),
  ],
  ['_rogo/policy.yaml', 'functionalAreas: [shared]\n'],
  ['billing/_rogo/policy.yaml', 'functionalAreas: [billing]\n'],
  ['refunds/_rogo/policy.yaml', 'functionalAreas: [refunds]\n'],
  [
    '_rogo/on-payments.md',
    doc('on-payments', 'activities:\n  similar_work: On payments.\nfunctionalAreas: [payments]'),
  ],
  [
    '_rogo/on-refunds.md',
    doc('on-refunds', 'activities:\n  similar_work: On refunds.\nfunctionalAreas: [refunds]'),
  ],
]);

async function map(files: ReadonlyMap<string, string> = FILES): Promise<RepositoryAreaMap> {
  const paths = [...files.keys()];
  const read = (p: string) => Promise.resolve(files.get(p) ?? null);
  return {
    repositoryId: 'r1',
    index: await compileAreaIndexFromFiles(paths, read),
    documents: await compileDocumentIndexFromFiles(paths, read),
    headSha: null,
    refreshedAt: new Date(0),
  };
}

describe('areaTreeOf', () => {
  it('carries every definition with its former ids, and the map’s validity and hubs', async () => {
    const tree = areaTreeOf(await map());
    expect(tree.areas.map((a) => [a.id, a.parent, a.formerly])).toEqual([
      ['money', null, []],
      ['billing', 'money', ['payments']],
      ['invoicing', 'billing', ['returns']],
      ['refunds', 'money', ['returns']],
      ['shared', null, []],
    ]);
    expect(tree).toMatchObject({ hasCodeMap: true, invalid: false, hubs: ['src/wiring.ts'] });
  });

  it('a broken central list is a code map, invalid, with no areas', async () => {
    const tree = areaTreeOf(
      await map(new Map([['_rogo/functional-area-list.yaml', 'functionalAreas: [\n']])),
    );
    expect(tree).toMatchObject({ hasCodeMap: true, invalid: true, areas: [] });
  });

  it('the old format: valid, no former ids, no hubs', async () => {
    const tree = areaTreeOf(
      await map(new Map([['a/_rogo/policy.yaml', 'functionalArea: a\nname: A\npurpose: Aye.\n']])),
    );
    expect(tree).toMatchObject({ hasCodeMap: true, invalid: false, hubs: [] });
    expect(tree.areas.map((a) => a.formerly)).toEqual([[]]);
  });
});

const node = (id: string, parent: string | null) => ({ id, parent });

describe('walks over a tree', () => {
  it('answer as hierarchy.ts does over the index', async () => {
    const m = await map();
    const tree = areaTreeOf(m);
    expect(treeAncestorsOf(tree, 'invoicing')).toEqual(['billing', 'money']);
    expect(treeDescendantsOf(tree, 'money')).toEqual(['billing', 'refunds', 'invoicing']);
    for (const [a, b] of [
      ['invoicing', 'money'],
      ['money', 'invoicing'],
      ['invoicing', 'refunds'],
      ['billing', 'shared'],
    ] as const) {
      expect(treeMeet(tree, a, b), `${a} ~ ${b}`).toBe(meet(m.index, a, b));
    }
    expect(treeMeet(tree, 'invoicing', 'refunds')).toBe(false);
  });

  it('are validated and cycle-safe whatever a tree holds', () => {
    const looping = { areas: [node('a', 'b'), node('b', 'a'), node('c', 'ghost')] };
    expect(treeAncestorsOf(looping, 'a')).toEqual(['b']);
    expect(treeDescendantsOf(looping, 'a')).toEqual(['b']);
    expect(treeMeet(looping, 'a', 'b')).toBe(true);
    // A parent the tree does not define is no parent.
    expect(treeAncestorsOf(looping, 'c')).toEqual([]);
    expect(treeAncestorsOf(null, 'a')).toEqual([]);
    expect(treeMeet(undefined, 'a', 'a')).toBe(true);
  });
});

describe('resolveTreeIds', () => {
  it('resolves as resolveIds does: current stays, former becomes every part, unknown stays', async () => {
    const m = await map();
    const tree: AreaTree = areaTreeOf(m);
    const ids = ['billing', 'payments', 'returns', 'gone', 'payments'];
    expect(resolveTreeIds(tree, ids)).toEqual(['billing', 'invoicing', 'refunds', 'gone']);
    expect(resolveTreeIds(tree, ids)).toEqual(resolveIds(m.index, ids));
    expect(resolveTreeIds(null, ['payments'])).toEqual(['payments']);
  });
});

describe('instructionsFor — former ids', () => {
  it('a former id asked for reaches what it became, and above it', async () => {
    // `returns` is refunds and invoicing now; invoicing sits under billing (once payments).
    expect(instructionsFor(await map(), 'similar_work', ['returns'])).toEqual([
      'On payments.',
      'On refunds.',
    ]);
  });

  it('a document still bound to a former id reaches the area it became', async () => {
    expect(instructionsFor(await map(), 'similar_work', ['billing'])).toEqual(['On payments.']);
    expect(instructionsFor(await map(), 'similar_work', ['money'])).toEqual([]);
  });
});
