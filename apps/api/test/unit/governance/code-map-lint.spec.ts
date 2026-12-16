// The code-map lint (_plans/functional-areas/functional-area-hierarchy.md, 2.3 per decision
// 1.11): which finding is an error, a warning or an advisory in each format, the exit policy,
// the read sets the bound is measured over, and the listing. Pure: indexes compiled from an
// in-memory listing, sizes handed in.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  compileAreaIndexFromFiles,
  FUNCTIONAL_AREA_LIST_PATH,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { definitionsOf } from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import {
  isInvalid,
  unclaimedFiles,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';
import {
  codeMapFindings,
  functionalAreaLines,
  isSpecOrTest,
  isUnderSourceRoot,
  lintExitCode,
  type MeasuredArea,
  policyFolderLines,
  READ_COST_BOUND_CHARS,
  readSets,
} from '../../../src/governance/core/code-map-driven-governance/lint.js';
import { resolveReadScope } from '../../../src/governance/core/code-map-driven-governance/read-scope.js';

type Files = Record<string, string>;

function compile(files: Files): Promise<CompiledAreaIndex> {
  const map = new Map(Object.entries(files));
  return compileAreaIndexFromFiles([...map.keys()], (rel) => Promise.resolve(map.get(rel) ?? null));
}

// `billing` groups two functional areas with folders; `invoice-pdf` is a folderless leaf under
// one of them; `reporting` groups only a folderless leaf, so nothing on that branch covers code;
// `orphan` stands alone with no folder; `styling` is cross-cutting with no folder.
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
  - id: reporting
    name: Reporting
    purpose: Reports.
  - id: reports-export
    name: Exporting a report
    purpose: Downloading a report.
    parent: reporting
  - id: orphan
    name: Orphan
    purpose: Nothing points here.
  - id: styling
    name: Look and feel
    purpose: How it looks.
    crossCutting: true
hubs:
  - apps/api/src/wiring.ts
  - apps/api/src/gone.ts
`;

const CODE: Files = {
  'README.md': '# readme\n',
  'package.json': '{}\n',
  'docs/guide.md': 'a guide\n',
  'apps/api/src/wiring.ts': 'export {};\n',
  'apps/api/src/invoicing/raise.ts': 'x'.repeat(100),
  'apps/api/src/invoicing/raise.spec.ts': 'x'.repeat(1000),
  'apps/api/src/invoicing/__fakes__/fake.ts': 'x'.repeat(1000),
  'apps/api/src/payments/pay.ts': 'x'.repeat(50),
  'apps/api/src/newthing/one.ts': 'one\n',
  'apps/api/src/newthing/two.ts': 'two\n',
  'apps/web/src/page.tsx': 'page\n',
};

const CENTRAL: Files = {
  [FUNCTIONAL_AREA_LIST_PATH]: LIST,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\nmaturity: mature\n',
  'apps/api/src/_rogo/policy.yaml': 'functionalAreas: [shared]\ncoversSubfolders: false\n',
  'apps/api/src/invoicing/_rogo/policy.yaml': 'functionalAreas: [invoicing]\nrisk: low\n',
  'apps/api/src/payments/_rogo/policy.yaml':
    'functionalAreas: [payments]\nsensitivity: human-required\nrisk: high\n',
  ...CODE,
};

const NONE_MEASURED: MeasuredArea[] = [];

describe('code-map lint — central list', () => {
  it('a source file no functional area claims is an error, one per folder, with the reason', async () => {
    const index = await compile(CENTRAL);
    const { errors } = codeMapFindings(index, Object.keys(CENTRAL), NONE_MEASURED);
    expect(errors).toContain(
      'apps/api/src/newthing/: 2 source file(s) no functional area claims — apps/api/src/ keeps its functional areas to its own files (coversSubfolders: false); give this folder a policy naming its own',
    );
    expect(errors).toContain(
      'apps/web/src/: 1 source file(s) no functional area claims — governed only by the root policy; point the folder at its functional area, or at `shared` on purpose',
    );
  });

  it('a top-level src/ is a source root: a file there governed only by the root is an error', async () => {
    const files: Files = {
      [FUNCTIONAL_AREA_LIST_PATH]: LIST,
      '_rogo/policy.yaml': 'maturity: mature\n',
      'src/index.ts': 'export {};\n',
      'src/deep/one.ts': 'export {};\n',
    };
    const index = await compile(files);
    const { errors } = codeMapFindings(index, Object.keys(files), NONE_MEASURED);
    expect(errors).toEqual(
      expect.arrayContaining([
        'src/: 1 source file(s) no functional area claims — governed only by the root policy; point the folder at its functional area, or at `shared` on purpose',
        'src/deep/: 1 source file(s) no functional area claims — governed only by the root policy; point the folder at its functional area, or at `shared` on purpose',
      ]),
    );
  });

  it('a root-governed file outside the source roots is no error, though --unclaimed lists it', async () => {
    const index = await compile(CENTRAL);
    const paths = Object.keys(CENTRAL);
    const { errors } = codeMapFindings(index, paths, NONE_MEASURED);
    for (const notSource of ['docs/', 'README.md', 'package.json', './']) {
      expect(errors.some((error) => error.startsWith(notSource))).toBe(false);
    }
    expect(unclaimedFiles(index, paths)).toEqual(
      expect.arrayContaining(['README.md', 'docs/guide.md', 'package.json']),
    );
  });

  it("a coversSubfolders: false folder's own files are claimed, and so are policy files", async () => {
    const index = await compile(CENTRAL);
    const { errors } = codeMapFindings(index, Object.keys(CENTRAL), NONE_MEASURED);
    expect(errors.some((error) => error.startsWith('apps/api/src/:'))).toBe(false);
    expect(errors.some((error) => error.startsWith('apps/api/src/_rogo/'))).toBe(false);
  });

  it('a hub that is not a file is an error; one that is, is not', async () => {
    const index = await compile(CENTRAL);
    const { errors } = codeMapFindings(index, Object.keys(CENTRAL), NONE_MEASURED);
    expect(errors).toContain(
      `${FUNCTIONAL_AREA_LIST_PATH}: hub "apps/api/src/gone.ts" is not a file in this repository`,
    );
    expect(errors.some((error) => error.includes('"apps/api/src/wiring.ts"'))).toBe(false);
  });

  it('a policy naming no functional area, or no policy at all, leaves source unclaimed', async () => {
    const files: Files = {
      [FUNCTIONAL_AREA_LIST_PATH]: LIST,
      'scripts/_rogo/policy.yaml': 'risk: low\n',
      'scripts/run.sh': 'echo\n',
      'docker/compose.yml': 'services: {}\n',
    };
    const { errors } = codeMapFindings(await compile(files), Object.keys(files), NONE_MEASURED);
    expect(errors).toContain(
      'scripts/: 1 source file(s) no functional area claims — scripts/_rogo/policy.yaml names no functional area and inherits none',
    );
    expect(errors).toContain(
      'docker/: 1 source file(s) no functional area claims — no policy governs it; point the folder at a functional area',
    );
  });

  it('every hierarchy error and a loosened floor are errors, and the map is invalid', async () => {
    const files: Files = {
      ...CENTRAL,
      'apps/api/src/payments/_rogo/policy.yaml':
        'functionalAreas: [payments, nowhere]\nsensitivity: human-required\n',
      'apps/api/src/payments/refunds/_rogo/policy.yaml':
        'functionalAreas: [payments]\nsensitivity: normal\nname: Refunds\n',
    };
    const index = await compile(files);
    const { errors } = codeMapFindings(index, Object.keys(files), NONE_MEASURED);
    expect(isInvalid(index)).toBe(true);
    for (const hierarchyError of index.hierarchyErrors) expect(errors).toContain(hierarchyError);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"nowhere" is not in'),
        expect.stringContaining('name define a functional area'),
        expect.stringContaining('sensitivity "normal" is looser than the inherited floor'),
      ]),
    );
  });

  it('a listed functional area that covers no code is a warning — not a folderless leaf under coverage, not a grouping, not a cross-cutting one', async () => {
    const index = await compile(CENTRAL);
    const { warnings } = codeMapFindings(index, Object.keys(CENTRAL), NONE_MEASURED);
    expect(warnings).toEqual([
      `${FUNCTIONAL_AREA_LIST_PATH}: "reports-export" covers no code — no folder names it, nothing is under it, and no functional area above it has a folder; point a folder at it, or place it under one that has`,
      `${FUNCTIONAL_AREA_LIST_PATH}: "orphan" covers no code — no folder names it, nothing is under it, and no functional area above it has a folder; point a folder at it, or place it under one that has`,
    ]);
  });

  it('the compiler’s warnings stay warnings', async () => {
    const files: Files = { ...CENTRAL, 'apps/web/_rogo/policy.yaml': 'functionalAreas: [[' };
    const { warnings } = codeMapFindings(await compile(files), Object.keys(files), NONE_MEASURED);
    expect(warnings).toEqual(
      expect.arrayContaining([expect.stringContaining('apps/web/_rogo/policy.yaml: invalid YAML')]),
    );
  });

  it('no older-format advisory', async () => {
    const index = await compile(CENTRAL);
    const { advisories } = codeMapFindings(index, Object.keys(CENTRAL), NONE_MEASURED);
    expect(advisories).toEqual([]);
  });

  it('a clean map with read sets over the bound exits 0: read cost is advisory', async () => {
    const clean: Files = {
      [FUNCTIONAL_AREA_LIST_PATH]: `functionalAreas:
  - id: shared
    name: Shared
    purpose: Shared.
    crossCutting: true
  - id: billing
    name: Billing
    purpose: Money in.
  - id: invoicing
    name: Invoicing
    purpose: Raising invoices.
    parent: billing
hubs: [apps/api/src/wiring.ts]
`,
      '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
      'apps/api/src/_rogo/policy.yaml': 'functionalAreas: [shared]\ncoversSubfolders: false\n',
      'apps/api/src/wiring.ts': '',
      'apps/api/src/invoicing/_rogo/policy.yaml': 'functionalAreas: [invoicing]\n',
      'apps/api/src/invoicing/raise.ts': '',
      'README.md': '',
    };
    const index = await compile(clean);
    const findings = codeMapFindings(index, Object.keys(clean), [
      { id: 'billing', files: 3, chars: READ_COST_BOUND_CHARS + 1 },
      { id: 'invoicing', files: 3, chars: READ_COST_BOUND_CHARS },
      { id: 'shared', files: 9, chars: null },
    ]);
    expect(findings.errors).toEqual([]);
    expect(findings.warnings).toEqual([]);
    expect(findings.advisories).toEqual([
      'billing: read set is 200.0k chars across 3 files, with the 1 functional area(s) below it, spec and test files not counted — over the ~200k-character bound; too large to scope a change to, split it along a functional seam',
    ]);
    expect(lintExitCode(findings)).toBe(0);
  });
});

describe('code-map lint — the older format', () => {
  const OLD: Files = {
    '_rogo/policy.yaml': 'sensitivity: human-required\nmaturity: mature\n',
    'apps/api/src/billing/_rogo/policy.yaml':
      'functionalArea: billing\nname: Billing\npurpose: Money in.\n',
    'apps/api/src/billing/pay.ts': 'pay\n',
    'apps/web/src/page.tsx': 'page\n',
  };

  it('names the older format in one advisory, and an unclaimed source file is no error', async () => {
    const index = await compile(OLD);
    expect(index.format).toBe('folders');
    const findings = codeMapFindings(index, Object.keys(OLD), NONE_MEASURED);
    expect(findings).toEqual({
      errors: [],
      warnings: [],
      advisories: [expect.stringContaining('this map is on the older format')],
    });
    expect(unclaimedFiles(index, Object.keys(OLD))).toContain('apps/web/src/page.tsx');
    expect(lintExitCode(findings)).toBe(0);
  });

  it('a loosened floor stays an error', async () => {
    const files = { ...OLD, 'apps/api/src/billing/sub/_rogo/policy.yaml': 'sensitivity: normal\n' };
    const findings = codeMapFindings(await compile(files), Object.keys(files), NONE_MEASURED);
    expect(findings.errors).toEqual([
      expect.stringContaining('is looser than the inherited floor'),
    ]);
    expect(lintExitCode(findings)).toBe(1);
  });

  it("the compiler's older-format warnings stay warnings and fail the lint", async () => {
    const files = {
      ...OLD,
      'apps/web/src/_rogo/policy.yaml':
        'functionalArea: billing\nname: Billing again\npurpose: A second definition.\n',
    };
    const findings = codeMapFindings(await compile(files), Object.keys(files), NONE_MEASURED);
    expect(findings.warnings).toEqual([expect.stringContaining('is already defined in')]);
    expect(lintExitCode(findings)).toBe(1);
  });

  it('read cost is an advisory here too', async () => {
    const findings = codeMapFindings(await compile(OLD), Object.keys(OLD), [
      { id: 'billing', files: 1, chars: 1_500_000 },
    ]);
    expect(findings.advisories).toEqual([
      expect.stringContaining('older format'),
      expect.stringContaining('billing: read set is 1.5M chars across 1 files, spec and test'),
    ]);
    expect(lintExitCode(findings)).toBe(0);
  });
});

describe('lintExitCode', () => {
  it('fails on an error or a warning, never on advisories alone', () => {
    expect(lintExitCode({ errors: [], warnings: [] })).toBe(0);
    expect(lintExitCode({ errors: ['x'], warnings: [] })).toBe(1);
    expect(lintExitCode({ errors: [], warnings: ['x'] })).toBe(1);
  });
});

describe('read sets', () => {
  it('spec and test files are not counted', () => {
    for (const path of [
      'a/b.spec.ts',
      'a/b.test.tsx',
      'apps/api/test/unit/x.ts',
      'apps/api/src/shared/core/ports/__fakes__/Fake.ts',
    ]) {
      expect(isSpecOrTest(path)).toBe(true);
    }
    for (const path of ['a/b.ts', 'a/testing.ts', 'a/tests-helper/x.ts', 'a/spec.ts']) {
      expect(isSpecOrTest(path)).toBe(false);
    }
  });

  it('measure each functional area over its coverage, specs left out', async () => {
    const index = await compile(CENTRAL);
    const sets = new Map(readSets(index, Object.keys(CENTRAL)).map((set) => [set.id, set.files]));
    // the read scope carries the folder's own policy file, as an activity is given it
    const invoicing = [
      'apps/api/src/invoicing/_rogo/policy.yaml',
      'apps/api/src/invoicing/raise.ts',
    ];
    expect(sets.get('invoicing')).toEqual(invoicing);
    // a grouping is its descendants' folders, never empty because it has none of its own
    expect(sets.get('billing')).toEqual([
      ...invoicing,
      'apps/api/src/payments/_rogo/policy.yaml',
      'apps/api/src/payments/pay.ts',
    ]);
    // a folderless leaf reads its nearest ancestor's
    expect(sets.get('invoice-pdf')).toEqual(invoicing);
    expect(sets.get('orphan')).toEqual([]);
  });

  it('agree with the read scope an activity is given, minus spec and test files', async () => {
    const index = await compile(CENTRAL);
    const paths = Object.keys(CENTRAL);
    for (const set of readSets(index, paths)) {
      const scope = resolveReadScope(index, { primary: set.id, touched: [] }, paths).files;
      expect(set.files).toEqual(scope.filter((file) => !isSpecOrTest(file)));
    }
    expect(readSets(index, paths).map((set) => set.id)).toEqual(
      definitionsOf(index).map((definition) => definition.id),
    );
  });
});

describe('source roots', () => {
  it('match the listed roots, one segment per *', () => {
    for (const path of [
      'src/x.ts',
      'lib/deep/x.ts',
      'app/page.tsx',
      'apps/api/src/x.ts',
      'apps/web/test/e2e/a.spec.ts',
      'apps/api/scripts/x.ts',
      'apps/api/prisma/schema.prisma',
      'packages/api-schemas/src/x.ts',
      'scripts/a.sh',
      'skills/rogo-code-map/SKILL.md',
      'harness-runtimes/dsh/x.ts',
      'docker/alloy/base.alloy',
    ]) {
      expect(isUnderSourceRoot(path)).toBe(true);
    }
    for (const path of ['README.md', 'src', 'apps/api/package.json', 'docs/a.md', 'scripts']) {
      expect(isUnderSourceRoot(path)).toBe(false);
    }
  });
});

describe('the listing', () => {
  it("prints each folder's functional areas and coversSubfolders: false", async () => {
    const lines = policyFolderLines(await compile(CENTRAL));
    expect(lines).toEqual([
      './ → shared  sensitivity=normal maturity=mature',
      'apps/api/src/ → shared  coversSubfolders=false sensitivity=normal maturity=mature',
      'apps/api/src/invoicing/ → invoicing  sensitivity=normal maturity=mature risk=low',
      'apps/api/src/payments/ → payments  sensitivity=human-required maturity=mature risk=high',
    ]);
  });

  it('prints definitions in tree order with depth, parent, folders and covered labels', async () => {
    const index = await compile(CENTRAL);
    const lines = functionalAreaLines(index, [
      { id: 'billing', files: 2, chars: 150 },
      { id: 'invoicing', files: 1, chars: 100 },
    ]);
    expect(lines).toEqual([
      'shared — Shared  depth=0 dirs=./,apps/api/src/ cross-cutting sensitivity=normal maturity=mature',
      'billing — Billing  depth=0 dirs=none sensitivity=human-required maturity=mature risk=high 2 files, 150 chars',
      '  invoicing — Invoicing  depth=1 parent=billing dirs=apps/api/src/invoicing/ formerly=invoices sensitivity=normal maturity=mature risk=low 1 files, 100 chars',
      '    invoice-pdf — Invoice PDF  depth=2 parent=invoicing dirs=none sensitivity=normal maturity=mature risk=low',
      '  payments — Payments  depth=1 parent=billing dirs=apps/api/src/payments/ sensitivity=human-required maturity=mature risk=high',
      'reporting — Reporting  depth=0 dirs=none sensitivity=normal',
      '  reports-export — Exporting a report  depth=1 parent=reporting dirs=none sensitivity=normal',
      'orphan — Orphan  depth=0 dirs=none sensitivity=normal',
      'styling — Look and feel  depth=0 dirs=none cross-cutting sensitivity=normal',
    ]);
  });

  it('keeps the older format’s defining file and features', async () => {
    const index = await compile({
      'apps/api/src/billing/_rogo/policy.yaml':
        'functionalArea: billing\nname: Billing\npurpose: Money in.\nfeatures: [Paying an invoice]\nrisk: low\n',
    });
    expect(functionalAreaLines(index, [{ id: 'billing', files: 4, chars: null }])).toEqual([
      'billing — Billing  depth=0 dirs=apps/api/src/billing/ sensitivity=normal risk=low 4 files (not measured) [apps/api/src/billing/_rogo/policy.yaml]',
      '  · Paying an invoice',
    ]);
  });
});
