// The coder creates the change request's new functional areas (15-functional-domain-gates, 15.8):
// `write_functional_area` writes a new or amended entry of the list into the worktree's code map
// through the map's one writer — the central list and a pointer policy, the older format's folder
// policy, and on a repository with no map a new central list (Open decision 3 as amended) — and
// again is a no-op; it refuses an id not on the list. `add_touched_functional_area` appends one
// touched entry, the list's next revision. The Null developer writes what its phase creates.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from a mkdtemp root */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import {
  crNumberOfDocsDir,
  functionalAreaTools,
  writeFunctionalArea,
} from '../../../src/change-requests/core/activities/developer/functional-areas.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerGateFindings } from '../../../src/change-requests/core/activities/developer/gate.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { offListPaths } from '../../../src/governance/core/code-map-driven-governance/functional-area-check.js';
import { definitionsOf } from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import { resolveLabels } from '../../../src/governance/core/code-map-driven-governance/labels.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestFunctionalAreaList } from '../../_helpers/store-records.js';

const LIST = `functionalAreas:
  - id: sample-app
    name: Sample App
    purpose: The app.
hubs: []
`;

const ROUNDING: CrFunctionalAreaEntry = {
  status: 'new',
  functionalAreaId: 'rounding',
  role: 'touched',
  reason: 'rounding is its own capability',
  name: 'Rounding',
  purpose: 'Rounds a sum.',
  parent: 'sample-app',
  crossCutting: false,
  dir: 'src/rounding',
};
const APP: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'sample-app',
  role: 'primary',
  reason: 'the app',
};

let worktree: string;

async function put(files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(worktree, rel)), { recursive: true });
    await writeFile(path.join(worktree, rel), content);
  }
}

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'write-functional-area-'));
});

afterEach(async () => {
  resetFunctionalAreaListStore();
  await rm(worktree, { recursive: true, force: true });
});

describe('writeFunctionalArea', () => {
  it('central list: adds the entry and a pointer policy, and the compiler reads them back', async () => {
    await put({
      '_rogo/functional-area-list.yaml': LIST,
      '_rogo/policy.yaml': 'functionalAreas: [sample-app]\n',
      'src/add.ts': 'x',
    });
    const result = await writeFunctionalArea({
      worktreePath: worktree,
      crNumber: 7,
      entry: ROUNDING,
    });
    expect(result).toEqual({
      written: ['_rogo/functional-area-list.yaml', 'src/rounding/_rogo/policy.yaml'],
      already: false,
      warnings: [],
    });
    const index = await compileAreaIndex(worktree);
    expect(definitionsOf(index).find((d) => d.id === 'rounding')?.parent).toBe('sample-app');
    expect(resolveLabels(index, 'src/rounding/round.ts').areas).toEqual(['rounding']);
    expect(index.hierarchyErrors).toEqual([]);
  });

  it('is idempotent: an id the map already defines is not written again', async () => {
    await put({ '_rogo/functional-area-list.yaml': LIST });
    await writeFunctionalArea({ worktreePath: worktree, crNumber: 7, entry: ROUNDING });
    const listAfter = await readFile(
      path.join(worktree, '_rogo/functional-area-list.yaml'),
      'utf8',
    );
    const again = await writeFunctionalArea({
      worktreePath: worktree,
      crNumber: 7,
      entry: ROUNDING,
    });
    expect(again).toEqual({ written: [], already: true, warnings: [] });
    expect(await readFile(path.join(worktree, '_rogo/functional-area-list.yaml'), 'utf8')).toBe(
      listAfter,
    );
  });

  it('older format: the definition goes into the folder’s own policy', async () => {
    await put({
      'src/_rogo/policy.yaml': 'functionalArea: sample-app\nname: App\npurpose: The app.\n',
    });
    const result = await writeFunctionalArea({
      worktreePath: worktree,
      crNumber: 7,
      entry: ROUNDING,
    });
    expect(result.written).toEqual(['src/rounding/_rogo/policy.yaml']);
    expect(await readFile(path.join(worktree, 'src/rounding/_rogo/policy.yaml'), 'utf8')).toContain(
      'functionalArea: rounding',
    );
  });

  it('no map at all: starts a central list in the current format, with the folder pointing at it', async () => {
    const root = { ...ROUNDING, parent: undefined };
    const result = await writeFunctionalArea({ worktreePath: worktree, crNumber: 7, entry: root });
    expect(result.written).toEqual([
      '_rogo/functional-area-list.yaml',
      'src/rounding/_rogo/policy.yaml',
    ]);
    const index = await compileAreaIndex(worktree);
    expect(index.format).toBe('central');
    expect(definitionsOf(index).map((d) => d.id)).toEqual(['rounding']);
    expect(await readFile(path.join(worktree, 'src/rounding/_rogo/policy.yaml'), 'utf8')).toContain(
      'functionalAreas:\n  - rounding',
    );
  });

  it('refuses an existing entry: there is nothing to write', async () => {
    await expect(
      writeFunctionalArea({ worktreePath: worktree, crNumber: 7, entry: APP }),
    ).rejects.toThrow(/existing functional area/);
  });

  it('reads the CR number off the docs dir', () => {
    expect(crNumberOfDocsDir('/w/_rogo/change-requests/CR-12-rounding')).toBe(12);
    expect(crNumberOfDocsDir('/w/elsewhere')).toBe(0);
  });
});

async function tools(): Promise<{
  store: TestFunctionalAreaList;
  byName: Map<string, SessionToolDefinition>;
}> {
  const store = new TestFunctionalAreaList();
  registerFunctionalAreaListStore(store);
  await store.revise({ changeRequestId: 'cr-1', entries: [APP], revisedBy: 'cr_intake' });
  await store.revise({
    changeRequestId: 'cr-1',
    entries: [APP, ROUNDING],
    revisedBy: 'solution_architect',
  });
  const list = functionalAreaTools({
    worktreePath: worktree,
    crDocsDir: path.join(worktree, '_rogo/change-requests/CR-3-rounding'),
    activityRecordId: 'rec-dev',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
  });
  return { store, byName: new Map(list.map((tool) => [tool.name, tool])) };
}

describe('the coder’s tools', () => {
  it('write_functional_area writes a listed new entry and refuses one not on the list', async () => {
    await put({ '_rogo/functional-area-list.yaml': LIST, 'src/add.ts': 'x' });
    const { byName } = await tools();
    const write = byName.get('write_functional_area');
    expect(await write?.handler({ functionalAreaId: 'rounding' }, {} as never)).toMatchObject({
      functionalAreaId: 'rounding',
      written: ['_rogo/functional-area-list.yaml', 'src/rounding/_rogo/policy.yaml'],
    });
    await expect(write?.handler({ functionalAreaId: 'sample-app' }, {} as never)).rejects.toThrow(
      /not a new or amended functional area on the list. The ones to write are: rounding/,
    );
  });

  it('add_touched_functional_area appends one touched entry as the developer’s revision', async () => {
    await put({
      '_rogo/functional-area-list.yaml': `${LIST.replace('hubs: []\n', '')}  - id: styling\n    name: Styling\n    purpose: Looks.\n    crossCutting: true\nhubs: []\n`,
    });
    const { store, byName } = await tools();
    const add = byName.get('add_touched_functional_area');
    expect(
      await add?.handler(
        { functionalAreaId: 'styling', reason: 'the shared formatter' },
        {} as never,
      ),
    ).toEqual({ functionalAreaId: 'styling', recorded: 'touched', revision: 3 });
    const history = await store.history('cr-1');
    expect(history.at(-1)).toMatchObject({
      revisedBy: 'developer',
      activityRecordId: 'rec-dev',
      changes: { added: ['styling'], dropped: [], changed: [] },
    });
    expect(
      await add?.handler({ functionalAreaId: 'styling', reason: 'again' }, {} as never),
    ).toEqual({ functionalAreaId: 'styling', recorded: 'already on the list' });
    await expect(
      add?.handler({ functionalAreaId: 'nowhere', reason: 'r' }, {} as never),
    ).rejects.toThrow(/not a functional area the code map declares/);
  });

  it('both refuse on a change request without a list', async () => {
    registerFunctionalAreaListStore(new TestFunctionalAreaList());
    const [write] = functionalAreaTools({
      worktreePath: worktree,
      crDocsDir: worktree,
      activityRecordId: 'rec',
      changeRequestId: 'cr-none',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
    });
    await expect(write?.handler({ functionalAreaId: 'rounding' }, {} as never)).rejects.toThrow(
      /no functional area list/,
    );
  });
});

describe('the Null developer writes what its phase creates', () => {
  it('nullPrepare writes the map files, and the canned report lists them and passes the gate', async () => {
    await put({
      '_rogo/functional-area-list.yaml': LIST,
      '_rogo/policy.yaml': 'functionalAreas: [sample-app]\n',
    });
    const ctx: DeveloperGateContext = {
      listing: null,
      pathExists: (rel) => rel === '_rogo/functional-area-list.yaml' || rel === '_rogo/policy.yaml',
      areaIndex: await compileAreaIndex(worktree),
      plannedStepIds: [],
      draft: null,
      functionalAreaList: [APP, ROUNDING],
      phaseCreates: ['rounding'],
    };
    await developerContract.nullPrepare?.('minimal', ctx, {
      worktreePath: worktree,
      changeRequestId: 'cr-1',
      crNumber: 3,
      activityRecordId: 'rec',
    });
    expect(definitionsOf(await compileAreaIndex(worktree)).map((d) => d.id)).toContain('rounding');
    const canned = developerContract.nullPayload('minimal', ctx);
    expect(canned.fileChanges.slice(-2)).toEqual([
      expect.objectContaining({ filePath: '_rogo/functional-area-list.yaml', operation: 'modify' }),
      expect.objectContaining({ filePath: 'src/rounding/_rogo/policy.yaml', operation: 'create' }),
    ]);
    expect(developerGateFindings(canned, ctx)).toEqual([]);
  });
});

describe('the Null developer’s revise covers the reach its failed list names', () => {
  it('records the root file’s functional area as touched, so the reach rule passes', async () => {
    // The `dispute` scenario's code review cites `README.md:1`: a root file in the root policy's
    // functional area (`shared` on `sample-repo`), which the list does not name.
    await put({
      '_rogo/functional-area-list.yaml': `${LIST.replace('hubs: []\n', '')}  - id: shared\n    name: Shared\n    purpose: Tooling.\n    crossCutting: true\nhubs: []\n`,
      '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
      'src/_rogo/policy.yaml': 'functionalAreas: [sample-app]\n',
    });
    const store = new TestFunctionalAreaList();
    registerFunctionalAreaListStore(store);
    await store.revise({ changeRequestId: 'cr-1', entries: [APP], revisedBy: 'cr_intake' });
    const base = {
      summary: ['The phase works.'],
      fileChanges: [
        { filePath: 'src/change.ts', operation: 'create', isTest: false, summary: ['Changed.'] },
      ],
    };
    const plain: DeveloperGateContext = {
      listing: null,
      pathExists: () => true,
      areaIndex: await compileAreaIndex(worktree),
      plannedStepIds: [],
      draft: null,
      functionalAreaList: [APP],
      phaseCreates: [],
    };
    const ctx: DeveloperGateContext = {
      ...plain,
      revise: {
        baseRecordId: 'record-before',
        baseDigest: payloadDigest(base),
        basePayload: base,
        failedList: [
          {
            source: 'reviewer',
            reviewer: 'code_review_l2',
            producer: 'developer',
            obligationId: 'rule.logger-only#1',
            ledgerDigest: null,
            deliveryRecordId: 'record-before',
            reason: 'The work does not show it holds.',
            toHold: 'Show it holds.',
            anchor: 'README.md:1',
            findingId: 'c1',
          },
        ],
      },
    };
    expect(offListPaths(ctx.areaIndex, [APP], ['README.md'])).toEqual(['README.md → shared']);
    await developerContract.nullPrepare?.('full', ctx, {
      worktreePath: worktree,
      changeRequestId: 'cr-1',
      crNumber: 3,
      activityRecordId: 'rec-revise',
    });
    const history = await store.history('cr-1');
    expect(history.at(-1)).toMatchObject({
      revisedBy: 'developer',
      activityRecordId: 'rec-revise',
      changes: { added: ['shared'], dropped: [], changed: [] },
    });
    const list = (await store.current('cr-1'))?.entries ?? [];
    expect(offListPaths(ctx.areaIndex, list, ['README.md'])).toEqual([]);
    // The Null coder changes no code file, so the entry carries Padding's escape as every other
    // Null entry does (`functional_area_listed_unused` at the merge gate otherwise).
    expect(list.at(-1)).toMatchObject({
      functionalAreaId: 'shared',
      role: 'touched',
      unusedReason: 'The Null pipeline writes no code.',
    });
    // Not a revise: nothing is recorded.
    await developerContract.nullPrepare?.('full', plain, {
      worktreePath: worktree,
      changeRequestId: 'cr-1',
      crNumber: 3,
      activityRecordId: 'rec-next',
    });
    expect(await store.history('cr-1')).toHaveLength(history.length);
  });
});

describe('the canned developer payload with no gate context', () => {
  // The subscription stub submits `nullPayload('full', {})` (`StubSubscriptionRunners.submitCanned`):
  // with no map in hand there are no map files to add, and asking must not throw.
  it('builds without a map and adds no map files', () => {
    const payload = developerContract.nullPayload('full', {} as DeveloperGateContext) as {
      fileChanges: { filePath: string }[];
    };
    expect(payload.fileChanges.length).toBeGreaterThan(0);
    expect(payload.fileChanges.some((change) => change.filePath.includes('_rogo/'))).toBe(false);
  });
});
