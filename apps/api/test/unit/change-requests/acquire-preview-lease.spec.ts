// One try at a preview lease before `preview_deploy` runs
// (_plans/rogo-preview-cap-and-build.md, 2.1): no deploy file or an invalid one
// needs no lease; otherwise the store is asked at the live max. Entering and
// leaving the wait bump the CR's revision; nothing else does.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import type { CrChangeReason } from '../../../src/change-requests/core/domain/workflow.js';
import type { IChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { ICrChangeNotifier } from '../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import { makeAcquirePreviewLeaseFn } from '../../../src/change-requests/infrastructure/temporal/activities/acquire-preview-lease.js';
import { PREVIEW_MAX_CONCURRENT } from '../../../src/platform/core/domain/settings/review-and-ship.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

const DEPLOY = 'command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n';

async function worktreeWith(deployYaml: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'acquire-preview-'));
  if (deployYaml !== null) {
    await mkdir(path.join(root, '_rogo'), { recursive: true });
    await writeFile(path.join(root, '_rogo', 'deploy.yaml'), deployYaml, 'utf8');
  }
  return root;
}

interface Setup {
  leases: TestPreviewLeases;
  settings: FakeSettings;
  bumps: { crId: string; reason: CrChangeReason }[];
  acquire: (crId: string) => ReturnType<ReturnType<typeof makeAcquirePreviewLeaseFn>>;
}

function crRow(id: string): ChangeRequest {
  return {
    id,
    repositoryId: 'repo-1',
    crNumber: 1,
    slug: 's',
    featureBranchName: 'b',
  } as ChangeRequest;
}

// Every CR lives in the same worktree (the file is what matters), in repo-1.
function setup(worktreePath: string, leases = new TestPreviewLeases()): Setup {
  const settings = new FakeSettings();
  const bumps: Setup['bumps'] = [];
  const fn = makeAcquirePreviewLeaseFn({
    changeRequests: {
      findById: (id: string) => Promise.resolve(id === 'missing' ? null : crRow(id)),
    } as unknown as IChangeRequestService,
    git: {
      resolveWorktreePath: () => Promise.resolve(worktreePath),
    } as unknown as IGitService,
    previewLeases: leases,
    settings,
    crChanges: {
      bump: (crId: string, reason: CrChangeReason) => {
        bumps.push({ crId, reason });
        return Promise.resolve(1);
      },
    } satisfies ICrChangeNotifier,
  });
  return {
    leases,
    settings,
    bumps,
    acquire: (crId) => fn({ correlationId: 'corr-1', changeRequestId: crId }),
  };
}

describe('acquirePreviewLeaseFn', () => {
  it('needs no lease without a deploy file, or with an invalid one — and asks no store', async () => {
    for (const yaml of [null, '', 'command: not-an-array\n', '{ unclosed']) {
      const { leases, bumps, acquire } = setup(await worktreeWith(yaml));
      expect(await acquire('cr-1')).toEqual({ kind: 'not_needed' });
      expect(leases.rows.size).toBe(0);
      expect(bumps).toEqual([]);
    }
  });

  it('needs no lease for a deploy file that names only afterMerge', async () => {
    const { leases, bumps, acquire } = setup(
      await worktreeWith('afterMerge:\n  - scripts/after-merge.sh\n'),
    );

    expect(await acquire('cr-1')).toEqual({ kind: 'not_needed' });
    expect(leases.rows.size).toBe(0);
    expect(bumps).toEqual([]);
  });

  it('takes a free lease, named by its workflow, with no bump', async () => {
    const { leases, bumps, acquire } = setup(await worktreeWith(DEPLOY));
    expect(await acquire('cr-1')).toEqual({ kind: 'taken' });
    expect(leases.rows.get('cr-1')).toMatchObject({
      state: 'held',
      repositoryId: 'repo-1',
      workflowId: 'cr-cr-1',
    });
    expect(bumps).toEqual([]);
  });

  it('waits when every lease is held — at the live max — and bumps on entering only', async () => {
    const leases = new TestPreviewLeases((id) => ({
      repositoryName: 'rogo-mvp',
      number: Number(id.slice(3)),
    }));
    const { settings, bumps, acquire } = setup(await worktreeWith(DEPLOY), leases);
    await settings.override(PREVIEW_MAX_CONCURRENT, 1);
    expect(await acquire('cr-1')).toEqual({ kind: 'taken' });

    const first = await acquire('cr-2');
    expect(first).toMatchObject({
      kind: 'waiting',
      max: 1,
      holders: [{ changeRequestId: 'cr-1', repositoryName: 'rogo-mvp', number: 1 }],
    });
    const since = first.kind === 'waiting' ? first.since : '';
    expect(since).toBe(leases.rows.get('cr-2')?.requestedAt.toISOString());
    expect(bumps).toEqual([{ crId: 'cr-2', reason: 'preview.waiting' }]);

    // Still waiting: the same `since`, no second bump.
    const again = await acquire('cr-2');
    expect(again).toMatchObject({ kind: 'waiting', since });
    expect(bumps).toHaveLength(1);
  });

  it('a raised max lets the waiter through on its next try, and that bumps leaving', async () => {
    const { settings, bumps, acquire } = setup(await worktreeWith(DEPLOY));
    await settings.override(PREVIEW_MAX_CONCURRENT, 1);
    await acquire('cr-1');
    await acquire('cr-2');
    await settings.override(PREVIEW_MAX_CONCURRENT, 2);
    expect(await acquire('cr-2')).toEqual({ kind: 'taken' });
    expect(bumps).toEqual([
      { crId: 'cr-2', reason: 'preview.waiting' },
      { crId: 'cr-2', reason: 'preview.slot_taken' },
    ]);
  });

  it('re-acquiring a lease it holds is taken, with no bump (a redo or a Resume)', async () => {
    const { leases, bumps, acquire } = setup(await worktreeWith(DEPLOY));
    await acquire('cr-1');
    expect(await acquire('cr-1')).toEqual({ kind: 'taken' });
    expect(leases.rows.get('cr-1')?.state).toBe('held');
    expect(bumps).toEqual([]);
  });

  it('not needed any more: a waiting row from an earlier try goes, with a bump out', async () => {
    for (const next of [null, 'command: not-an-array\n']) {
      const root = await worktreeWith(DEPLOY);
      const { leases, settings, bumps, acquire } = setup(root);
      await settings.override(PREVIEW_MAX_CONCURRENT, 1);
      await acquire('cr-1');
      await acquire('cr-2');
      expect(leases.rows.get('cr-2')?.state).toBe('waiting');

      // The deploy file went away (or broke) — a redo, a new commit.
      const file = path.join(root, '_rogo', 'deploy.yaml');
      await (next === null ? rm(file) : writeFile(file, next, 'utf8'));

      expect(await acquire('cr-2')).toEqual({ kind: 'not_needed' });
      expect(leases.rows.has('cr-2')).toBe(false);
      expect(leases.rows.get('cr-1')?.state).toBe('held');
      expect(bumps).toEqual([
        { crId: 'cr-2', reason: 'preview.waiting' },
        { crId: 'cr-2', reason: 'preview.slot_taken' },
      ]);
    }
  });

  it('not needed never releases a held lease — its preview may still exist', async () => {
    const root = await worktreeWith(DEPLOY);
    const { leases, bumps, acquire } = setup(root);
    await acquire('cr-1');
    await rm(path.join(root, '_rogo', 'deploy.yaml'));

    expect(await acquire('cr-1')).toEqual({ kind: 'not_needed' });
    expect(leases.rows.get('cr-1')?.state).toBe('held');
    expect(bumps).toEqual([]);
  });

  it('a missing CR is a domain error — not retried', async () => {
    const { acquire } = setup(await worktreeWith(DEPLOY));
    await expect(acquire('missing')).rejects.toMatchObject({ nonRetryable: true });
  });
});
