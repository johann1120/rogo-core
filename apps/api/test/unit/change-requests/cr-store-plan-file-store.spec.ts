// The plan through the CR store (one-cr-store 9.2, 9.3): `CrStorePlanFileStore` reads the change
// request's latest `plan.yaml` revision from the store and writes the store first, then the
// export. Run on the fakes — the in-memory store's documents, its outbox and the fake worktree —
// against the port's contract, plus what only the store can hold: a read that answers with the
// worktree gone, and an export that is the stored bytes.

import { type PlanFile, planFileSchema } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { CrStorePlanFileStore } from '../../../src/change-requests/core/deliverables/plan-file-store.js';
import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeWorkspace } from '../../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { folderExportOver } from '../../_helpers/folder-export.js';
import { describePortContract } from '../../port-contracts/PlanFileStore.contract.js';

const WORKTREE = '/worktrees/cr-plan';
const FOLDER = '_rogo/change-requests/CR-1-x';
const PLAN = `${FOLDER}/plan.yaml`;

function world() {
  const memory = createInMemoryStore();
  const documents = new FakeProducedDocumentRepository(memory);
  const git = new FakeGitService(memory);
  const workspace = new FakeWorkspace(git);
  const retention = new CrDocumentRetention({
    git,
    documents,
    changeRequests: { findById: () => Promise.resolve(null) },
    folder: folderExportOver({ memory, documents, workspace, git }),
  });
  const plans = new CrStorePlanFileStore(
    () => documents,
    () => retention,
  );
  return { memory, documents, git, workspace, plans };
}

const plan: PlanFile = {
  version: 1,
  cr: 'CR-1',
  summary: 'Store plan',
  status: 'planned',
  phases: [
    {
      id: 'P1',
      title: 'One',
      status: 'pending',
      satisfies: ['R1'],
      files: ['src/a.ts'],
      beyondCode: [],
      steps: [
        {
          id: 'S1',
          title: 'Do it',
          does: ['It'],
          files: ['src/a.ts'],
          doneMeans: ['Done'],
          after: [],
          status: 'pending',
        },
      ],
    },
  ],
};

describe('CrStorePlanFileStore (contract)', () => {
  let w = world();
  describePortContract('CrStorePlanFileStore', () =>
    Promise.resolve({
      get port() {
        return w.plans;
      },
      changeRequestId: 'cr-plan-contract',
      worktreePath: WORKTREE,
      crDocsDir: `${WORKTREE}/${FOLDER}`,
      readRetained: async () =>
        (await w.documents.latest('cr-plan-contract', PLAN))?.content ?? null,
      // A malformed plan as the store holds it (a person's hand-edit imported, an old revision).
      seedInvalid: async () => {
        await w.documents.save('cr-plan-contract', null, PLAN, 'not: [valid, plan', 'bad');
      },
      reset: () => {
        w = world();
        return Promise.resolve();
      },
    }),
  );
});

describe('CrStorePlanFileStore — the store is the source, the worktree its export', () => {
  let w = world();
  afterEach(() => {
    w = world();
  });

  it('writes the store first, then exports exactly the stored bytes', async () => {
    await w.plans.write(WORKTREE, `${WORKTREE}/${FOLDER}`, plan, 'cr');
    const stored = await w.documents.latest('cr', PLAN);
    expect(planFileSchema.parse(parseYaml(stored?.content ?? ''))).toEqual(plan);
    const exported = await w.workspace
      .open({ worktreePath: WORKTREE, crDocsDir: FOLDER })
      .read('plan.yaml');
    expect(exported).toBe(stored?.content);
    // The write was no attempt's: its export entry is marked once its bytes are in the worktree.
    expect(w.memory.crOutboxExports.map((row) => row.exportedAt !== null)).toEqual([true]);
  });

  it('answers with the worktree gone, and with a relative folder as with an absolute one', async () => {
    await w.plans.write(WORKTREE, `${WORKTREE}/${FOLDER}`, plan, 'cr');
    w.memory.worktrees.clear();
    expect(await w.plans.read('/gone', FOLDER, 'cr')).toEqual(plan);
    expect(await w.plans.read(WORKTREE, `${WORKTREE}/${FOLDER}`, 'cr')).toEqual(plan);
  });

  it('reads the change request it is asked for, never another one at the same folder', async () => {
    await w.plans.write(WORKTREE, `${WORKTREE}/${FOLDER}`, plan, 'cr');
    expect(await w.plans.read(WORKTREE, `${WORKTREE}/${FOLDER}`, 'other-cr')).toBeNull();
  });

  it('a store that cannot be read is no plan, logged', async () => {
    const plans = new CrStorePlanFileStore(
      () => ({ latest: () => Promise.reject(new Error('store unavailable')) }),
      () => ({ write: () => Promise.reject(new Error('unexpected write')) }),
    );
    expect(await plans.read(WORKTREE, FOLDER, 'cr')).toBeNull();
  });
});
