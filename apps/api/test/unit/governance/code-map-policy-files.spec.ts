// Per-file functional areas in a folder policy (_plans/domain-refactor/00-tooling.md, 0.0): a
// policy's `files:` map names a file or a subfolder under its folder and gives it its own
// functional areas; the folder's `functionalAreas` stay the default, every label stays the
// folder's, the most specific key wins and a deeper policy wins over every key. Covers the
// schema, both compile entry points and their errors, the per-file lookup, coverage, the brief,
// the lint and the map's write half.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { isPolicyFileKey, mapProposalSchema, policyFileSchema } from '@rogo/api-schemas';
import { afterAll, describe, expect, it } from 'vitest';

import {
  compileAreaIndex,
  compileAreaIndexFromFiles,
  FUNCTIONAL_AREA_LIST_PATH,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  areaLine,
  areaListLines,
  areaMapBrief,
} from '../../../src/governance/core/code-map-driven-governance/brief.js';
import {
  allAreasOf,
  coverageOf,
  coveredLabels,
  fileEntriesOf,
} from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import {
  claimedBy,
  declaredAreas,
  filesForAreas,
  governingPolicy,
  resolveLabels,
  unclaimedFiles,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';
import {
  codeMapFindings,
  functionalAreaLines,
  policyFolderLines,
} from '../../../src/governance/core/code-map-driven-governance/lint.js';
import { promoteMapProposals } from '../../../src/governance/core/code-map-driven-governance/promote-map.js';

type Files = Record<string, string>;

const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function onDisk(files: Files): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'policy-files-'));
  scratch.push(root);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), content, 'utf8');
  }
  return root;
}

function reader(files: Files): (rel: string) => Promise<string | null> {
  const map = new Map(Object.entries(files));
  return (rel) => Promise.resolve(map.get(rel) ?? null);
}

function fromFiles(files: Files): Promise<CompiledAreaIndex> {
  return compileAreaIndexFromFiles(Object.keys(files), reader(files));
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
  - id: work-tracking
    name: Work tracking
    purpose: Tracking work.
  - id: work-orders
    name: Work orders
    purpose: Ordering work.
    parent: work-tracking
  - id: work-items
    name: Work items
    purpose: The items of work.
    parent: work-tracking
    formerly: [items]
  - id: billing
    name: Billing
    purpose: Money in.
`;

const WORK_POLICY = `functionalAreas: [work-tracking]
risk: high
files:
  order.ts: { functionalAreas: [work-orders] }
  list/: { functionalAreas: [work-items] }
  list/special.ts: { functionalAreas: [billing] }
`;

const CODE: Files = {
  'apps/api/src/work/index.ts': 'export {};\n',
  'apps/api/src/work/order.ts': 'export {};\n',
  'apps/api/src/work/list/one.ts': 'export {};\n',
  'apps/api/src/work/list/special.ts': 'export {};\n',
  'apps/api/src/work/list/deep/two.ts': 'export {};\n',
  'apps/api/src/work/list/inner/three.ts': 'export {};\n',
  'apps/api/src/work/other/four.ts': 'export {};\n',
};

const CENTRAL: Files = {
  [FUNCTIONAL_AREA_LIST_PATH]: LIST,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\nmaturity: mature\n',
  'apps/api/src/work/_rogo/policy.yaml': WORK_POLICY,
  // A deeper policy under a `files:` subfolder, naming no functional area of its own.
  'apps/api/src/work/list/inner/_rogo/policy.yaml': 'sensitivity: human-required\n',
  ...CODE,
};

const ALL_PATHS = Object.keys(CENTRAL);

// The central map with one policy replaced.
function withWorkPolicy(policy: string): Files {
  return { ...CENTRAL, 'apps/api/src/work/_rogo/policy.yaml': policy };
}

describe('policyFileSchema — files:', () => {
  it('takes a file, a subfolder and a deeper path, with or without a trailing /', () => {
    for (const key of ['order.ts', 'list/', 'list', 'list/special.ts', 'a/b/c.ts']) {
      expect(isPolicyFileKey(key), key).toBe(true);
    }
    const parsed = policyFileSchema.safeParse({
      functionalAreas: ['work-tracking'],
      files: { 'order.ts': { functionalAreas: ['work-orders'] } },
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses an absolute path, a climb, an empty, "." or ".." segment and a pattern', () => {
    for (const key of [
      '/order.ts',
      '../order.ts',
      'list/../order.ts',
      './order.ts',
      'list//one.ts',
      '/',
      '',
      '*.ts',
      'list/?.ts',
      'list/[ab].ts',
      'list/{a,b}.ts',
      String.raw`list\one.ts`,
    ]) {
      expect(isPolicyFileKey(key), key).toBe(false);
      const parsed = policyFileSchema.safeParse({
        files: { [key]: { functionalAreas: ['work-orders'] } },
      });
      expect(parsed.success, key).toBe(false);
    }
  });

  it('refuses a label on an entry — labels are the folder’s — and an empty areas list', () => {
    expect(
      policyFileSchema.safeParse({
        files: { 'order.ts': { functionalAreas: ['work-orders'], risk: 'high' } },
      }).success,
    ).toBe(false);
    expect(
      policyFileSchema.safeParse({ files: { 'order.ts': { functionalAreas: [] } } }).success,
    ).toBe(false);
    expect(policyFileSchema.safeParse({ files: { 'order.ts': {} } }).success).toBe(false);
  });

  it('a policy with a label on an entry is skipped with a schema warning at compile', async () => {
    const index = await compileBoth(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\nfiles:\n  order.ts: { functionalAreas: [work-orders], risk: high }\n',
      ),
    );
    expect(index.warnings).toEqual([
      expect.stringContaining(
        'apps/api/src/work/_rogo/policy.yaml: schema invalid — files.order.ts',
      ),
    ]);
    expect(index.areas.map((entry) => entry.dir)).not.toContain('apps/api/src/work');
  });
});

describe('compile — files: entries', () => {
  it('compiles to fileEntries, repo-root-relative, most specific first, both entry points alike', async () => {
    const index = await compileBoth(CENTRAL);
    expect(index.errors).toEqual([]);
    expect(index.warnings).toEqual([]);
    const work = index.areas.find((entry) => entry.dir === 'apps/api/src/work');
    expect(work?.areas).toEqual(['work-tracking']);
    expect(work?.risk).toBe('high');
    expect(work?.fileEntries).toEqual([
      { path: 'apps/api/src/work/list/special.ts', areas: ['billing'] },
      { path: 'apps/api/src/work/order.ts', areas: ['work-orders'] },
      { path: 'apps/api/src/work/list', areas: ['work-items'] },
    ]);
    // A policy naming none has no fileEntries at all.
    expect(index.areas.find((entry) => entry.dir === '')?.fileEntries).toBeUndefined();
  });

  it('records each path on its definition', async () => {
    const index = await compileBoth(CENTRAL);
    const filesOf = (id: string) => index.definitions.find((d) => d.id === id)?.files;
    expect(filesOf('work-orders')).toEqual(['apps/api/src/work/order.ts']);
    expect(filesOf('work-items')).toEqual(['apps/api/src/work/list']);
    expect(filesOf('billing')).toEqual(['apps/api/src/work/list/special.ts']);
    expect(filesOf('work-tracking')).toBeUndefined();
  });

  it('a deeper policy naming nothing under a files: subfolder inherits that entry’s areas', async () => {
    const index = await compileBoth(CENTRAL);
    const inner = index.areas.find((entry) => entry.dir === 'apps/api/src/work/list/inner');
    expect(inner?.areas).toEqual(['work-items']);
  });

  it('an id the list does not define is a hierarchy error', async () => {
    const index = await compileBoth(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\nfiles:\n  order.ts: { functionalAreas: [nope] }\n',
      ),
    );
    const message = `apps/api/src/work/_rogo/policy.yaml: files: "order.ts": functional area "nope" is not in ${FUNCTIONAL_AREA_LIST_PATH}`;
    expect(index.hierarchyErrors).toEqual([message]);
    expect(index.errors).toContain(message);
  });

  it('a former id is a hierarchy error naming the current one', async () => {
    const index = await compileBoth(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\nfiles:\n  order.ts: { functionalAreas: [items] }\n',
      ),
    );
    expect(index.hierarchyErrors).toEqual([
      'apps/api/src/work/_rogo/policy.yaml: files: "order.ts": "items" is a former id — a folder names the current one: "work-items"',
    ]);
  });

  it('a path that does not exist is an error', async () => {
    const index = await compileBoth(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\nfiles:\n  ghost.ts: { functionalAreas: [work-orders] }\n  gone/: { functionalAreas: [work-items] }\n',
      ),
    );
    expect(index.errors).toEqual([
      'apps/api/src/work/_rogo/policy.yaml: files: "ghost.ts" — apps/api/src/work/ghost.ts is not a file or folder in this repository',
      'apps/api/src/work/_rogo/policy.yaml: files: "gone/" — apps/api/src/work/gone is not a file or folder in this repository',
    ]);
    expect(index.hierarchyErrors).toEqual([]);
  });

  it('a key a deeper policy governs never applies, and is an error', async () => {
    const index = await compileBoth(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\nfiles:\n  list/inner/three.ts: { functionalAreas: [billing] }\n  list/inner: { functionalAreas: [billing] }\n',
      ),
    );
    expect(index.errors).toEqual([
      'apps/api/src/work/_rogo/policy.yaml: files: "list/inner/three.ts" never applies — apps/api/src/work/list/inner/_rogo/policy.yaml governs apps/api/src/work/list/inner/three.ts; name it there',
      'apps/api/src/work/_rogo/policy.yaml: files: "list/inner" never applies — apps/api/src/work/list/inner/_rogo/policy.yaml governs apps/api/src/work/list/inner; name it there',
    ]);
    // The deeper policy wins: the file takes the deeper folder's labels.
    expect(governingPolicy(index, 'apps/api/src/work/list/inner/three.ts')?.dir).toBe(
      'apps/api/src/work/list/inner',
    );
  });

  it('a key naming the same path twice is an error, the second ignored', async () => {
    const index = await compileBoth(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\nfiles:\n  list: { functionalAreas: [work-items] }\n  list/: { functionalAreas: [billing] }\n',
      ),
    );
    expect(index.errors).toEqual([
      'apps/api/src/work/_rogo/policy.yaml: files: "list/" names apps/api/src/work/list a second time — ignored',
    ]);
    expect(index.areas.find((entry) => entry.dir === 'apps/api/src/work')?.fileEntries).toEqual([
      { path: 'apps/api/src/work/list', areas: ['work-items'] },
    ]);
  });

  it('the older per-folder format ignores files: with a warning', async () => {
    const index = await compileBoth({
      'apps/api/src/work/_rogo/policy.yaml':
        'functionalArea: work\nname: Work\npurpose: Work.\nfiles:\n  order.ts: { functionalAreas: [work-orders] }\n',
      ...CODE,
    });
    expect(index.format).toBe('folders');
    expect(index.warnings).toEqual([
      `apps/api/src/work/_rogo/policy.yaml: files is read only with a central list (${FUNCTIONAL_AREA_LIST_PATH}) — ignored; give those files a folder policy of their own, or add the list`,
    ]);
    expect(index.areas[0]?.fileEntries).toBeUndefined();
    expect(resolveLabels(index, 'apps/api/src/work/order.ts').areas).toEqual(['work']);
  });
});

describe('the per-file lookup', () => {
  it('resolveLabels: the most specific entry, else the folder default; labels the folder’s', async () => {
    const index = await fromFiles(CENTRAL);
    const at = (file: string) => resolveLabels(index, file);
    expect(at('apps/api/src/work/index.ts')).toMatchObject({
      areas: ['work-tracking'],
      risk: 'high',
      unclaimed: false,
    });
    expect(at('apps/api/src/work/order.ts')).toMatchObject({
      areas: ['work-orders'],
      area: 'work-orders',
      risk: 'high',
      maturity: 'mature',
    });
    expect(at('apps/api/src/work/list/one.ts').areas).toEqual(['work-items']);
    expect(at('apps/api/src/work/list/deep/two.ts').areas).toEqual(['work-items']);
    expect(at('apps/api/src/work/list/special.ts')).toMatchObject({
      areas: ['billing'],
      risk: 'high',
    });
    expect(at('./apps/api/src/work/order.ts').areas).toEqual(['work-orders']);
    // A deeper policy wins over every key: its labels, the areas it inherits.
    expect(at('apps/api/src/work/list/inner/three.ts')).toMatchObject({
      areas: ['work-items'],
      sensitivity: 'human-required',
    });
    // A sibling whose name only starts with a key's is not under it.
    expect(at('apps/api/src/work/order.tsx').areas).toEqual(['work-tracking']);
    expect(at('apps/api/src/work/listing.ts').areas).toEqual(['work-tracking']);
  });

  it('governingPolicy and claimedBy say which policy and which entry', async () => {
    const index = await fromFiles(CENTRAL);
    const work = governingPolicy(index, 'apps/api/src/work/list/special.ts');
    expect(work?.dir).toBe('apps/api/src/work');
    expect(governingPolicy(index, 'apps/api/src/work/list/inner/three.ts')?.dir).toBe(
      'apps/api/src/work/list/inner',
    );
    expect(governingPolicy(index, 'README.md')?.dir).toBe('');
    if (work === null) throw new Error('no policy');
    expect(claimedBy(work, 'apps/api/src/work/list/special.ts')).toEqual({
      areas: ['billing'],
      fileEntry: 'apps/api/src/work/list/special.ts',
    });
    expect(claimedBy(work, 'apps/api/src/work/list/one.ts')).toEqual({
      areas: ['work-items'],
      fileEntry: 'apps/api/src/work/list',
    });
    expect(claimedBy(work, 'apps/api/src/work/index.ts')).toEqual({
      areas: ['work-tracking'],
      fileEntry: null,
    });
  });

  it('coversSubfolders: false keeps the default to the folder; files: entries still apply deeper', async () => {
    const index = await fromFiles(
      withWorkPolicy(
        'functionalAreas: [work-tracking]\ncoversSubfolders: false\nfiles:\n  list/: { functionalAreas: [work-items] }\n',
      ),
    );
    expect(resolveLabels(index, 'apps/api/src/work/index.ts').areas).toEqual(['work-tracking']);
    expect(resolveLabels(index, 'apps/api/src/work/list/one.ts').areas).toEqual(['work-items']);
    expect(resolveLabels(index, 'apps/api/src/work/other/four.ts')).toMatchObject({
      areas: [],
      unclaimed: true,
    });
  });

  it('filesForAreas follows the per-file lookup, a parent taking its children’s files', async () => {
    const index = await fromFiles(CENTRAL);
    expect(filesForAreas(index, ['work-orders'], ALL_PATHS)).toEqual([
      'apps/api/src/work/order.ts',
    ]);
    expect(filesForAreas(index, ['items'], ALL_PATHS)).toEqual([
      'apps/api/src/work/list/inner/_rogo/policy.yaml',
      'apps/api/src/work/list/one.ts',
      'apps/api/src/work/list/deep/two.ts',
      'apps/api/src/work/list/inner/three.ts',
    ]);
    expect(filesForAreas(index, ['billing'], ALL_PATHS)).toEqual([
      'apps/api/src/work/list/special.ts',
    ]);
    expect(filesForAreas(index, ['work-tracking'], ALL_PATHS)).toEqual([
      'apps/api/src/work/_rogo/policy.yaml',
      'apps/api/src/work/list/inner/_rogo/policy.yaml',
      'apps/api/src/work/index.ts',
      'apps/api/src/work/order.ts',
      'apps/api/src/work/list/one.ts',
      'apps/api/src/work/list/deep/two.ts',
      'apps/api/src/work/list/inner/three.ts',
      'apps/api/src/work/other/four.ts',
    ]);
  });

  it('unclaimedFiles: a file the root policy names in files: is claimed; its default is not', async () => {
    const files: Files = {
      [FUNCTIONAL_AREA_LIST_PATH]: LIST,
      '_rogo/policy.yaml':
        'functionalAreas: [shared]\nfiles:\n  src/wiring.ts: { functionalAreas: [billing] }\n',
      'src/wiring.ts': 'export {};\n',
      'src/other.ts': 'export {};\n',
    };
    const index = await compileBoth(files);
    expect(index.errors).toEqual([]);
    expect(unclaimedFiles(index, Object.keys(files))).toEqual(['src/other.ts']);
    expect(resolveLabels(index, 'src/wiring.ts')).toMatchObject({
      areas: ['billing'],
      unclaimed: false,
    });
  });
});

describe('hierarchy — coverage through files:', () => {
  it('fileEntriesOf and allAreasOf read an entry’s per-file areas', async () => {
    const index = await fromFiles(CENTRAL);
    const work = index.areas.find((entry) => entry.dir === 'apps/api/src/work');
    const root = index.areas.find((entry) => entry.dir === '');
    if (work === undefined || root === undefined) throw new Error('missing entry');
    expect(fileEntriesOf(work).map((file) => file.path)).toEqual([
      'apps/api/src/work/list/special.ts',
      'apps/api/src/work/order.ts',
      'apps/api/src/work/list',
    ]);
    expect(allAreasOf(work)).toEqual(['work-tracking', 'billing', 'work-orders', 'work-items']);
    expect(fileEntriesOf(root)).toEqual([]);
    expect(allAreasOf(root)).toEqual(['shared']);
  });

  it('a folder giving an id only to some files is one of its folders, with its labels', async () => {
    const index = await fromFiles(CENTRAL);
    expect(coverageOf(index, 'billing')).toEqual(['apps/api/src/work']);
    expect(coverageOf(index, 'work-orders')).toEqual(['apps/api/src/work']);
    expect(coverageOf(index, 'work-items')).toEqual([
      'apps/api/src/work',
      'apps/api/src/work/list/inner',
    ]);
    expect(coveredLabels(index, 'billing')).toMatchObject({ risk: 'high', maturity: 'mature' });
    expect(coveredLabels(index, 'work-items')).toMatchObject({
      risk: 'high',
      sensitivity: 'human-required',
    });
  });
});

describe('declaredAreas and the brief', () => {
  it('declaredAreas lists each id’s files: paths, its labels from the policy holding them', async () => {
    const index = await fromFiles(CENTRAL);
    const byId = new Map(declaredAreas(index).map((entry) => [entry.area, entry]));
    expect(byId.get('billing')).toMatchObject({
      dirs: [],
      files: ['apps/api/src/work/list/special.ts'],
      risk: 'high',
    });
    // `dirs` are the folders NAMING the id; list/inner inherits it.
    expect(byId.get('work-items')).toMatchObject({
      dirs: [],
      files: ['apps/api/src/work/list'],
    });
    expect(byId.get('work-tracking')).toMatchObject({ files: [] });
  });

  it('the brief carries files only where there are some, and the lines print them', async () => {
    const index = await fromFiles(CENTRAL);
    const brief = areaMapBrief(index);
    const byId = new Map(brief.areas.map((entry) => [entry.area, entry]));
    expect(byId.get('billing')?.files).toEqual(['apps/api/src/work/list/special.ts']);
    expect(byId.get('work-tracking')).not.toHaveProperty('files');
    const billing = byId.get('billing');
    if (billing === undefined) throw new Error('no billing');
    expect(areaLine(billing)).toBe(
      '- `billing` — Billing (apps/api/src/work/list/special.ts): Money in.',
    );
    expect(areaListLines(index)).toContain(
      '- `billing` — Billing (apps/api/src/work/list/special.ts): Money in.',
    );
    expect(areaListLines(index)).toContain(
      '  - `work-orders` — Work orders (apps/api/src/work/order.ts): Ordering work.',
    );
  });

  it('a line lists folders, then files, at most five in all', () => {
    expect(
      areaLine({
        area: 'x',
        name: 'X',
        dir: 'a',
        dirs: ['a', 'b'],
        files: ['c/one.ts', 'c/two.ts', 'c/three.ts', 'c/four.ts'],
        purpose: 'P.',
        features: [],
      }),
    ).toBe('- `x` — X (a/, b/, c/one.ts, c/two.ts, c/three.ts, … and 1 more): P.');
  });
});

describe('the lint', () => {
  it('lists each files: entry under its folder, sorted, and a definition’s files', async () => {
    const index = await fromFiles(CENTRAL);
    expect(policyFolderLines(index)).toEqual([
      './ → shared  sensitivity=normal maturity=mature',
      'apps/api/src/work/ → work-tracking  sensitivity=normal maturity=mature risk=high',
      '  apps/api/src/work/list → work-items',
      '  apps/api/src/work/list/special.ts → billing',
      '  apps/api/src/work/order.ts → work-orders',
      'apps/api/src/work/list/inner/ → work-items  sensitivity=human-required maturity=mature risk=high',
    ]);
    const lines = functionalAreaLines(index, []);
    expect(lines.find((line) => line.startsWith('billing'))).toContain(
      'dirs=none files=apps/api/src/work/list/special.ts',
    );
    expect(lines.find((line) => line.startsWith('work-tracking'))).not.toContain('files=');
  });

  it('a clean files: map lints clean; a files-only id is no coverless warning', async () => {
    const index = await fromFiles(CENTRAL);
    const findings = codeMapFindings(index, ALL_PATHS, []);
    expect(findings.errors).toEqual([]);
    expect(findings.warnings).toEqual([]);
  });

  it('every files: compile error is a lint error', async () => {
    const files = withWorkPolicy(
      'functionalAreas: [work-tracking]\nfiles:\n  ghost.ts: { functionalAreas: [work-orders] }\n  order.ts: { functionalAreas: [nope] }\n  list/inner: { functionalAreas: [work-items] }\n',
    );
    const index = await fromFiles(files);
    const { errors } = codeMapFindings(index, Object.keys(files), []);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('files: "ghost.ts" — apps/api/src/work/ghost.ts is not a file'),
        expect.stringContaining('files: "order.ts": functional area "nope" is not in'),
        expect.stringContaining('files: "list/inner" never applies'),
      ]),
    );
  });
});

describe('promoteMapProposals — files: entries', () => {
  it('a patch to a policy keeps its files: entries', async () => {
    const result = await promoteMapProposals({
      crNumber: 9,
      proposals: [
        mapProposalSchema.parse({
          kind: 'amend',
          functionalArea: 'billing',
          dir: 'apps/api/src/work',
          reason: 'Billing lives beside the work too.',
        }),
      ],
      index: await fromFiles(CENTRAL),
      readFile: reader(CENTRAL),
    });
    expect(result.warnings).toEqual([]);
    const policy = result.artifacts.find(
      (artifact) => artifact.relativePath === 'apps/api/src/work/_rogo/policy.yaml',
    );
    expect(policy?.content).toContain('order.ts: { functionalAreas: [work-orders] }');
    expect(policy?.content).toContain('list/special.ts: { functionalAreas: [billing] }');
    const after = await fromFiles({
      ...CENTRAL,
      [policy?.relativePath ?? '']: policy?.content ?? '',
    });
    expect(after.errors).toEqual([]);
    expect(resolveLabels(after, 'apps/api/src/work/order.ts').areas).toEqual(['work-orders']);
    expect(resolveLabels(after, 'apps/api/src/work/index.ts').areas).toEqual([
      'work-tracking',
      'billing',
    ]);
  });

  it('a folder label on an id with only files: entries is not written, and says why', async () => {
    const result = await promoteMapProposals({
      crNumber: 9,
      proposals: [
        mapProposalSchema.parse({
          kind: 'amend',
          functionalArea: 'billing',
          changes: { risk: 'low' },
          reason: 'Calmer now.',
        }),
      ],
      index: await fromFiles(CENTRAL),
      readFile: reader(CENTRAL),
    });
    expect(result.amendedIds).toEqual([]);
    expect(result.warnings).toEqual([
      'risk of "billing" not written: it has no folder of its own — only files: entries (apps/api/src/work/list/special.ts), whose labels are their folder\'s, and the amendment names none',
    ]);
  });
});
