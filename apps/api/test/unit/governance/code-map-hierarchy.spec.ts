// The functional-area hierarchy (_plans/functional-areas/functional-area-hierarchy.md, Phase 2,
// step 2.2): one traversal over the compiled definitions — ancestors, descendants, meet, former
// ids — and descendant coverage: a functional area covers its own folders and its descendants',
// and a folderless one covers its nearest ancestor's. `filesForAreas`, `coveredLabels`,
// `declaredAreas`, the tree and "unclaimed" all read it.

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  compileAreaIndexFromFiles,
  FUNCTIONAL_AREA_LIST_PATH,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { areaListLines } from '../../../src/governance/core/code-map-driven-governance/brief.js';
import { areaTreeOf } from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  ancestorsOf,
  coverageOf,
  coveredLabels,
  definitionsOf,
  descendantsOf,
  meet,
  meetingIds,
  resolveIds,
} from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import {
  declaredAreas,
  filesForAreas,
  knownAreaIds,
  resolveLabels,
  unclaimedFiles,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';

const LIST = `functionalAreas:
  - id: shared
    name: Shared
    purpose: Code every functional area leans on.
    crossCutting: true
  - id: billing
    name: Billing
    purpose: Money in.
  - id: invoicing
    name: Invoicing
    purpose: Raising invoices.
    parent: billing
    formerly: [invoices]
  - id: invoice-pdf
    name: Invoice PDF
    purpose: Rendering an invoice.
    parent: invoicing
  - id: payments
    name: Payments
    purpose: Taking payment.
    parent: billing
    formerly: [money]
  - id: refunds
    name: Refunds
    purpose: Giving money back.
    parent: billing
    formerly: [money]
`;

// `billing` is a grouping node (no folder of its own), `invoice-pdf` a folderless leaf,
// `invoicing` spans two folders, `refunds` is carved out under `payments`' folder, `src` keeps
// `shared` to its own loose files.
const POLICIES: Record<string, string> = {
  '_rogo/policy.yaml': 'functionalArea: shared\n',
  'src/_rogo/policy.yaml': 'functionalArea: shared\ncoversSubfolders: false\n',
  'server/invoicing/_rogo/policy.yaml':
    'functionalAreas: [invoicing]\nrigor: minimal\nmaturity: mature\nrisk: low\n',
  'web/invoicing/_rogo/policy.yaml': 'functionalArea: invoicing\nmaturity: mature\nrisk: high\n',
  'server/payments/_rogo/policy.yaml':
    'functionalAreas: [payments]\nsensitivity: human-required\nrigor: full\ncontractSurface: true\nmaturity: legacy\n',
  'server/payments/refunds/_rogo/policy.yaml': 'functionalArea: refunds\n',
};

const FILES = [
  'README.md',
  'docs/guide.md',
  'server/invoicing/create.ts',
  'web/invoicing/page.tsx',
  'server/payments/charge.ts',
  'server/payments/internal/ledger.ts',
  'server/payments/refunds/refund.ts',
  'src/wiring.ts',
  'src/new/thing.ts',
];

function compile(files: Record<string, string>): Promise<CompiledAreaIndex> {
  const map = new Map(Object.entries(files));
  return compileAreaIndexFromFiles([...map.keys()], (rel) => Promise.resolve(map.get(rel) ?? null));
}

function central(): Promise<CompiledAreaIndex> {
  return compile({ [FUNCTIONAL_AREA_LIST_PATH]: LIST, ...POLICIES });
}

describe('the tree', () => {
  it('walks up nearest first and down breadth first, through a grouping node', async () => {
    const index = await central();
    expect(index.errors).toEqual([]);
    expect(ancestorsOf(index, 'invoice-pdf')).toEqual(['invoicing', 'billing']);
    expect(descendantsOf(index, 'billing')).toEqual([
      'invoicing',
      'payments',
      'refunds',
      'invoice-pdf',
    ]);
    expect(descendantsOf(index, 'invoice-pdf')).toEqual([]);
    expect(ancestorsOf(index, 'unknown')).toEqual([]);
    expect(descendantsOf(index, 'unknown')).toEqual([]);
  });

  it('meet: the same, or one above the other — never siblings', async () => {
    const index = await central();
    expect(meet(index, 'invoicing', 'invoicing')).toBe(true);
    expect(meet(index, 'billing', 'invoice-pdf')).toBe(true);
    expect(meet(index, 'invoice-pdf', 'billing')).toBe(true);
    expect(meet(index, 'invoicing', 'payments')).toBe(false);
    expect(meet(index, 'shared', 'billing')).toBe(false);
  });

  it('a grouping node is a functional area like any other: defined, known, in the tree', async () => {
    const index = await central();
    expect(definitionsOf(index).find((d) => d.id === 'billing')).toMatchObject({ dirs: [] });
    expect(knownAreaIds(index)).toContain('billing');
    const map = {
      repositoryId: 'repo-1',
      index,
      documents: { documents: [], warnings: [] },
      headSha: null,
      refreshedAt: new Date(0),
    };
    const tree = areaTreeOf(map);
    expect(tree.areas.map((a) => [a.id, a.name, a.parent, a.depth, a.crossCutting])).toEqual([
      ['shared', 'Shared', null, 0, true],
      ['billing', 'Billing', null, 0, false],
      ['invoicing', 'Invoicing', 'billing', 1, false],
      ['invoice-pdf', 'Invoice PDF', 'invoicing', 2, false],
      ['payments', 'Payments', 'billing', 1, false],
      ['refunds', 'Refunds', 'billing', 1, false],
    ]);
    expect(tree.hasCodeMap).toBe(true);
    expect(tree.refreshedAt).toBe(new Date(0).toISOString());
  });

  it('is cycle-safe whatever an index holds', () => {
    // A hand-built index whose definitions loop — the compiler never produces one.
    const looping: CompiledAreaIndex = {
      ...emptyIndex('central'),
      definitions: [definition('a', 'b'), definition('b', 'a')],
    };
    expect(ancestorsOf(looping, 'a')).toEqual(['b']);
    expect(descendantsOf(looping, 'a')).toEqual(['b']);
    expect(meet(looping, 'a', 'b')).toBe(true);
  });
});

describe('former ids', () => {
  it('resolveIds: a current id stays, a former one becomes every entry listing it, an unknown one stays', async () => {
    const index = await central();
    expect(resolveIds(index, ['invoicing', 'invoices', 'money', 'ghost', 'invoicing'])).toEqual([
      'invoicing',
      'payments',
      'refunds',
      'ghost',
    ]);
  });

  it('meetingIds: each id resolved, then itself, its ancestors and its descendants — former ids on request', async () => {
    const index = await central();
    expect(meetingIds(index, ['invoices', 'ghost'])).toEqual([
      'invoicing',
      'billing',
      'invoice-pdf',
      'ghost',
    ]);
    expect(meetingIds(index, ['payments', 'invoicing'])).toEqual([
      'payments',
      'billing',
      'invoicing',
      'invoice-pdf',
    ]);
    expect(meetingIds(index, ['money'], { withFormer: true })).toEqual([
      'payments',
      'billing',
      'refunds',
      'money',
    ]);
    // Every id reached brings its former ids: billing's subtree is not reached from `payments`.
    expect(meetingIds(index, ['invoice-pdf'], { withFormer: true })).toEqual([
      'invoice-pdf',
      'invoicing',
      'billing',
      'invoices',
    ]);
    expect(meetingIds(index, [])).toEqual([]);
  });

  it('knownAreaIds lists them: an old id is still a known one', async () => {
    const index = await central();
    expect(knownAreaIds(index)).toEqual([
      'shared',
      'billing',
      'invoicing',
      'invoice-pdf',
      'payments',
      'refunds',
      'invoices',
      'money',
    ]);
  });
});

describe('coverage — a functional area is its own folders plus its descendants’', () => {
  it('coverageOf: a parent covers its descendants; a folderless leaf its nearest ancestor’s', async () => {
    const index = await central();
    expect(coverageOf(index, 'billing')).toEqual([
      'server/invoicing',
      'server/payments',
      'web/invoicing',
      'server/payments/refunds',
    ]);
    expect(coverageOf(index, 'invoicing')).toEqual(['server/invoicing', 'web/invoicing']);
    expect(coverageOf(index, 'invoice-pdf')).toEqual(['server/invoicing', 'web/invoicing']);
    // A folder carved out for a sibling is not part of it.
    expect(coverageOf(index, 'payments')).toEqual(['server/payments']);
    expect(coverageOf(index, 'shared')).toEqual(['', 'src']);
    expect(coverageOf(index, 'unknown')).toEqual([]);
  });

  it('filesForAreas reads coverage: descendants, the folderless fallback, former ids, coversSubfolders', async () => {
    const index = await central();
    expect(filesForAreas(index, ['billing'], FILES)).toEqual([
      'server/invoicing/create.ts',
      'web/invoicing/page.tsx',
      'server/payments/charge.ts',
      'server/payments/internal/ledger.ts',
      'server/payments/refunds/refund.ts',
    ]);
    expect(filesForAreas(index, ['invoice-pdf'], FILES)).toEqual([
      'server/invoicing/create.ts',
      'web/invoicing/page.tsx',
    ]);
    expect(filesForAreas(index, ['money'], FILES)).toEqual([
      'server/payments/charge.ts',
      'server/payments/internal/ledger.ts',
      'server/payments/refunds/refund.ts',
    ]);
    expect(filesForAreas(index, ['invoices'], FILES)).toEqual(
      filesForAreas(index, ['invoicing'], FILES),
    );
    // `src/` keeps `shared` to its own files: `src/new/` is not shared code.
    expect(filesForAreas(index, ['shared'], FILES)).toEqual([
      'README.md',
      'docs/guide.md',
      'src/wiring.ts',
    ]);
    expect(filesForAreas(index, ['ghost'], FILES)).toEqual([]);
  });

  it('coveredLabels: the strictest floors and the highest risk over everything covered', async () => {
    const index = await central();
    expect(coveredLabels(index, 'invoicing')).toEqual({
      sensitivity: 'normal',
      rigor: 'minimal',
      maturity: 'mature',
      contractSurface: false,
      risk: 'high',
    });
    // The grouping node answers to all three of its children; maturity disagrees, so none.
    expect(coveredLabels(index, 'billing')).toEqual({
      sensitivity: 'human-required',
      rigor: 'full',
      maturity: null,
      contractSurface: true,
      risk: 'high',
    });
    // A folderless leaf answers to its nearest ancestor with folders.
    expect(coveredLabels(index, 'invoice-pdf')).toEqual(coveredLabels(index, 'invoicing'));
    expect(coveredLabels(index, 'unknown')).toBeNull();
  });

  it('coveredLabels with a parent and a child labelled differently: the parent takes the child’s floor', async () => {
    const index = await compile({
      [FUNCTIONAL_AREA_LIST_PATH]: LIST,
      'server/invoicing/_rogo/policy.yaml':
        'functionalArea: invoicing\nrigor: minimal\nmaturity: mature\nrisk: low\n',
      'server/invoicing/pdf/_rogo/policy.yaml':
        'functionalArea: invoice-pdf\nrigor: full\nsensitivity: critical\nrisk: medium\n',
    });
    expect(coveredLabels(index, 'invoicing')).toEqual({
      sensitivity: 'critical',
      rigor: 'full',
      maturity: 'mature',
      contractSurface: false,
      risk: 'medium',
    });
    // The child alone: its own folder, the parent's floors not part of it except as inherited.
    expect(coveredLabels(index, 'invoice-pdf')).toEqual({
      sensitivity: 'critical',
      rigor: 'full',
      maturity: 'mature',
      contractSurface: false,
      risk: 'medium',
    });
    expect(filesForAreas(index, ['invoicing'], ['server/invoicing/pdf/render.ts'])).toEqual([
      'server/invoicing/pdf/render.ts',
    ]);
    expect(filesForAreas(index, ['invoice-pdf'], ['server/invoicing/total.ts'])).toEqual([]);
  });
});

describe('unclaimed — central format', () => {
  it('a file the root’s own policy governs is unclaimed, even though the root names `shared`', async () => {
    const index = await central();
    expect(resolveLabels(index, 'README.md')).toMatchObject({
      areas: ['shared'],
      area: 'shared',
      unclaimed: true,
    });
    expect(resolveLabels(index, 'server/invoicing/create.ts').unclaimed).toBe(false);
    expect(resolveLabels(index, 'src/wiring.ts').unclaimed).toBe(false);
    expect(unclaimedFiles(index, FILES)).toEqual([
      'README.md',
      'docs/guide.md',
      'src/new/thing.ts',
    ]);
  });

  it('the old format keeps its rule: a file is unclaimed only when no functional area claims it', async () => {
    const index = await compile({
      '_rogo/policy.yaml': 'functionalArea: app\nname: App\npurpose: Root.\n',
    });
    expect(resolveLabels(index, 'README.md')).toMatchObject({ area: 'app', unclaimed: false });
    expect(unclaimedFiles(index, ['README.md'])).toEqual([]);
  });
});

describe('declaredAreas — central format', () => {
  it('is one entry per definition in the list’s order, folderless ones included', async () => {
    const index = await central();
    expect(declaredAreas(index).map((a) => [a.area, a.dir, a.dirs])).toEqual([
      ['shared', '', ['', 'src']],
      ['billing', '', []],
      ['invoicing', 'server/invoicing', ['server/invoicing', 'web/invoicing']],
      ['invoice-pdf', '', []],
      ['payments', 'server/payments', ['server/payments']],
      ['refunds', 'server/payments/refunds', ['server/payments/refunds']],
    ]);
  });

  it('labels: its first folder’s, or a folderless one’s nearest ancestor’s with a folder', async () => {
    const index = await central();
    const byId = new Map(declaredAreas(index).map((a) => [a.area, a]));
    expect(byId.get('invoice-pdf')).toMatchObject({
      name: 'Invoice PDF',
      parent: 'invoicing',
      depth: 2,
      sourceFile: FUNCTIONAL_AREA_LIST_PATH,
      rigor: 'minimal',
      risk: 'low',
    });
    // Nothing above the grouping node has a folder: the floors' own bottom.
    expect(byId.get('billing')).toMatchObject({
      sensitivity: 'normal',
      rigor: null,
      risk: null,
      contractSurface: false,
    });
    expect(byId.get('refunds')).toMatchObject({ sensitivity: 'human-required', rigor: 'full' });
  });
});

// The analyst's list (brief.ts `areaListLines`): a functional area with no folder of its own
// prints no folder parenthetical; the indentation says where it belongs.
describe('areaListLines — central format', () => {
  it('a folderless entry prints no folder; level 3 by name only', async () => {
    const index = await central();
    expect(areaListLines(index)).toEqual([
      '- `shared` — Shared (the repository root, src/): Code every functional area leans on. [cross-cutting]',
      '- `billing` — Billing: Money in.',
      '  - `invoicing` — Invoicing (server/invoicing/, web/invoicing/): Raising invoices.',
      '    - `invoice-pdf` — Invoice PDF',
      '  - `payments` — Payments (server/payments/): Taking payment.',
      '  - `refunds` — Refunds (server/payments/refunds/): Giving money back.',
    ]);
  });
});

describe('the old format — the same traversal over derived definitions', () => {
  const OLD = {
    '_rogo/policy.yaml': 'functionalArea: app\nname: App\npurpose: Root.\n',
    'billing/_rogo/policy.yaml':
      'functionalArea: billing\nname: Billing\npurpose: Money.\nparent: app\nrigor: minimal\n',
    'reports/_rogo/policy.yaml':
      'functionalArea: reports\nname: Reports\npurpose: Reporting.\nparent: billing\nrigor: full\n',
  };

  it('a parent covers its descendants’ folders, wherever they sit', async () => {
    const index = await compile(OLD);
    expect(descendantsOf(index, 'app')).toEqual(['billing', 'reports']);
    expect(filesForAreas(index, ['billing'], ['billing/a.ts', 'reports/b.ts', 'c.ts'])).toEqual([
      'billing/a.ts',
      'reports/b.ts',
    ]);
    expect(coveredLabels(index, 'billing')?.rigor).toBe('full');
  });

  it('an index built by hand, with no definitions, derives them from its folders', async () => {
    const compiled = await compile(OLD);
    const byHand: CompiledAreaIndex = {
      ...compiled,
      definitions: [],
      // Fixtures written before `areas` existed set only `area`.
      areas: compiled.areas.map((entry): CompiledArea => ({ ...entry, areas: [] })),
    };
    expect(definitionsOf(byHand).map((d) => [d.id, d.parent, d.dirs])).toEqual([
      ['app', null, ['']],
      ['billing', 'app', ['billing']],
      ['reports', 'billing', ['reports']],
    ]);
    expect(ancestorsOf(byHand, 'reports')).toEqual(['billing', 'app']);
    expect(filesForAreas(byHand, ['billing'], ['billing/a.ts', 'reports/b.ts'])).toEqual([
      'billing/a.ts',
      'reports/b.ts',
    ]);
    expect(resolveLabels(byHand, 'reports/b.ts').areas).toEqual(['reports']);
  });
});

function emptyIndex(format: CompiledAreaIndex['format']): CompiledAreaIndex {
  return {
    format,
    areas: [],
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
}

function definition(id: string, parent: string | null): CompiledAreaIndex['definitions'][number] {
  return {
    id,
    name: id,
    purpose: id,
    features: [],
    parent,
    depth: 0,
    crossCutting: false,
    dirs: [],
    formerly: [],
    sourceFile: FUNCTIONAL_AREA_LIST_PATH,
  };
}
