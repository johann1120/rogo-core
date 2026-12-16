import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fileOf, stepFilesOf } from '../../src/change-requests/core/deliverables/cr-documents.js';
import { stepDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});
it('historical step files and content follow their exact record after path reuse and worktree deletion', async () => {
  const seed = await seedChangeRequest(h);
  const cr = await getChangeRequestService().findById(seed.id);
  if (cr === null) throw new Error('fixture CR missing');
  const key = 'default-cr-2--solution_architect/cycle-1';
  const dir = stepDirRel(cr.crNumber, cr.slug, key);
  const path = `${dir}/result.md`;
  const original = randomUUID();
  const replacement = randomUUID();
  const git = getGitService();
  const tree = await git.createWorktree(cr.repositoryId, cr.id, 'feature/revisions', 'main');
  const documents = getProducedDocumentRepository();
  await documents.save(cr.id, original, path, 'original record');
  await documents.save(cr.id, replacement, path, 'replacement record');
  await documents.save(cr.id, replacement, `${dir}/new-only.md`, 'replacement only');
  await git.writeFile(tree.path, path, 'current worktree');
  await getCrDocumentRetention().capture(cr.id);
  expect(await stepFilesOf(cr.id, key, original)).toEqual({ dir, files: [path] });
  expect(await fileOf(cr.id, { path, activityRecordId: original })).toEqual({
    content: 'original record',
  });
  await git.removeWorktree(cr.repositoryId, cr.id, 'feature/revisions');
  expect(await fileOf(cr.id, { path, activityRecordId: original })).toEqual({
    content: 'original record',
  });
  expect(await fileOf(cr.id, { path, activityRecordId: replacement })).toEqual({
    content: 'replacement record',
  });
  expect(await fileOf(cr.id, { path })).toEqual({ content: 'current worktree' });
  expect(await documents.latest(cr.id, path)).toMatchObject({ activityRecordId: null });
  expect(await fileOf(cr.id, { path, activityRecordId: randomUUID() })).toEqual({ content: null });
});

it('CR-folder snapshot reads are identical before and after worktree removal', async () => {
  const seed = await seedChangeRequest(h);
  const cr = await getChangeRequestService().findById(seed.id);
  if (cr === null) throw new Error('fixture CR missing');
  const key = 'default-cr-2--solution_architect/cycle-1';
  const dir = stepDirRel(cr.crNumber, cr.slug, key);
  const path = `${dir}/result.md`;
  const git = getGitService();
  const tree = await git.createWorktree(cr.repositoryId, cr.id, 'feature/retained', 'main');
  await getCrDocumentRetention().write({
    changeRequestId: cr.id,
    activityRecordId: randomUUID(),
    worktreePath: tree.path,
    path,
    content: 'accepted retained revision',
  });
  await git.writeFile(tree.path, path, 'unaccepted editor draft');
  const read = vi.spyOn(git, 'readFile');
  const committed = vi.spyOn(git, 'readCommittedFile');
  const listed = vi.spyOn(git, 'listCommittedFiles');
  const before = {
    file: await fileOf(cr.id, { path }),
    committed: await fileOf(cr.id, { path, committed: true }),
    step: await stepFilesOf(cr.id, key),
  };
  expect(before).toEqual({
    file: { content: 'accepted retained revision' },
    committed: { content: 'accepted retained revision' },
    step: { dir, files: [path] },
  });
  await git.removeWorktree(cr.repositoryId, cr.id, 'feature/retained');
  expect({
    file: await fileOf(cr.id, { path }),
    committed: await fileOf(cr.id, { path, committed: true }),
    step: await stepFilesOf(cr.id, key),
  }).toEqual(before);
  expect(read).not.toHaveBeenCalled();
  expect(committed).not.toHaveBeenCalled();
  expect(listed).not.toHaveBeenCalled();
});
