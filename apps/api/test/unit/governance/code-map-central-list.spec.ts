// The code map's central list (_plans/functional-areas/functional-area-hierarchy.md, Phase 2,
// steps 2.1–2.2): `_rogo/functional-area-list.yaml` defines every functional area, folder
// policies only point at ids. Both compile entry points read it and must agree; a list that is
// broken is an invalid map, never the permissive no-map state; with no list, the old format
// compiles as before and its definitions are derived from the defining folders.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { afterAll, describe, expect, it } from 'vitest';
import {
  compileAreaIndex,
  compileAreaIndexFromFiles,
  FUNCTIONAL_AREA_LIST_PATH,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  declaredAreas,
  hasCodeMap,
  isInvalid,
  knownAreaIds,
  resolveLabels,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';
import { InMemoryFunctionalAreaStore } from '../../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import type { Repository } from '../../../src/shared/core/domain/types.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeRepositoryService } from '../../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

type Files = Record<string, string>;

const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function onDisk(files: Files): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'central-list-'));
  scratch.push(root);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), content, 'utf8');
  }
  return root;
}

function fromFiles(files: Files): Promise<CompiledAreaIndex> {
  const map = new Map(Object.entries(files));
  return compileAreaIndexFromFiles([...map.keys()], (rel) => Promise.resolve(map.get(rel) ?? null));
}

// Both entry points — a worktree on disk and a branch listing — must compile the same index.
async function compileBoth(files: Files): Promise<CompiledAreaIndex> {
  const disk = await compileAreaIndex(await onDisk(files));
  const branch = await fromFiles(files);
  expect(branch).toEqual(disk);
  return branch;
}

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
hubs:
  - src/wiring.ts
`;

function policy(dir: string): string {
  return dir === '' ? '_rogo/policy.yaml' : `${dir}/_rogo/policy.yaml`;
}

function withList(folders: Files, list = LIST): Files {
  return {
    [FUNCTIONAL_AREA_LIST_PATH]: list,
    ...Object.fromEntries(Object.entries(folders).map(([dir, yaml]) => [policy(dir), yaml])),
  };
}

// An entry of the list, for the small lists the error cases need.
function entry(id: string, more = ''): string {
  return `  - id: ${id}\n    name: ${id}\n    purpose: The ${id}.\n${more}`;
}

describe('central list — definitions', () => {
  it('defines every functional area in the list order, with no folder policy at all', async () => {
    const index = await compileBoth({ [FUNCTIONAL_AREA_LIST_PATH]: LIST, 'src/main.ts': 'x' });

    expect(index.format).toBe('central');
    expect(index.areas).toEqual([]);
    expect(index.definitions.map((d) => [d.id, d.parent, d.depth, d.crossCutting])).toEqual([
      ['shared', null, 0, true],
      ['billing', null, 0, false],
      ['invoicing', 'billing', 1, false],
      ['invoice-pdf', 'invoicing', 2, false],
      ['payments', 'billing', 1, false],
      ['refunds', 'billing', 1, false],
    ]);
    expect(index.definitions[2]).toEqual({
      id: 'invoicing',
      name: 'Invoicing',
      purpose: 'Raising invoices.',
      features: [],
      parent: 'billing',
      depth: 1,
      crossCutting: false,
      dirs: [],
      formerly: ['invoices'],
      sourceFile: FUNCTIONAL_AREA_LIST_PATH,
    });
    expect(index.hubs).toEqual(['src/wiring.ts']);
    expect([index.warnings, index.errors, index.hierarchyErrors]).toEqual([[], [], []]);
    expect(hasCodeMap(index)).toBe(true);
    expect(isInvalid(index)).toBe(false);
    // A former id is still a known one.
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

  it('several folders pointing at one id are ONE definition, every folder in its dirs', async () => {
    const index = await compileBoth(
      withList({
        'server/invoicing': 'functionalAreas: [invoicing]\nrigor: minimal\n',
        'web/invoicing': 'functionalArea: invoicing\nrisk: high\n',
      }),
    );

    expect(index.definitions.find((d) => d.id === 'invoicing')?.dirs).toEqual([
      'server/invoicing',
      'web/invoicing',
    ]);
    // Each folder takes its name and tree position from the definition, its labels its own.
    expect(index.areas).toMatchObject([
      {
        dir: 'server/invoicing',
        areas: ['invoicing'],
        area: 'invoicing',
        name: 'Invoicing',
        purpose: 'Raising invoices.',
        features: [],
        parent: 'billing',
        depth: 1,
        rigor: 'minimal',
        risk: null,
        sourceFile: 'server/invoicing/_rogo/policy.yaml',
      },
      { dir: 'web/invoicing', areas: ['invoicing'], name: 'Invoicing', rigor: null, risk: 'high' },
    ]);
    expect(declaredAreas(index).filter((a) => a.area === 'invoicing')).toMatchObject([
      { dir: 'server/invoicing', dirs: ['server/invoicing', 'web/invoicing'] },
    ]);
    expect(isInvalid(index)).toBe(false);
  });

  it('one folder carries several functional areas, at different levels', async () => {
    const index = await compileBoth(
      withList({ 'server/billing': 'functionalAreas: [billing, invoice-pdf]\n' }),
    );

    expect(index.areas).toMatchObject([
      {
        dir: 'server/billing',
        areas: ['billing', 'invoice-pdf'],
        area: 'billing',
        name: 'Billing',
        depth: 0,
      },
    ]);
    expect(index.definitions.find((d) => d.id === 'billing')?.dirs).toEqual(['server/billing']);
    expect(index.definitions.find((d) => d.id === 'invoice-pdf')?.dirs).toEqual(['server/billing']);
    expect(resolveLabels(index, 'server/billing/total.ts')).toMatchObject({
      areas: ['billing', 'invoice-pdf'],
      area: 'billing',
      unclaimed: false,
    });
    expect(index.errors).toEqual([]);
  });

  it('a folder naming nothing inherits every id of its nearest policy ancestor; labels fold as ever', async () => {
    const index = await compileBoth(
      withList({
        'server/payments': 'functionalAreas: [payments, refunds]\nrigor: full\n',
        'server/payments/internal': 'risk: low\n',
      }),
    );

    expect(index.areas[1]).toMatchObject({
      dir: 'server/payments/internal',
      areas: ['payments', 'refunds'],
      area: 'payments',
      name: 'Payments',
      rigor: 'full',
      risk: 'low',
    });
    // It inherits the ids; it does not name them, so it is not one of their folders.
    expect(index.definitions.find((d) => d.id === 'payments')?.dirs).toEqual(['server/payments']);
    expect(resolveLabels(index, 'server/payments/internal/ledger.ts').areas).toEqual([
      'payments',
      'refunds',
    ]);
  });

  it('`functionalArea` and `functionalAreas` together are joined, the single one first', async () => {
    const index = await compileBoth(
      withList({ server: 'functionalArea: payments\nfunctionalAreas: [refunds, payments]\n' }),
    );
    expect(index.areas[0]?.areas).toEqual(['payments', 'refunds']);
  });
});

describe('central list — what makes the map invalid', () => {
  it('a list that is not YAML is still central, with an error and no definitions — never "no map"', async () => {
    const index = await compileBoth(
      withList({ server: 'functionalArea: invoicing\n' }, 'functionalAreas: [broken'),
    );

    expect(index.format).toBe('central');
    expect(index.definitions).toEqual([]);
    // One error: the list. The folder's id is not reported again — the list already says why
    // no id is known.
    expect(index.errors).toHaveLength(1);
    expect(index.errors[0]).toContain(`${FUNCTIONAL_AREA_LIST_PATH}: invalid YAML`);
    expect(index.hierarchyErrors).toEqual(index.errors);
    expect(isInvalid(index)).toBe(true);
    expect(hasCodeMap(index)).toBe(true);
    // Not permissive: no id is known, so every named id is unknown.
    expect(knownAreaIds(index)).toEqual([]);
    // The folder keeps the id it named.
    expect(index.areas[0]?.areas).toEqual(['invoicing']);
  });

  it('a list that fails its strict schema is an error: an unknown key, a missing name', async () => {
    const unknownKey = await compileBoth(
      withList({}, `functionalAreas:\n${entry('billing', '    owner: finance\n')}`),
    );
    expect(unknownKey.errors[0]).toContain('schema invalid');
    expect(unknownKey.errors[0]).toContain('owner');
    expect(unknownKey.definitions).toEqual([]);
    expect(isInvalid(unknownKey)).toBe(true);

    const topLevel = await compileBoth(withList({}, `functionalAreas: []\nowners: []\n`));
    expect(topLevel.errors[0]).toContain('owners');

    const noName = await compileBoth(withList({}, 'functionalAreas:\n  - id: billing\n'));
    expect(noName.errors[0]).toContain('schema invalid');

    const pattern = await compileBoth(withList({}, 'functionalAreas: []\nhubs: ["src/**/*.ts"]\n'));
    expect(pattern.errors[0]).toContain('not a pattern');
  });

  it('an empty list file is an error, not an empty map', async () => {
    const index = await compileBoth(withList({}, ''));
    expect(index.format).toBe('central');
    expect(index.errors).toEqual([
      `${FUNCTIONAL_AREA_LIST_PATH}: empty — it must hold \`functionalAreas:\``,
    ]);
    expect(isInvalid(index)).toBe(true);
  });

  it('a duplicate id is an error; the first entry stands', async () => {
    const index = await compileBoth(
      withList(
        {},
        `functionalAreas:\n${entry('billing')}  - id: billing\n    name: Second\n    purpose: Again.\n`,
      ),
    );
    expect(index.definitions.map((d) => [d.id, d.name])).toEqual([['billing', 'billing']]);
    expect(index.hierarchyErrors).toEqual([
      `${FUNCTIONAL_AREA_LIST_PATH}: functional area "billing" is listed more than once — the later entry is ignored`,
    ]);
  });

  it('an unknown parent is an error; the entry is shown at the top level, its children under it', async () => {
    const index = await compileBoth(
      withList(
        {},
        `functionalAreas:\n${entry('orphan', '    parent: ghost\n')}${entry('child', '    parent: orphan\n')}`,
      ),
    );
    expect(index.definitions.map((d) => [d.id, d.parent, d.depth])).toEqual([
      ['orphan', null, 0],
      ['child', 'orphan', 1],
    ]);
    expect(index.hierarchyErrors).toHaveLength(1);
    expect(index.hierarchyErrors[0]).toContain('"orphan" names parent "ghost"');
    expect(isInvalid(index)).toBe(true);
  });

  it('a parent cycle is an error; its members are shown at the top level, what hangs below still nests', async () => {
    const index = await compileBoth(
      withList(
        {},
        `functionalAreas:\n${entry('one', '    parent: two\n')}${entry('two', '    parent: one\n')}${entry('below', '    parent: one\n')}${entry('self', '    parent: self\n')}`,
      ),
    );
    expect(index.definitions.map((d) => [d.id, d.parent, d.depth])).toEqual([
      ['one', null, 0],
      ['two', null, 0],
      ['below', 'one', 1],
      ['self', null, 0],
    ]);
    expect(index.hierarchyErrors).toEqual([
      `${FUNCTIONAL_AREA_LIST_PATH}: parent cycle "one" → "two" → "one" — each shown at the top level`,
      `${FUNCTIONAL_AREA_LIST_PATH}: parent cycle "self" → "self" — each shown at the top level`,
    ]);
  });

  it('a folder naming an id the list does not define is an error; the folder keeps what it named', async () => {
    const index = await compileBoth(withList({ server: 'functionalAreas: [invoicing, ghost]\n' }));
    expect(index.hierarchyErrors).toEqual([
      `server/_rogo/policy.yaml: functional area "ghost" is not in ${FUNCTIONAL_AREA_LIST_PATH}`,
    ]);
    expect(index.areas[0]?.areas).toEqual(['invoicing', 'ghost']);
    expect(isInvalid(index)).toBe(true);
  });

  it('a folder naming a former id is an error naming the current ones — folders use current ids', async () => {
    const index = await compileBoth(withList({ server: 'functionalArea: money\n' }));
    expect(index.hierarchyErrors).toEqual([
      'server/_rogo/policy.yaml: "money" is a former id — a folder names the current one: "payments" or "refunds"',
    ]);
  });

  it('a folder policy carrying a definition is an error — even a key left at its default', async () => {
    const index = await compileBoth(
      withList({
        server: 'functionalArea: billing\nname: Billing\nfeatures: []\ncrossCutting: false\n',
      }),
    );
    expect(index.hierarchyErrors).toEqual([
      `server/_rogo/policy.yaml: name, features, crossCutting define a functional area — with a central list they belong in ${FUNCTIONAL_AREA_LIST_PATH}; ignored here`,
    ]);
    // Ignored: the definition stays the list's.
    expect(index.areas[0]).toMatchObject({ name: 'Billing', purpose: 'Money in.', features: [] });
  });

  it('a loosened floor is an error but leaves the map valid: the stricter floor was kept', async () => {
    const index = await compileBoth(
      withList({
        '': 'functionalArea: shared\nrigor: full\n',
        server: 'functionalArea: billing\nrigor: minimal\n',
      }),
    );
    expect(index.errors).toHaveLength(1);
    expect(index.errors[0]).toContain('rigor "minimal" is looser than the inherited floor "full"');
    expect(index.hierarchyErrors).toEqual([]);
    expect(isInvalid(index)).toBe(false);
    expect(index.areas[1]?.rigor).toBe('full');
  });

  it('a former id that is also a current id is a warning: the current id wins', async () => {
    const index = await compileBoth(
      withList({}, `functionalAreas:\n${entry('a', '    formerly: [b]\n')}${entry('b')}`),
    );
    expect(index.warnings).toEqual([
      `${FUNCTIONAL_AREA_LIST_PATH}: "a" lists "b" as a former id, but "b" is a current one — it resolves to itself`,
    ]);
    expect(index.errors).toEqual([]);
  });
});

describe('central list — the two entry points', () => {
  it('a list the branch listing names but the reader cannot produce is broken, not absent', async () => {
    const index = await compileAreaIndexFromFiles([FUNCTIONAL_AREA_LIST_PATH], () =>
      Promise.resolve(null),
    );
    expect(index.format).toBe('central');
    expect(index.errors).toEqual([`${FUNCTIONAL_AREA_LIST_PATH}: could not be read`]);
    expect(isInvalid(index)).toBe(true);
    expect(knownAreaIds(index)).toEqual([]);
  });

  it('only the root list is read: a list anywhere else is no list', async () => {
    const index = await compileBoth({
      'server/_rogo/functional-area-list.yaml': LIST,
      'server/_rogo/policy.yaml': 'functionalArea: billing\nname: Billing\npurpose: Money.\n',
    });
    expect(index.format).toBe('folders');
    expect(index.definitions.map((d) => d.id)).toEqual(['billing']);
  });
});

describe('the old format — no central list', () => {
  it('compiles as before, and derives one definition per id from the folder defining it', async () => {
    const index = await compileBoth({
      [policy('')]: 'functionalArea: app\nname: App\npurpose: Root.\nfeatures:\n  - Sign in\n',
      [policy('billing')]: 'functionalArea: billing\nname: Billing\npurpose: Money.\nparent: app\n',
      [policy('billing/internal')]: 'rigor: full\n',
      [policy('web/billing')]: 'functionalArea: billing\nrisk: high\n',
      [policy('orphan')]: 'functionalArea: orphan\nname: Orphan\npurpose: Lost.\nparent: ghost\n',
    });

    expect(index.format).toBe('folders');
    expect(index.definitions).toEqual([
      {
        id: 'app',
        name: 'App',
        purpose: 'Root.',
        features: ['Sign in'],
        parent: null,
        depth: 0,
        crossCutting: false,
        dirs: [''],
        formerly: [],
        sourceFile: '_rogo/policy.yaml',
      },
      {
        id: 'billing',
        name: 'Billing',
        purpose: 'Money.',
        // As compiled today: a definer with no features of its own inherits its folder
        // ancestor's.
        features: ['Sign in'],
        parent: 'app',
        depth: 1,
        crossCutting: false,
        // The folders that NAME it — not `billing/internal`, which inherits it.
        dirs: ['billing', 'web/billing'],
        formerly: [],
        sourceFile: 'billing/_rogo/policy.yaml',
      },
      {
        id: 'orphan',
        name: 'Orphan',
        purpose: 'Lost.',
        features: ['Sign in'],
        parent: null,
        depth: 0,
        crossCutting: false,
        dirs: ['orphan'],
        formerly: [],
        sourceFile: 'orphan/_rogo/policy.yaml',
      },
    ]);
    expect(index.areas.map((a) => [a.dir, a.areas, a.area])).toEqual([
      ['', ['app'], 'app'],
      ['billing', ['billing'], 'billing'],
      ['orphan', ['orphan'], 'orphan'],
      ['billing/internal', ['billing'], 'billing'],
      ['web/billing', ['billing'], 'billing'],
    ]);
    // The old format's findings stay warnings; nothing makes it invalid.
    expect(index.warnings.join('\n')).toContain('parent "ghost" is not a declared area');
    expect(index.hierarchyErrors).toEqual([]);
    expect(isInvalid(index)).toBe(false);
    expect(knownAreaIds(index)).toEqual(['app', 'billing', 'orphan']);
    expect(declaredAreas(index).map((a) => [a.area, a.dir, a.dirs])).toEqual([
      ['app', '', ['']],
      ['billing', 'billing', ['billing', 'web/billing']],
      ['orphan', 'orphan', ['orphan']],
    ]);
  });

  it('is `none` only when no policy folder compiled — the one permissive state', async () => {
    const nothing = await compileBoth({ 'src/main.ts': 'x' });
    expect(nothing.format).toBe('none');
    expect(knownAreaIds(nothing)).toBeUndefined();
    expect(hasCodeMap(nothing)).toBe(false);

    // An empty policy file compiles to nothing, as it always has.
    const empty = await compileBoth({ [policy('')]: '' });
    expect(empty.format).toBe('none');

    const declaresNothing = await compileBoth({ [policy('')]: 'rigor: minimal\n' });
    expect(declaresNothing.format).toBe('folders');
    expect(knownAreaIds(declaresNothing)).toEqual([]);
  });

  it('a map whose every policy file is broken is `folders` with no ids, never `none`', async () => {
    const invalidYaml = await compileBoth({ [policy('src')]: 'functionalArea: [unclosed\n' });
    expect(invalidYaml.format).toBe('folders');
    expect(invalidYaml.areas).toEqual([]);
    expect(knownAreaIds(invalidYaml)).toEqual([]);
    expect(hasCodeMap(invalidYaml)).toBe(true);
    expect(invalidYaml.warnings).toHaveLength(1);
    expect(invalidYaml.warnings[0]).toMatch(/^src\/_rogo\/policy\.yaml: invalid YAML — /);

    const schemaInvalid = await compileBoth({ [policy('')]: 'rigor: sloppy\n' });
    expect(schemaInvalid.format).toBe('folders');
    expect(knownAreaIds(schemaInvalid)).toEqual([]);
    expect(hasCodeMap(schemaInvalid)).toBe(true);
    expect(schemaInvalid.warnings[0]).toMatch(/^_rogo\/policy\.yaml: schema invalid — /);

    // A broken file beside an empty one: the broken one still counts.
    const brokenAndEmpty = await compileBoth({
      [policy('')]: '',
      [policy('src')]: 'functionalArea: [unclosed\n',
    });
    expect(brokenAndEmpty.format).toBe('folders');
  });

  it('`functionalAreas` needs a central list: without one it is ignored, with a warning', async () => {
    const index = await compileBoth({ [policy('src')]: 'functionalAreas: [billing]\n' });
    expect(index.areas[0]?.areas).toEqual([]);
    expect(index.warnings).toEqual([
      `src/_rogo/policy.yaml: functionalAreas is read only with a central list (${FUNCTIONAL_AREA_LIST_PATH}) — ignored; name one functionalArea here, or add the list`,
    ]);
  });
});

describe('coversSubfolders: false — a folder of loose files passes no functional area down', () => {
  it('central: its own files are claimed, a subfolder naming nothing is not; labels still inherit', async () => {
    const index = await compileBoth(
      withList({
        src: 'functionalArea: shared\ncoversSubfolders: false\nrisk: high\n',
        'src/new': 'rigor: minimal\n',
        'src/payments': 'functionalArea: payments\n',
      }),
    );

    expect(index.areas.map((a) => [a.dir, a.areas, a.coversSubfolders, a.risk])).toEqual([
      ['src', ['shared'], false, 'high'],
      ['src/new', [], true, 'high'],
      ['src/payments', ['payments'], true, 'high'],
    ]);
    expect(resolveLabels(index, 'src/wiring.ts')).toMatchObject({
      areas: ['shared'],
      unclaimed: false,
    });
    // A subfolder with no policy of its own, under it: no functional area, the labels as ever.
    expect(resolveLabels(index, 'src/other/thing.ts')).toMatchObject({
      areas: [],
      area: null,
      risk: 'high',
      unclaimed: true,
    });
    expect(resolveLabels(index, 'src/new/thing.ts')).toMatchObject({
      areas: [],
      rigor: 'minimal',
      risk: 'high',
      unclaimed: true,
    });
    expect(resolveLabels(index, 'src/payments/charge.ts').areas).toEqual(['payments']);
  });

  it('old format: the same — the subfolder has no functional area of its own and none passed down', async () => {
    const index = await compileBoth({
      [policy('src')]:
        'functionalArea: core\nname: Core\npurpose: Loose files.\ncoversSubfolders: false\n',
      [policy('src/new')]: 'risk: low\n',
    });
    expect(index.areas[1]).toMatchObject({
      dir: 'src/new',
      areas: [],
      area: null,
      name: '',
      purpose: '',
    });
    expect(resolveLabels(index, 'src/main.ts')).toMatchObject({ area: 'core', unclaimed: false });
    expect(resolveLabels(index, 'src/new/a.ts')).toMatchObject({ area: null, unclaimed: true });
    expect(resolveLabels(index, 'src/lib/a.ts')).toMatchObject({ area: null, unclaimed: true });
  });
});

describe('the functional area store — a branch that cannot be read', () => {
  class UnreadableGit extends FakeGitService {
    override listFilesAtBranch(): Promise<string[]> {
      return Promise.reject(new Error('fatal: repository not found'));
    }
  }

  it('is `unreadable`, never an empty map: no id is known and the map is invalid', async () => {
    const store = createInMemoryStore();
    const repo: Repository = {
      id: '00000000-0000-4000-8000-00000000cc01',
      projectId: 'proj-1',
      name: 'gone',
      description: null,
      repoUrl: 'https://github.com/acme/gone.git',
      defaultBranch: 'develop',
      clonePath: null,
      settings: {},
      isActive: true,
      createdAt: new Date('2020-01-01'),
      updatedAt: new Date('2020-01-01'),
    };
    store.repositories.set(repo.id, repo);
    const areaStore = new InMemoryFunctionalAreaStore(
      new UnreadableGit(store),
      new FakeRepositoryService(store),
    );

    const map = await areaStore.get(repo.id);
    expect(map?.index.format).toBe('unreadable');
    expect(map?.index.warnings).toEqual(['code map unavailable: fatal: repository not found']);
    expect(map?.headSha).toBeNull();
    const index = map?.index;
    if (index === undefined) throw new Error('no map');
    expect(knownAreaIds(index)).toEqual([]);
    expect(isInvalid(index)).toBe(true);
    expect(hasCodeMap(index)).toBe(true);
  });
});
