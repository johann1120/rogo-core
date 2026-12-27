import { afterEach, describe, expect, it } from 'vitest';
import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import { designReviewContract } from '../../../../src/change-requests/core/activities/design-review/contract.js';
import { FakeAskSandbox } from '../../../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import {
  registerAskSandbox,
  resetAskWorkspace,
} from '../../../../src/change-requests/core/ports/AskWorkspace.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerReviewPins,
  reviewFilesOf,
} from '../../../../src/change-requests/core/scope/review-repositories.js';
import { withReviewExperiments } from '../../../../src/change-requests/core/structured-contract/review-experiments.js';
import { draftClaimsCheckOf } from '../../../../src/change-requests/core/structured-contract/submission-diagnostic.js';
import { createSubmitReader } from '../../../../src/change-requests/core/structured-contract/worktree-read.js';
import { runToolTable } from '../../../../src/infrastructure/run-tools.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../../src/organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest, Repository } from '../../../../src/shared/core/domain/types.js';
import { FakeChangeRequestService } from '../../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeGitService } from '../../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeRepositoryService } from '../../../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import {
  createInMemoryStore,
  fakeSha,
  fakeUuid,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../../src/shared/core/ports/GitService.port.js';
import { readOnlyToolContext } from '../../../_helpers/session-tool-context.js';

function fixture() {
  const store = createInMemoryStore();
  const sandbox = new FakeAskSandbox();
  const cr = { id: fakeUuid(), repositoryId: fakeUuid() } as ChangeRequest;
  const run = { changeRequestId: cr.id, activityRecordId: fakeUuid() };
  store.changeRequests.set(cr.id, cr);
  registerChangeRequestService(new FakeChangeRequestService(store));
  registerAskSandbox(sandbox);
  const [tool] = runToolTable().bind(['run_experiment'], run);
  if (!tool) throw new Error('Missing experiment tool');
  return { store, cr, run, sandbox, tool };
}

afterEach(() => {
  registerReviewPins();
  resetRepositoryService();
  resetGitService();
  resetAskWorkspace();
  resetChangeRequestService();
});

describe('combined design review tools', () => {
  it('adds read tools and isolated experiments only to the combined session', () => {
    const review = withReviewExperiments(designReviewContract);
    const names = review.stepTools ?? [];
    expect(names).toEqual(
      expect.arrayContaining([
        'read_file',
        'list_files',
        'search_files',
        'diff',
        'history',
        'changes',
        'check_claims',
        'preview_document',
        'check_environment',
        'base_checks',
        'run_experiment',
      ]),
    );
    expect(review.asksAboutRuns).toBe(true);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => runToolTable().names().includes(name))).toBe(true);
    for (const name of ['run_check', 'edit_files', 'restore_file', 'format_files'])
      expect(names).not.toContain(name);
    expect(review.disallowedTools).toEqual(designReviewContract.disallowedTools);
    expect(designReviewContract.stepTools).not.toContain('run_experiment');
  });

  it('returns screenshot evidence to the model together with the check status', async () => {
    const { sandbox, tool } = fixture();
    sandbox.next = { ...sandbox.next, screenshotPng: 'iVBORw0KGgo=' };
    const result = await tool.handler({ script: 'test', screenshot: true }, readOnlyToolContext());
    expect(sandbox.calls[0]?.screenshot).toBe(true);
    expect(result).toMatchObject({
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      caption: expect.stringContaining('exitCode'),
    });
  });
  it('binds the sandbox to this CR, returns its result and resets edits on the next call', async () => {
    const { sandbox, tool, cr, run } = fixture();
    const edits = [{ path: 'src/index.spec.ts', content: 'it("checks", () => {});' }];
    sandbox.next = { ...sandbox.next, exitCode: 1, output: 'expected 2 but received 1' };
    expect(Object.keys(tool.inputSchema)).toEqual([
      'script',
      'specPath',
      'edits',
      'timeoutMs',
      'screenshot',
    ]);
    await expect(
      tool.handler(
        {
          changeRequestId: fakeUuid(),
          repositoryId: fakeUuid(),
          jobId: 'reuse',
          specPath: 'src/index.spec.ts',
          edits,
        },
        readOnlyToolContext(),
      ),
    ).resolves.toEqual(sandbox.next);
    await tool.handler({ script: 'test' }, readOnlyToolContext());
    const [first, second] = sandbox.calls;
    expect(first).toMatchObject({
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      conversationId: run.activityRecordId,
      specPath: 'src/index.spec.ts',
      edits,
    });
    expect(first?.jobId).not.toBe('reuse');
    expect(second?.jobId).not.toBe(first?.jobId);
    expect(second).toMatchObject({ script: 'test', edits: [] });
  });

  it('searches the current worktree and only the sibling revisions pinned by the intake', async () => {
    const { cr, store } = fixture();
    const intakeId = fakeUuid();
    cr.metadata = { origin: { feature: 'cr-intake', id: intakeId } };
    const pins: Record<string, string> = { [cr.repositoryId]: fakeSha() };
    for (const name of ['api', 'web', 'common']) {
      const id = fakeUuid();
      const sha = fakeSha();
      Object.assign(pins, { [id]: sha });
      store.repositories.set(id, { id, name } as Repository);
      store.shaTrees.set(sha, new Map([['index.ts', `${name} pinned`]]));
    }
    store.shaTrees.set(fakeSha(), new Map([['index.ts', 'different revision']]));
    registerRepositoryService(new FakeRepositoryService(store));
    registerGitService(new FakeGitService(store));
    registerReviewPins((id, source) =>
      Promise.resolve(id === intakeId && source.id === cr.id ? pins : {}),
    );
    const current = {
      listWorking: () => Promise.resolve(['index.ts']),
      readWorking: (path: string) => Promise.resolve(path === 'index.ts' ? 'current' : null),
    };
    const files = reviewFilesOf(() => Promise.resolve(cr), current);
    const [list, search, read] = runToolTable().bind(['list_files', 'search_files', 'read_file'], {
      ...files,
      responseLimit: responseLimitOf(4000),
    });
    if (!list || !search || !read) throw new Error('Missing read tools');
    const ctx = readOnlyToolContext();
    expect(await list.handler({}, ctx)).toMatchObject({ total: 4 });
    expect(await search.handler({ query: 'pinned' }, ctx)).toMatchObject({
      matches: expect.arrayContaining([
        expect.objectContaining({ path: '_repositories/api/index.ts' }),
      ]),
    });
    expect(await read.handler({ path: '_repositories/web/index.ts' }, ctx)).toMatchObject({
      content: expect.stringContaining('web pinned'),
    });
    expect(await files.readWorking('_repositories/other/index.ts')).toBeNull();
    expect(await files.readWorking('index.ts')).toBe('current');
    expect(await current.listWorking()).toEqual(['index.ts']);
    const path = '_repositories/web/index.ts';
    const claim = {
      id: 'k30',
      kind: 'doc_fact',
      subject: { path },
      expected: 'web pinned',
      locators: [path + ':1'],
      statement: 'The web file contains web pinned.',
    };
    const checked = await draftClaimsCheckOf('/unmounted', {}, cr.id)([claim]);
    expect(checked).toMatchObject({
      kind: 'checked',
      claims: [
        {
          id: 'k30',
          check: { outcome: 'holds', evidence: { found: 'quoted', read: 'web pinned' } },
        },
      ],
    });
    const bounded = createSubmitReader('/unmounted', { maxBytes: 3, maxFiles: 1 }, cr.id);
    expect(await bounded.read([path, '_repositories/common/index.ts'])).toMatchObject([
      { notChecked: 'oversized' },
      { notChecked: 'over_file_cap' },
    ]);
    expect(
      await createSubmitReader('/unmounted', {}, cr.id).read(['_repositories/other/index.ts']),
    ).toMatchObject([{ notChecked: 'absent' }]);
  });

  it('uses the sandbox request validation before dispatch', async () => {
    const { sandbox, tool } = fixture();
    await expect(
      tool.handler({ script: 'test', specPath: 'a.spec.ts' }, readOnlyToolContext()),
    ).rejects.toThrow('Name one repository script or one spec path.');
    expect(sandbox.calls).toHaveLength(0);
  });
});
