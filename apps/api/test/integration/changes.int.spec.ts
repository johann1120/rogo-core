// `GET /:id/changes` and `/changes/file` (activity-cards-rework Phase 3).
// The case that matters most is the first one: a COMMITTED phase is served
// from the store with the worktree ABSENT — closed CRs are the ones people
// read, and their worktree is gone.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { PhaseChanges } from '../../src/change-requests/core/domain/phase-changes.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

async function createCrWithPhase(status: 'pending' | 'in_progress' | 'completed') {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Changes test', requirements: 'x' },
    'tester',
  );
  const phase = await getPhaseService().create({
    changeRequestId: cr.id,
    phaseNumber: 1,
    phaseName: 'the phase',
    description: 'the phase',
  });
  await getPhaseService().updateStatus(phase.id, status);
  return { cr, phase };
}

function stored(phaseId: string, over?: Partial<PhaseChanges>): PhaseChanges {
  return {
    phaseId,
    parentSha: 'p'.repeat(40),
    sha: 's'.repeat(40),
    files: [
      { path: 'README.md', op: 'M', additions: 5, deletions: 0, pipeline: false },
      {
        path: '_rogo/change-requests/CR-1/steps/x/output.md',
        op: 'A',
        additions: 40,
        deletions: 0,
        pipeline: true,
      },
    ],
    diff: [
      'diff --git a/README.md b/README.md',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -36,0 +37,5 @@',
      '+## Status',
      '',
    ].join('\n'),
    truncated: false,
    createdAt: new Date('2026-09-07T00:00:00Z'),
    ...over,
  };
}

describe('GET /api/change-requests/:id/changes', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('serves a committed phase from the store with the worktree absent (the closed-CR case)', async () => {
    const { cr, phase } = await createCrWithPhase('completed');
    harness.store.phaseChanges.set(phase.id, stored(phase.id));
    // The CR closed: its worktree is gone.
    harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, cr.id));
    expect(await getGitService().worktreeExists(TEST_IDS.repositoryId, cr.id)).toBe(false);

    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes?phaseId=${phase.id}`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      from: 'p'.repeat(40),
      to: 's'.repeat(40),
      files: [
        { path: 'README.md', op: 'M', additions: 5, deletions: 0, pipeline: false },
        {
          path: '_rogo/change-requests/CR-1/steps/x/output.md',
          op: 'A',
          additions: 40,
          deletions: 0,
          pipeline: true,
        },
      ],
    });

    const file = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes/file?phaseId=${phase.id}&path=README.md`)
      .set(auth);
    expect(file.status).toBe(200);
    expect(file.body.data.diff).toContain('+## Status');
    expect(file.body.data.truncated).toBe(false);
  });

  it('serves the running phase from the worktree, an untracked file included, with the pipeline flag', async () => {
    const { cr, phase } = await createCrWithPhase('in_progress');
    const git = getGitService();
    const worktreePath = cr.worktreePath ?? '';
    // A committed baseline, then two uncommitted files — one code, one record.
    await git.writeFile(worktreePath, 'src/old.ts', 'old\n');
    await git.commitAll(worktreePath, 'baseline');
    await git.writeFile(worktreePath, 'src/new.ts', 'a\nb\n');
    await git.writeFile(worktreePath, '_rogo/decisions/d1.md', 'memo\n');

    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes?phaseId=${phase.id}`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.to).toBeNull();
    expect(typeof res.body.data.from).toBe('string');
    const byPath = new Map(
      (res.body.data.files as { path: string; op: string; pipeline: boolean }[]).map((f) => [
        f.path,
        f,
      ]),
    );
    expect(byPath.get('src/new.ts')).toMatchObject({ op: 'A', pipeline: false });
    expect(byPath.get('_rogo/decisions/d1.md')).toMatchObject({ op: 'A', pipeline: false });
    expect(byPath.has('src/old.ts')).toBe(false);

    const file = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes/file?phaseId=${phase.id}&path=src/new.ts`)
      .set(auth);
    expect(file.status).toBe(200);
    expect(file.body.data.diff).toContain('+a');
  });

  it('marks exact decision exports as generated while keeping authored governance and edited exports visible', async () => {
    const { cr, phase } = await createCrWithPhase('in_progress');
    const git = getGitService();
    const worktree = cr.worktreePath ?? '';
    const decision = '_rogo/decisions/dm-23-export.md';
    const authored = '_rogo/standards/authored.md';
    await git.writeFile(worktree, 'README.md', 'baseline\n');
    await git.commitAll(worktree, 'baseline');
    await getProducedDocumentRepository().save(cr.id, null, decision, 'Exact exported decision\n');
    await git.writeFile(worktree, decision, 'Exact exported decision\n');
    await git.writeFile(worktree, authored, 'Authored governance\n');
    const read = async () => {
      const response = await request(harness.app)
        .get(`/api/change-requests/${cr.id}/changes?phaseId=${phase.id}`)
        .set(auth);
      expect(response.status).toBe(200);
      return new Map(
        (response.body.data.files as { path: string; pipeline: boolean }[]).map((file) => [
          file.path,
          file.pipeline,
        ]),
      );
    };
    expect((await read()).get(decision)).toBe(true);
    expect((await read()).get(authored)).toBe(false);
    await git.writeFile(worktree, decision, 'A hand-edited decision\n');
    expect((await read()).get(decision)).toBe(false);
  });

  it('returns an empty list for a phase that has not started', async () => {
    const { cr, phase } = await createCrWithPhase('pending');
    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes?phaseId=${phase.id}`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ from: null, to: null, files: [] });
  });

  it('404s an unknown phase, and one belonging to another CR', async () => {
    const { cr } = await createCrWithPhase('completed');
    const other = await createCrWithPhase('completed');
    const unknown = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes?phaseId=00000000-0000-4000-8000-0000000000ff`)
      .set(auth);
    expect(unknown.status).toBe(404);
    const foreign = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes?phaseId=${other.phase.id}`)
      .set(auth);
    expect(foreign.status).toBe(404);
  });

  it('carries the truncated flag through from the store', async () => {
    const { cr, phase } = await createCrWithPhase('completed');
    harness.store.phaseChanges.set(phase.id, stored(phase.id, { truncated: true }));
    const file = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes/file?phaseId=${phase.id}&path=README.md`)
      .set(auth);
    expect(file.body.data.truncated).toBe(true);
  });

  it('rejects a path that climbs out of the repository', async () => {
    const { cr, phase } = await createCrWithPhase('completed');
    harness.store.phaseChanges.set(phase.id, stored(phase.id));
    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/changes/file?phaseId=${phase.id}&path=../etc/passwd`)
      .set(auth);
    expect(res.status).toBe(400);
  });

  it('with no phaseId, merges every phase’s rows', async () => {
    const { cr, phase } = await createCrWithPhase('completed');
    harness.store.phaseChanges.set(phase.id, stored(phase.id));
    const second = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 2,
      phaseName: 'second',
      description: 'second',
    });
    await getPhaseService().updateStatus(second.id, 'completed');
    harness.store.phaseChanges.set(
      second.id,
      stored(second.id, {
        sha: 't'.repeat(40),
        files: [{ path: 'README.md', op: 'M', additions: 2, deletions: 1, pipeline: false }],
      }),
    );
    const res = await request(harness.app).get(`/api/change-requests/${cr.id}/changes`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.from).toBe('p'.repeat(40));
    expect(res.body.data.to).toBe('t'.repeat(40));
    const readme = (
      res.body.data.files as { path: string; additions: number; deletions: number }[]
    ).find((f) => f.path === 'README.md');
    expect(readme).toMatchObject({ additions: 7, deletions: 1 });
  });
});

describe('GET /api/change-requests/:id/file once the worktree is gone', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('serves the document the step produced from the store', async () => {
    const { cr } = await createCrWithPhase('completed');
    harness.store.producedDocuments.set(`${cr.id}:_rogo/change-requests/CR-1/design.md`, {
      recordId: 'rec-1',
      content: '# Design\n',
      createdAt: new Date(),
    });
    harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, cr.id));
    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/file?path=_rogo/change-requests/CR-1/design.md`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.content).toBe('# Design\n');
  });
});
