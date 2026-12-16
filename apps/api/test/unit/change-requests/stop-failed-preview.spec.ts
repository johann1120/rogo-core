// A failed `preview_deploy`'s teardown (_plans/rogo-preview-cap-and-build.md,
// 2.5): the repo's `stop` at the CR's slot, and the lease back — waking the
// waiters — ONLY when that `stop` exited 0. Anything else keeps the lease for
// the leftover reaper.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import type { IChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { DeliverCrInput } from '../../../src/change-requests/core/state/control-inputs.js';
import { makeStopFailedPreviewFn } from '../../../src/change-requests/infrastructure/temporal/activities/stop-failed-preview.js';
import type { IRepositoryService } from '../../../src/organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakePreviewDeployer } from '../../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

const BRANCH = 'feature/cr-42-title';
const WITH_STOP = 'command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n';

async function worktreeWith(deployYaml: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'stop-failed-preview-'));
  if (deployYaml !== null) {
    await mkdir(path.join(root, '_rogo'), { recursive: true });
    await writeFile(path.join(root, '_rogo', 'deploy.yaml'), deployYaml, 'utf8');
  }
  return root;
}

// cr-1 holds the one lease (max 1), cr-2 waits for it.
async function setup(worktreePath: string, branch: string | null = BRANCH) {
  const cr = {
    id: 'cr-1',
    repositoryId: 'repo-1',
    crNumber: 42,
    slug: 'title',
    featureBranchName: branch,
  } as ChangeRequest;
  const leases = new TestPreviewLeases();
  const take = (id: string) =>
    leases.tryAcquire({
      changeRequestId: id,
      repositoryId: 'repo-1',
      workflowId: `cr-${id}`,
      max: 1,
    });
  await take('cr-1');
  await take('cr-2');
  const deployer = new FakePreviewDeployer();
  const inputs: DeliverCrInput[] = [];
  const fn = makeStopFailedPreviewFn(
    {
      changeRequests: {
        findById: (id: string) => Promise.resolve(id === cr.id ? cr : null),
      } as unknown as IChangeRequestService,
      git: {
        resolveWorktreePath: () => Promise.resolve(worktreePath),
      } as unknown as IGitService,
      repositories: {
        findById: () => Promise.resolve({ id: 'repo-1', name: 'rogo-mvp' }),
      } as unknown as IRepositoryService,
      previewDeployer: deployer,
      previewLeases: leases,
    },
    {
      deliverInput: (input) => {
        inputs.push(input);
        return Promise.resolve({
          accepted: true,
          inputId: `preview-${String(inputs.length)}`,
          generation: 0,
          seq: inputs.length,
        });
      },
    },
  );
  return {
    leases,
    deployer,
    inputs,
    run: (id = cr.id) => fn({ correlationId: 'corr-1', changeRequestId: id }),
  };
}

describe('stopFailedPreviewFn', () => {
  it('runs the stop at the CR’s slot and, on exit 0, releases the lease and wakes the waiter', async () => {
    const { leases, deployer, inputs, run } = await setup(await worktreeWith(WITH_STOP));

    const result = await run();

    expect(result).toEqual({
      stop: { kind: 'stopped', command: 'scripts/down.sh', outputTail: '' },
      released: true,
      signalled: ['cr-cr-2'],
    });
    expect(deployer.stops).toHaveLength(1);
    expect(deployer.stops[0]?.opts.command).toEqual(['scripts/down.sh']);
    expect(deployer.stops[0]?.opts.crFacts).toEqual({
      crNumber: 42,
      crSlug: 'title',
      branch: BRANCH,
      repoName: 'rogo-mvp',
    });
    expect(leases.rows.has('cr-1')).toBe(false);
    expect(inputs).toEqual([
      {
        changeRequestId: 'cr-2',
        action: { kind: 'preview_available' },
        source: {
          kind: 'event',
          id: `preview-freed:cr-1:${leases.rows.get('cr-2')?.requestedAt.toISOString() ?? ''}`,
        },
      },
    ]);
  });

  it('a stop that exits non-zero keeps the lease and wakes nobody', async () => {
    const { leases, deployer, inputs, run } = await setup(await worktreeWith(WITH_STOP));
    deployer.stopResult = (opts) => ({
      command: opts.command.join(' '),
      exitCode: 1,
      outputTail: 'docker: no such project',
    });

    const result = await run();

    expect(result).toEqual({
      stop: {
        kind: 'stop_failed',
        command: 'scripts/down.sh',
        exitCode: 1,
        outputTail: 'docker: no such project',
      },
      released: false,
      signalled: [],
    });
    expect(leases.rows.get('cr-1')?.state).toBe('held');
    expect(inputs).toEqual([]);
  });

  it('a stop that throws is an outcome, not a throw — the lease stays', async () => {
    const { leases, deployer, run } = await setup(await worktreeWith(WITH_STOP));
    deployer.stopResult = () => {
      throw new Error('docker gone');
    };

    const result = await run();

    expect(result).toEqual({
      stop: { kind: 'stop_errored', error: 'docker gone' },
      released: false,
      signalled: [],
    });
    expect(leases.rows.get('cr-1')?.state).toBe('held');
  });

  it('no stop to run — no file, an invalid one, no `stop`, no branch — keeps the lease', async () => {
    const cases: [string | null, string | null, string][] = [
      [null, BRANCH, 'no_deploy_file'],
      ['command: not-an-array\n', BRANCH, 'invalid_deploy_file'],
      ['command:\n  - scripts/up.sh\n', BRANCH, 'no_stop'],
      [WITH_STOP, null, 'no_branch'],
    ];
    for (const [yaml, branch, kind] of cases) {
      const { leases, deployer, inputs, run } = await setup(await worktreeWith(yaml), branch);
      const result = await run();
      expect(result.stop.kind).toBe(kind);
      expect(result.released).toBe(false);
      expect(deployer.stops).toHaveLength(0);
      expect(leases.rows.get('cr-1')?.state).toBe('held');
      expect(inputs).toEqual([]);
    }
  });

  it('is idempotent: a second call after a release stops again and releases nothing', async () => {
    const { leases, run } = await setup(await worktreeWith(WITH_STOP));
    await run();
    const second = await run();
    expect(second.stop.kind).toBe('stopped');
    expect(second.released).toBe(false);
    expect(leases.rows.has('cr-1')).toBe(false);
  });

  it('a missing CR is a domain error — not retried', async () => {
    const { run } = await setup(await worktreeWith(WITH_STOP));
    await expect(run('missing')).rejects.toMatchObject({ nonRetryable: true });
  });
});
