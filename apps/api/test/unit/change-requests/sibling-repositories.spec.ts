/* eslint-disable security/detect-non-literal-fs-filename -- the spec's own temporary folder */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeSiblingCheckouts } from '../../../src/change-requests/core/ports/__fakes__/FakeSiblingCheckouts.js';
import {
  registerSiblingCheckouts,
  resetSiblingCheckouts,
} from '../../../src/change-requests/core/ports/SiblingCheckouts.port.js';
import {
  intakePinsReader,
  type ReviewFiles,
  registerReviewPins,
  reviewFilesOf,
} from '../../../src/change-requests/core/scope/review-repositories.js';
import { siblingReadsOf } from '../../../src/change-requests/core/scope/sibling-repositories.js';
import { workingReadsOf } from '../../../src/change-requests/core/scope/working-reads.js';
import {
  type IOrgDirectory,
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest, Repository } from '../../../src/shared/core/domain/types.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeRepositoryService } from '../../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const INTAKE = { origin: { feature: 'cr-intake', id: 'intake-1' } };
const PIPELINE_SHA = 'b'.repeat(40);

let root: string;
let checkouts: FakeSiblingCheckouts;
let pins: Record<string, string>;
let created: { changeRequestId: string; repositoryId: string }[];

const crOf =
  (metadata: unknown, more: Partial<ChangeRequest> = {}) =>
  () =>
    Promise.resolve({
      id: 'cr-1',
      repositoryId: 'visuals',
      metadata,
      ...more,
    } as unknown as ChangeRequest);

function pinned(read: Record<string, string>): void {
  pins = read;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'siblings-'));
  await mkdir(path.join(root, 'cr-1/pipeline/src'), { recursive: true });
  await writeFile(path.join(root, 'cr-1/pipeline/src/events.ts'), 'export const CLEAR = 1;\n');
  created = [{ changeRequestId: 'cr-1', repositoryId: 'visuals' }];
  const store = createInMemoryStore();
  for (const id of ['visuals', 'pipeline', 'kiosk']) {
    store.repositories.set(id, { id, name: id } as Repository);
  }
  store.shaTrees.set(PIPELINE_SHA, new Map([['src/events.ts', 'export const CLEAR = 1;\n']]));
  registerRepositoryService(new FakeRepositoryService(store));
  registerGitService(new FakeGitService(store));
  registerReviewPins(
    intakePinsReader(() => ({
      changeRequests: (id) => Promise.resolve(id === 'intake-1' ? created : []),
      get: (id) => Promise.resolve(id === 'intake-1' ? { pinned: pins } : null),
    })),
  );
  checkouts = new FakeSiblingCheckouts(root);
  registerSiblingCheckouts(checkouts);
  pinned({ visuals: 'a'.repeat(40), pipeline: PIPELINE_SHA });
});

afterEach(async () => {
  registerReviewPins();
  resetSiblingCheckouts();
  resetRepositoryService();
  resetGitService();
  resetOrgDirectory();
  await rm(root, { recursive: true, force: true });
});

describe('the other repositories a change request reads', () => {
  it('are the ones its intake pinned, its own left out, checked out once', async () => {
    const reads = siblingReadsOf(crOf(INTAKE));
    expect(checkouts.prepared).toEqual([]);

    await expect(reads.list()).resolves.toEqual(['_repositories/pipeline/src/events.ts']);
    await expect(reads.read('_repositories/pipeline/src/events.ts')).resolves.toContain('CLEAR');

    expect(checkouts.prepared).toEqual([
      { changeRequestId: 'cr-1', pins: [{ repositoryId: 'pipeline', sha: PIPELINE_SHA }] },
    ]);
  });

  it('answer nothing for a path that is not theirs or leads out', async () => {
    const reads = siblingReadsOf(crOf(INTAKE));
    await expect(reads.read('src/events.ts')).resolves.toBeNull();
    await expect(reads.read('_repositories/kiosk/src/events.ts')).resolves.toBeNull();
    await writeFile(path.join(root, 'cr-1/secret.txt'), 'x');
    await expect(reads.read('_repositories/pipeline/../secret.txt')).resolves.toBeNull();
  });

  it('are none for a change request no intake made, or one that read a single repository', async () => {
    await expect(siblingReadsOf(crOf({})).list()).resolves.toEqual([]);
    pinned({ visuals: 'a'.repeat(40) });
    await expect(siblingReadsOf(crOf(INTAKE)).list()).resolves.toEqual([]);
    expect(checkouts.prepared).toEqual([]);
  });

  it('are asked for again after a checkout that failed', async () => {
    checkouts.failNext();
    const reads = siblingReadsOf(crOf(INTAKE));
    await expect(reads.list()).rejects.toThrow('no clone');
    await expect(reads.list()).resolves.toHaveLength(1);
  });

  it('are none when the intake named did not create this change request in this repository', async () => {
    created = [{ changeRequestId: 'cr-2', repositoryId: 'visuals' }];
    await expect(siblingReadsOf(crOf(INTAKE)).list()).resolves.toEqual([]);
    created = [{ changeRequestId: 'cr-1', repositoryId: 'kiosk' }];
    await expect(siblingReadsOf(crOf(INTAKE)).list()).resolves.toEqual([]);
    await expect(
      siblingReadsOf(crOf({ origin: { feature: 'cr-intake', id: 'intake-2' } })).list(),
    ).resolves.toEqual([]);
    expect(checkouts.prepared).toEqual([]);
  });

  it('are read from the pinned commit even where the change request has a file at that path', async () => {
    const local = '_repositories/pipeline/src/events.ts';
    const reads = workingReadsOf(
      { readsSiblings: true },
      {
        git: { readWorking: (file) => Promise.resolve(file === local ? 'local copy' : null) },
        siblings: siblingReadsOf(crOf(INTAKE)),
      },
      () => Promise.resolve([local]),
    );
    await expect(reads.readWorking(local)).resolves.toContain('CLEAR');
    await expect(reads.readWorking('_repositories/kiosk/x.ts')).resolves.toBeNull();
  });

  it('are listed under the same paths for a reviewer and for the architect', async () => {
    const working: ReviewFiles = {
      readWorking: () => Promise.resolve(null),
      listWorking: () => Promise.resolve(['src/own.ts']),
    };
    const source = {
      git: working,
      reviewFiles: (files: ReviewFiles) => reviewFilesOf(crOf(INTAKE), files),
      siblings: siblingReadsOf(crOf(INTAKE)),
    };
    const reviewer = workingReadsOf({ stepTools: ['run_experiment'] }, source, working.listWorking);
    const architect = workingReadsOf({ readsSiblings: true }, source, working.listWorking);
    const other = async (reads: typeof reviewer) =>
      (await reads.listWorking())
        .filter((file) => file.startsWith('_repositories/'))
        .toSorted((a, b) => a.localeCompare(b));
    expect(await other(reviewer)).toEqual(['_repositories/pipeline/src/events.ts']);
    expect(await other(architect)).toEqual(await other(reviewer));
    const plain = workingReadsOf({}, source, working.listWorking);
    expect(await plain.listWorking()).toEqual(['src/own.ts']);
  });

  it('come from a seed only for a change request the test seed created', async () => {
    registerReviewPins();
    registerOrgDirectory({
      customerOfRepository: () => Promise.resolve('customer-1'),
    } as unknown as IOrgDirectory);
    const seed = { seed: { reviewPins: { pipeline: PIPELINE_SHA } } };
    const seeded = crOf(seed, { createdBy: 'cr-test-seed', originKey: 'seed:plan_review' });
    await expect(siblingReadsOf(seeded).list()).resolves.toEqual([
      '_repositories/pipeline/src/events.ts',
    ]);
    await expect(siblingReadsOf(crOf(seed)).list()).resolves.toEqual([]);
    await expect(
      siblingReadsOf(crOf(seed, { createdBy: 'cr-test-seed', originKey: 'manual' })).list(),
    ).resolves.toEqual([]);
  });
});
