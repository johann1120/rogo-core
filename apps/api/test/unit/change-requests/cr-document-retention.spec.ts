import { describe, expect, it, vi } from 'vitest';
import { crDocsDirRel, stepKey } from '../../../src/change-requests/core/deliverables/layout.js';
import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import { CR_STEPS, PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { makeCleanupCrWorktreeFn } from '../../../src/change-requests/infrastructure/temporal/activities/cleanup-cr-worktree.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePreviewDeployer } from '../../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeRepositoryService } from '../../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { FakeWorkspace } from '../../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { folderExportOver } from '../../_helpers/folder-export.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

async function fixture() {
  const store = createInMemoryStore();
  store.repositories.set('repo-1', {
    id: 'repo-1',
    projectId: 'project-1',
    name: 'Fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    allowDirectMerge: true,
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  const git = new FakeGitService(store);
  const changeRequests = new FakeChangeRequestService(store);
  const documents = new FakeProducedDocumentRepository(store);
  const cr = await changeRequests.create({
    repositoryId: 'repo-1',
    title: 'Retention',
    requirements: 'Keep every document',
  });
  const worktree = await git.createWorktree(cr.repositoryId, cr.id, 'feature/retention', 'main');
  const prefix = `${crDocsDirRel(cr.crNumber, cr.slug)}/`;
  const retention = new CrDocumentRetention({
    git,
    changeRequests,
    documents,
    folder: folderExportOver({ memory: store, documents, workspace: new FakeWorkspace(git), git }),
  });
  cr.worktreePath = worktree.path;
  cr.featureBranchName = 'feature/retention';
  const cleanup = makeCleanupCrWorktreeFn({
    changeRequests,
    git,
    crDocuments: retention,
    repositories: new FakeRepositoryService(store),
    previewDeployer: new FakePreviewDeployer(),
    previewLeases: new TestPreviewLeases(),
  });
  return { git, documents, retention, cr, worktree, prefix, cleanup };
}

describe('CR document capture', () => {
  // one-cr-store 9.5: `state.json` and `.retained/` are no longer written, so nothing in the
  // folder is set aside — a capture takes every file there.
  it('captures every file of the folder, with nothing set aside as an export', async () => {
    const f = await fixture();
    await f.git.writeFile(f.worktree.path, `${f.prefix}state.json`, '{"person":true}');
    await f.git.writeFile(f.worktree.path, `${f.prefix}requirements.md`, 'owned document');
    await f.retention.capture(f.cr.id);
    expect(
      (await f.documents.underPath(f.cr.id, f.prefix)).map((document) => document.path),
    ).toEqual([`${f.prefix}requirements.md`, `${f.prefix}state.json`]);
  });

  it('keeps canonical, cycle, result and external documents with exact full paths after removal', async () => {
    const f = await fixture();
    const paths = [
      'requirements.md',
      'design/design.md',
      'steps/reviewer/cycle-1/result.json',
      'steps/reviewer/cycle-2/result.md',
      'steps/reviewer/cycle-2/instructions.md',
    ];
    for (const relative of paths)
      await f.git.writeFile(f.worktree.path, `${f.prefix}${relative}`, `exact ${relative}`);
    await f.git.writeFile(
      f.worktree.path,
      '_rogo/change-requests/CR-other/result.md',
      'another CR',
    );
    await f.retention.capture(f.cr.id);
    await f.git.removeWorktree(f.cr.repositoryId, f.cr.id, 'feature/retention');
    const kept = await f.documents.underPath(f.cr.id, f.prefix);
    expect(kept.map((row) => row.path)).toEqual(
      paths.map((relative) => `${f.prefix}${relative}`).toSorted((a, b) => a.localeCompare(b)),
    );
    for (const relative of paths)
      expect((await f.documents.latest(f.cr.id, `${f.prefix}${relative}`))?.content).toBe(
        `exact ${relative}`,
      );
    expect(
      await f.documents.latest(f.cr.id, '_rogo/change-requests/CR-other/result.md'),
    ).toBeNull();
  });

  it('serves every CR and phase step document after closed-CR cleanup removes the worktree', async () => {
    const f = await fixture();
    const paths = [
      ...CR_STEPS.map((row) => {
        const key = stepKey(`default-cr-${row.stepIndex}`, 1);
        return `steps/${key}/result.md`;
      }),
      ...PHASE_STEPS.map((row) => {
        const key = stepKey(`phase-1-default-phase-${row.stepIndex}`, 1);
        return `steps/${key}/result.md`;
      }),
    ];
    for (const relative of paths)
      await f.git.writeFile(f.worktree.path, `${f.prefix}${relative}`, `retained ${relative}`);
    f.cr.status = 'completed';
    f.cr.completedAt = new Date();
    await f.cleanup({ correlationId: 'closed-cr-retention', changeRequestId: f.cr.id });
    expect(await f.git.worktreeExists(f.cr.repositoryId, f.cr.id)).toBe(false);
    expect(await f.documents.underPath(f.cr.id, `${f.prefix}steps/`)).toHaveLength(paths.length);
    for (const relative of paths)
      expect((await f.documents.latest(f.cr.id, `${f.prefix}${relative}`))?.content).toBe(
        `retained ${relative}`,
      );
    await expect(f.retention.capture(f.cr.id)).resolves.toBeUndefined();
  });

  it('captures external edits without attributing them to a completed record and skips identical retries', async () => {
    const f = await fixture();
    const path = `${f.prefix}design/design.md`;
    await f.documents.save(f.cr.id, 'record-1', path, 'original');
    await f.git.writeFile(f.worktree.path, path, 'revised externally');
    const save = vi.spyOn(f.documents, 'save');
    await f.retention.capture(f.cr.id);
    await f.retention.capture(f.cr.id);
    expect(save).toHaveBeenCalledTimes(1);
    expect(await f.documents.latest(f.cr.id, path)).toMatchObject({
      activityRecordId: null,
      content: 'revised externally',
    });
    expect(await f.documents.byRecord(f.cr.id, 'record-1')).toMatchObject([
      { path, content: 'original', activityRecordId: 'record-1' },
    ]);
  });

  it('propagates read and store failures instead of claiming a complete capture', async () => {
    const f = await fixture();
    await f.git.writeFile(f.worktree.path, `${f.prefix}result.md`, 'required');
    const read = vi.spyOn(f.git, 'readFile').mockResolvedValueOnce(null);
    await expect(f.retention.capture(f.cr.id)).rejects.toThrow('Cannot retain CR document');
    read.mockRestore();
    vi.spyOn(f.documents, 'save').mockRejectedValueOnce(new Error('store down'));
    await expect(f.retention.capture(f.cr.id)).rejects.toThrow('store down');
    expect(await f.git.worktreeExists(f.cr.repositoryId, f.cr.id)).toBe(true);
  });

  it('captures A to B to A as three transitions and skips repeated captures', async () => {
    const f = await fixture();
    const path = `${f.prefix}design/design.md`;
    for (const content of ['A', 'B', 'A']) {
      await f.git.writeFile(f.worktree.path, path, content);
      await f.retention.capture(f.cr.id);
      await f.retention.capture(f.cr.id);
      expect((await f.documents.latest(f.cr.id, path))?.content).toBe(content);
    }
    const history = await f.documents.history(f.cr.id, path);
    expect(history.map((row) => row.content)).toEqual(['A', 'B', 'A']);
    expect(new Set(history.map((row) => row.writeIntentId)).size).toBe(3);
  });

  it('reuses a caller intent on retry without replacing a more recent document', async () => {
    const f = await fixture();
    const input = {
      changeRequestId: f.cr.id,
      activityRecordId: null,
      worktreePath: f.worktree.path,
      path: `${f.prefix}requirements.md`,
    };
    await f.retention.write({ ...input, content: 'A', writeIntentId: 'first' });
    await f.retention.write({ ...input, content: 'B', writeIntentId: 'second' });
    await f.retention.write({ ...input, content: 'A', writeIntentId: 'first' });
    expect((await f.documents.latest(f.cr.id, input.path))?.content).toBe('B');
    expect(await f.documents.history(f.cr.id, input.path)).toHaveLength(2);
  });

  it('refuses an unexpected path returned by the listing port', async () => {
    const f = await fixture();
    vi.spyOn(f.git, 'listWorktreeFiles').mockResolvedValue([
      '_rogo/change-requests/another-CR/result.md',
    ]);
    await expect(f.retention.capture(f.cr.id)).rejects.toThrow('outside its folder');
    expect(await f.documents.underPath(f.cr.id, '')).toEqual([]);
  });

  it('unknown CRs fail, and an already removed worktree keeps its retained documents', async () => {
    const f = await fixture();
    await expect(f.retention.capture('missing')).rejects.toThrow('unknown CR');
    await f.documents.save(f.cr.id, null, `${f.prefix}result.md`, 'already kept');
    await f.git.removeWorktree(f.cr.repositoryId, f.cr.id, 'feature/retention');
    await expect(f.retention.capture(f.cr.id)).resolves.toBeUndefined();
    expect((await f.documents.latest(f.cr.id, `${f.prefix}result.md`))?.content).toBe(
      'already kept',
    );
  });

  it.each([
    '../escape.md',
    '/absolute.md',
    'docs/../escape.md',
    String.raw`docs\escape.md`,
    'docs//empty.md',
  ])('rejects unsafe write path %s before disk/store writes', async (path) => {
    const f = await fixture();
    const write = vi.spyOn(f.git, 'writeFile');
    await expect(
      f.retention.write({
        changeRequestId: f.cr.id,
        activityRecordId: null,
        worktreePath: f.worktree.path,
        path,
        content: 'bad',
      }),
    ).rejects.toThrow('contained');
    expect(write).not.toHaveBeenCalled();
  });
});
