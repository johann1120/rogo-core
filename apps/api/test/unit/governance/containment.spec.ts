// The scope verdict (code-map plan, Phase 7). Every test here asserts what is
// RECORDED, never what is blocked — the moment one of these asserts a refusal,
// the feature has become the gate it was explicitly designed not to be.

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  checkContainment,
  describeVerdict,
} from '../../../src/governance/core/code-map-driven-governance/containment.js';

function policyPath(dir: string): string {
  return dir === '' ? '_rogo/policy.yaml' : `${dir}/_rogo/policy.yaml`;
}

function area(dir: string, id: string | null): CompiledArea {
  return {
    dir,
    areas: id === null ? [] : [id],
    area: id,
    coversSubfolders: true,
    name: id ?? 'unclaimed',
    purpose: 'fixture',
    features: [],
    sensitivity: 'normal',
    rigor: null,
    maturity: null,
    contractSurface: false,
    risk: null,
    parent: null,
    crossCutting: false,
    depth: 0,
    sourceFile: policyPath(dir),
  };
}

function index(areas: CompiledArea[]): CompiledAreaIndex {
  return {
    format: areas.length > 0 ? 'folders' : 'none',
    areas,
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
}

const MAP = index([
  // The repo root declares no area, so anything outside a named folder is
  // unclaimed rather than swept into a catch-all.
  area('', null),
  area('apps/api/src/change-requests/core/intake', 'request-intake'),
  area('packages/api-schemas', 'api-schemas'),
]);

describe('checkContainment', () => {
  it('every file inside a named area is in scope', () => {
    const verdict = checkContainment(
      [
        'apps/api/src/change-requests/core/intake/a.ts',
        'apps/api/src/change-requests/core/intake/b.ts',
      ],
      { primary: 'request-intake', touched: [] },
      MAP,
    );
    expect(verdict).toMatchObject({ kind: 'checked', inScope: 2, outOfScope: 0 });
    expect(verdict.kind === 'checked' && verdict.unexpectedAreas).toEqual([]);
  });

  it('names the area an out-of-scope file actually landed in', () => {
    const verdict = checkContainment(
      ['apps/api/src/change-requests/core/intake/a.ts', 'packages/api-schemas/src/x.ts'],
      { primary: 'request-intake', touched: [] },
      MAP,
    );
    if (verdict.kind !== 'checked') throw new Error('expected a checked verdict');
    expect(verdict.inScope).toBe(1);
    expect(verdict.outOfScope).toBe(1);
    expect(verdict.unexpectedAreas).toEqual(['api-schemas']);
    // Functional-area-hierarchy 2.2: a file carries every functional area it belongs to.
    expect(verdict.files[1]).toEqual({
      path: 'packages/api-schemas/src/x.ts',
      status: 'out-of-scope',
      area: 'api-schemas',
      areas: ['api-schemas'],
    });
  });

  it('a `touched` area is expected scope, not a breach', () => {
    const verdict = checkContainment(
      ['apps/api/src/change-requests/core/intake/a.ts', 'packages/api-schemas/src/x.ts'],
      { primary: 'request-intake', touched: ['api-schemas'] },
      MAP,
    );
    expect(verdict).toMatchObject({ kind: 'checked', outOfScope: 0 });
  });

  // A file belongs to the DEEPEST folder that claims it. A nested area is a
  // carve-out from its parent, so a change in it is out of the parent's scope
  // and the reviewer should be told which one it actually landed in.
  it('a nested area is its own area, not its parent', () => {
    const nested = index([
      area('', null),
      area('apps/api/src/change-requests/core/intake', 'request-intake'),
      area('apps/api/src/change-requests/core/intake/entry', 'intake-entry'),
    ]);
    const verdict = checkContainment(
      ['apps/api/src/change-requests/core/intake/entry/draft.ts'],
      { primary: 'request-intake', touched: [] },
      nested,
    );
    if (verdict.kind !== 'checked') throw new Error('expected a checked verdict');
    expect(verdict.files[0]?.area).toBe('intake-entry');
    expect(verdict.outOfScope).toBe(1);
  });

  it('a file no area covers is out of scope and labelled unclaimed', () => {
    const verdict = checkContainment(
      ['docs/guide.md'],
      { primary: 'request-intake', touched: [] },
      MAP,
    );
    if (verdict.kind !== 'checked') throw new Error('expected a checked verdict');
    // Functional-area-hierarchy 2.2: `areas` is empty for an unclaimed file.
    expect(verdict.files[0]).toEqual({
      path: 'docs/guide.md',
      status: 'out-of-scope',
      area: 'unclaimed',
      areas: [],
    });
    expect(verdict.unexpectedAreas).toEqual(['unclaimed']);
  });

  // Plan 7.4: not a pass, not a failure. The reviewer is told the check could
  // not run and why, and it never falls back to the requester's guess.
  it('a CR that never ran intake records unclassified, not a pass', () => {
    const verdict = checkContainment(['apps/api/src/change-requests/core/intake/a.ts'], null, MAP);
    expect(verdict.kind).toBe('unclassified');
    expect(verdict.kind === 'unclassified' && verdict.changedFiles).toBe(1);
  });

  it('an empty diff is a checked verdict with nothing in it', () => {
    const verdict = checkContainment([], { primary: 'request-intake', touched: [] }, MAP);
    expect(verdict).toMatchObject({ kind: 'checked', inScope: 0, outOfScope: 0 });
  });

  // The whole reason this reads the result rather than the means: `Bash`,
  // `git apply`, a generated script and a plain `Edit` all land here as paths.
  it('does not care how a file was changed — only that it was', () => {
    const viaBash = checkContainment(['packages/api-schemas/src/x.ts'], null, MAP);
    const viaEdit = checkContainment(['packages/api-schemas/src/x.ts'], null, MAP);
    expect(viaBash).toEqual(viaEdit);
  });
});

// Functional-area-hierarchy 2.2 / 2.4: in scope is MEET — any of a file's functional areas is,
// is above or is under one the CR named — over a central list, former ids resolved.
describe('checkContainment on the hierarchy', () => {
  const LIST = `functionalAreas:
  - id: shared
    name: Shared
    purpose: Every functional area leans on it.
    crossCutting: true
  - id: billing
    name: Billing
    purpose: Money in.
  - id: invoicing
    name: Invoicing
    purpose: Raising invoices.
    parent: billing
    formerly: [invoices]
  - id: payments
    name: Payments
    purpose: Taking payment.
    parent: billing
  - id: reports
    name: Reports
    purpose: Numbers.
`;
  const FILES: Record<string, string> = {
    '_rogo/functional-area-list.yaml': LIST,
    '_rogo/policy.yaml': 'functionalArea: shared\n',
    'server/billing/_rogo/policy.yaml': 'functionalArea: billing\n',
    'server/invoicing/_rogo/policy.yaml': 'functionalArea: invoicing\n',
    'server/payments/_rogo/policy.yaml': 'functionalArea: payments\n',
    // One folder, two functional areas.
    'server/statements/_rogo/policy.yaml': 'functionalAreas: [invoicing, reports]\n',
    'packages/common/_rogo/policy.yaml': 'functionalArea: shared\n',
  };
  const byPath = new Map(Object.entries(FILES));
  const compiled = compileAreaIndexFromFiles([...byPath.keys()], (path) =>
    Promise.resolve(byPath.get(path) ?? null),
  );
  const scope = async (changed: string[], primary: string, ...touched: string[]) => {
    const verdict = checkContainment(changed, { primary, touched }, await compiled);
    if (verdict.kind !== 'checked') throw new Error('expected a checked verdict');
    return verdict;
  };

  it('a parent named covers its children’s code', async () => {
    const verdict = await scope(['server/invoicing/a.ts', 'server/payments/b.ts'], 'billing');
    expect(verdict.outOfScope).toBe(0);
  });

  it('a child named covers its parent’s own code, but not a sibling’s', async () => {
    const verdict = await scope(['server/billing/a.ts', 'server/payments/b.ts'], 'invoicing');
    expect(verdict.files.map((file) => file.status)).toEqual(['in-scope', 'out-of-scope']);
    expect(verdict.unexpectedAreas).toEqual(['payments']);
  });

  it('a file is in scope when ANY of its functional areas meets one named', async () => {
    const verdict = await scope(['server/statements/s.ts'], 'reports');
    expect(verdict.files[0]).toEqual({
      path: 'server/statements/s.ts',
      status: 'in-scope',
      area: 'invoicing',
      areas: ['invoicing', 'reports'],
    });
    // Out of scope, it reports every one of them as unexpected.
    const outside = await scope(['server/statements/s.ts'], 'payments');
    expect(outside.unexpectedAreas).toEqual(['invoicing', 'reports']);
  });

  it('a former id the CR still names resolves to the functional area it became', async () => {
    const verdict = await scope(['server/invoicing/a.ts'], 'invoices');
    expect(verdict.outOfScope).toBe(0);
    expect(verdict.expectedAreas).toEqual(['invoices']);
  });

  it('a file only the root policy governs is unclaimed, though the root names `shared`', async () => {
    const verdict = await scope(['docs/guide.md', 'packages/common/x.ts'], 'shared');
    expect(verdict.files).toEqual([
      { path: 'docs/guide.md', status: 'out-of-scope', area: 'unclaimed', areas: [] },
      { path: 'packages/common/x.ts', status: 'in-scope', area: 'shared', areas: ['shared'] },
    ]);
  });

  it('describes a child of a named area without flagging it', async () => {
    const verdict = await scope(['server/invoicing/a.ts', 'server/reports.ts'], 'billing');
    expect(describeVerdict(verdict)).toBe(
      '1 file in `invoicing`, 1 file in `unclaimed` — which this CR did not name.',
    );
  });
});

describe('describeVerdict — evidence, not a judgement', () => {
  it('reads the way the requirement writes it', () => {
    const verdict = checkContainment(
      [
        ...Array.from(
          { length: 12 },
          (_, i) => `apps/api/src/change-requests/core/intake/f${String(i)}.ts`,
        ),
        'packages/api-schemas/src/a.ts',
        'packages/api-schemas/src/b.ts',
      ],
      { primary: 'request-intake', touched: [] },
      MAP,
    );
    expect(describeVerdict(verdict)).toBe(
      '12 files in `request-intake`, 2 files in `api-schemas` — which this CR did not name.',
    );
  });

  it('says the check could not run, rather than saying nothing', () => {
    const verdict = checkContainment(['a.ts'], null, MAP);
    expect(describeVerdict(verdict)).toContain('Scope check did not run');
  });

  it('has a sentence for an empty diff', () => {
    const verdict = checkContainment([], { primary: 'request-intake', touched: [] }, MAP);
    expect(describeVerdict(verdict)).toBe('No files changed.');
  });

  // It states what happened and stops. The next sentence — "and that is
  // wrong" — belongs to the reviewer.
  it('never renders a judgement of its own', () => {
    const verdict = checkContainment(
      ['packages/api-schemas/src/a.ts'],
      { primary: 'request-intake', touched: [] },
      MAP,
    );
    const text = describeVerdict(verdict);
    for (const word of ['violation', 'breach', 'must', 'should', 'failed', 'error']) {
      expect(text.toLowerCase()).not.toContain(word);
    }
  });
});
