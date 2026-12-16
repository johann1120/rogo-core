// `settle_functional_area` (functional-area-unused-entry-fixable 1.1, 1.2, 1.4): the developer
// settles an existing entry of the CR's list that no changed code lands in — the final review's
// `functional_area_listed_unused` — by keeping it with `unusedReason` or dropping it with a reason,
// one revision `revisedBy: developer`. It refuses an id not on the list, a new or amended entry (the
// design's), a drop that leaves no primary, and a drop that turns a changed code file off the list.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from a mkdtemp root */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  functionalAreaTools,
  SETTLE_FUNCTIONAL_AREA,
  settleFunctionalArea,
} from '../../../src/change-requests/core/activities/developer/functional-areas.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { listedUnusedIds } from '../../../src/governance/core/code-map-driven-governance/functional-area-check.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  type IGitService,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { TestFunctionalAreaList } from '../../_helpers/store-records.js';

const LIST = `functionalAreas:
  - id: app
    name: App
    purpose: The app.
  - id: billing
    name: Billing
    purpose: Bills.
    parent: app
  - id: docs
    name: Docs
    purpose: The docs.
hubs: []
`;

const APP: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'app',
  role: 'touched',
  reason: 'the app',
};
const DOCS: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'docs',
  role: 'primary',
  reason: 'the docs',
};
const BILLING_NEW: CrFunctionalAreaEntry = {
  status: 'amend',
  functionalAreaId: 'billing',
  role: 'touched',
  reason: 'billing renamed',
  changes: { name: 'Billing and invoices' },
};

let worktree: string;
let store: TestFunctionalAreaList;

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'settle-functional-area-'));
  for (const [rel, content] of Object.entries({
    '_rogo/functional-area-list.yaml': LIST,
    'src/_rogo/policy.yaml': 'functionalAreas: [app]\n',
    'src/billing/_rogo/policy.yaml': 'functionalAreas: [billing]\n',
    'docs/_rogo/policy.yaml': 'functionalAreas: [docs]\n',
  })) {
    await mkdir(path.dirname(path.join(worktree, rel)), { recursive: true });
    await writeFile(path.join(worktree, rel), content);
  }
  store = new TestFunctionalAreaList();
  registerFunctionalAreaListStore(store);
});

afterEach(async () => {
  resetFunctionalAreaListStore();
  resetGitService();
  resetChangeRequestService();
  await rm(worktree, { recursive: true, force: true });
});

async function seed(entries: CrFunctionalAreaEntry[]): Promise<void> {
  await store.revise({ changeRequestId: 'cr-1', entries, revisedBy: 'cr_intake' });
}

async function current(): Promise<CrFunctionalAreaEntry[]> {
  return (await store.current('cr-1'))?.entries ?? [];
}

function settle(
  functionalAreaId: string,
  settlement: { unusedReason: string } | { dropReason: string },
  changed: readonly string[] = [],
) {
  return settleFunctionalArea({
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-fix',
    functionalAreaId,
    settlement,
    reach: async () => ({ index: await compileAreaIndex(worktree), changed }),
  });
}

describe('settleFunctionalArea', () => {
  it('keeps an entry with its unusedReason — a primary one too — as the developer’s revision', async () => {
    await seed([APP, DOCS]);
    const result = await settle('docs', { unusedReason: 'The docs page only links to it.' });
    expect(result.settled).toBe('kept');
    expect((await current()).find((e) => e.functionalAreaId === 'docs')).toMatchObject({
      role: 'primary',
      unusedReason: 'The docs page only links to it.',
    });
    const history = await store.history('cr-1');
    expect(history.at(-1)).toMatchObject({
      revisedBy: 'developer',
      activityRecordId: 'rec-fix',
      changes: { added: [], dropped: [], changed: ['docs'] },
    });
  });

  it('drops an entry with its reason', async () => {
    await seed([APP, DOCS]);
    const result = await settle('app', {
      dropReason: 'The spec change that used it was withdrawn.',
    });
    expect(result.settled).toBe('dropped');
    expect((await current()).map((e) => e.functionalAreaId)).toEqual(['docs']);
    expect((await store.history('cr-1')).at(-1)).toMatchObject({
      revisedBy: 'developer',
      changes: { dropped: ['app'] },
    });
  });

  it('refuses an id not on the list', async () => {
    await seed([APP, DOCS]);
    await expect(settle('billing', { unusedReason: 'x' })).rejects.toThrow(
      /billing is not on the change request's functional area list.*app, docs/,
    );
  });

  it('refuses a new or amended entry: the design owns it, needsDesignChange is the way out', async () => {
    await seed([APP, DOCS, BILLING_NEW]);
    await expect(settle('billing', { unusedReason: 'x' })).rejects.toThrow(
      /amended functional area: the design owns it.*needsDesignChange/,
    );
    await expect(settle('billing', { dropReason: 'x' })).rejects.toThrow(/needsDesignChange/);
  });

  it('refuses a drop that leaves the list with no primary', async () => {
    await seed([APP, DOCS]);
    await expect(settle('docs', { dropReason: 'x' })).rejects.toThrow(/no primary functional area/);
    expect(await current()).toEqual([APP, DOCS]);
  });

  it('refuses dropping a parent whose code sits in an unlisted child — it would turn it off the list', async () => {
    await seed([APP, DOCS]);
    await expect(
      settle('app', { dropReason: 'nothing lands in app itself' }, ['src/billing/charge.ts']),
    ).rejects.toThrow(/outside the list: src\/billing\/charge\.ts → billing/);
    expect(await current()).toEqual([APP, DOCS]);
  });

  it('a settled entry is no longer reported unused by the merge check’s rule', async () => {
    await seed([APP, DOCS]);
    const index = await compileAreaIndex(worktree);
    const changed = ['docs/guide.md'];
    expect(listedUnusedIds({ list: await current(), index, baseIndex: index, changed })).toEqual([
      'app',
    ]);
    await settle('app', { unusedReason: 'Its one spec change was withdrawn.' });
    expect(listedUnusedIds({ list: await current(), index, baseIndex: index, changed })).toEqual(
      [],
    );
  });
});

function tool(): SessionToolDefinition {
  const found = functionalAreaTools({
    worktreePath: worktree,
    crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-x'),
    activityRecordId: 'rec-fix',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
  }).find((t) => t.name === SETTLE_FUNCTIONAL_AREA);
  if (found === undefined) throw new Error('no settle tool');
  return found;
}

// The CR's change as git reports it: the worktree against the merge base, untracked included.
function gitWith(changed: string[]): void {
  registerChangeRequestService({
    findById: () =>
      Promise.resolve({
        id: 'cr-1',
        repositoryId: 'repo-1',
        targetBranch: 'main',
        featureBranchName: 'cr-1-x',
      }),
  } as unknown as IChangeRequestService);
  registerGitService({
    mergeBase: () => Promise.resolve('base-sha'),
    changedFiles: () =>
      Promise.resolve(changed.map((p) => ({ path: p, op: 'M', additions: 1, deletions: 0 }))),
    listFilesAtSha: () => Promise.resolve([]),
    readFileAtSha: () => Promise.resolve(null),
  } as unknown as IGitService);
}

describe('the settle_functional_area tool', () => {
  it('wants exactly one of unusedReason or dropReason', async () => {
    await seed([APP, DOCS]);
    await expect(tool().handler({ functionalAreaId: 'app' }, {} as never)).rejects.toThrow(
      /exactly one/,
    );
    await expect(
      tool().handler({ functionalAreaId: 'app', unusedReason: 'a', dropReason: 'b' }, {} as never),
    ).rejects.toThrow(/exactly one/);
  });

  it('keeps an entry without reading git', async () => {
    await seed([APP, DOCS]);
    const out = await tool().handler(
      { functionalAreaId: 'app', unusedReason: 'withdrawn' },
      {} as never,
    );
    expect(out).toMatchObject({ functionalAreaId: 'app', settled: 'kept' });
  });

  it('judges a drop on the CR’s changed paths', async () => {
    await seed([APP, DOCS]);
    gitWith(['src/billing/charge.ts']);
    await expect(
      tool().handler({ functionalAreaId: 'app', dropReason: 'x' }, {} as never),
    ).rejects.toThrow(/outside the list/);
    gitWith(['docs/guide.md']);
    const out = await tool().handler(
      { functionalAreaId: 'app', dropReason: 'nothing lands' },
      {} as never,
    );
    expect(out).toMatchObject({ settled: 'dropped' });
  });
});
