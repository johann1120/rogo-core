// A merge resolution's run tools (model-step-tools 9.1): `conflict` reads the merge conflict as the
// chat does (`conflict-reads.ts`, one owner); `preview_resolution` composes the proposal with the
// merge writer's own composer (`resolvedPaths`), judged by the gate's own rules first;
// `check_resolution` writes that merge into a look-only copy, typechecks it there on the run's
// ledger and removes the copy — the change request untouched.

import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type {
  BaseConflictItem,
  BaseConflictWithItems,
} from '../../../../src/change-requests/core/domain/base-conflict.js';
import {
  conflictOf,
  conflictsListed,
} from '../../../../src/change-requests/core/pipeline/base-conflict/conflict-reads.js';
import { itemsOf } from '../../../../src/change-requests/core/pipeline/base-conflict/hunks.js';
import {
  checkResolution,
  composeResolution,
  type ProposedResolution,
  type ResolutionCheckDeps,
} from '../../../../src/change-requests/core/pipeline/base-conflict/resolution.js';
import type { MergeResolutionRunFacts } from '../../../../src/change-requests/core/pipeline/base-conflict/run-facts.js';
import type {
  VerificationResult,
  VerifyOptions,
} from '../../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { RunCheckLedger } from '../../../../src/change-requests/core/verification/check-runs.js';
import {
  checkResolutionTool,
  conflictTool,
  previewResolutionTool,
} from '../../../../src/change-requests/features/agent-tools/merge.js';
import type { LookOnlyCopy } from '../../../../src/models/core/domain/subscriptions/look-only-copy.js';
import type {
  MergeConflictFile,
  ResolvedPath,
} from '../../../../src/shared/core/ports/GitService.port.js';
import { stubCheckSources } from '../../../_helpers/run-tools.js';

const CTX = {} as SessionToolContext;
const OURS = 'a'.repeat(40);
const THEIRS = 'b'.repeat(40);

function region(right: string, left: string): string {
  return `<<<<<<< ${OURS}\n${right}||||||| base\nx\n=======\n${left}>>>>>>> ${THEIRS}\n`;
}

const TEXT: MergeConflictFile = {
  path: 'src/picker.ts',
  kind: 'content',
  oursPath: null,
  theirsPath: null,
  base: null,
  ours: null,
  theirs: null,
  marked: `head\n${region('ours one\n', 'theirs one\n')}tail\n`,
};
const WHOLE: MergeConflictFile = {
  path: 'logo.png',
  kind: 'binary',
  oursPath: null,
  theirsPath: null,
  base: null,
  ours: null,
  theirs: null,
  marked: null,
};
const FILES = [TEXT, WHOLE];

const ITEMS: BaseConflictItem[] = itemsOf(FILES, { ours: OURS, theirs: THEIRS }).map((item, i) => ({
  ...item,
  id: `item-${String(i)}`,
  baseConflictId: 'bc-1',
  proposal: null,
  decision: null,
}));

const MERGE = {
  id: 'bc-1',
  changeRequestId: 'cr-1',
  targetBranch: 'main',
  targetSha: THEIRS,
  oursSha: OURS,
  commits: [{ sha: `c${'0'.repeat(39)}`, subject: 'Rename the picker' }],
  commitsTotal: 1,
  items: ITEMS,
} as unknown as BaseConflictWithItems;

// Git as the composer and the check read it: the scripted merge, a file per side, the copies.
function fakeGit(files: readonly MergeConflictFile[] = FILES) {
  const opened: string[] = [];
  const removed: string[] = [];
  const merges: { ours: string; theirs: string; paths: readonly ResolvedPath[] }[] = [];
  const git: ResolutionCheckDeps['git'] = {
    mergeConflicts: () => Promise.resolve({ clean: false, files: [...files] }),
    readFileAtSha: (_repo, sha, path) => Promise.resolve(`${path} at ${sha.slice(0, 1)}`),
    openLookOnlyCopy: (_repo, _cr, copyId) => {
      opened.push(copyId);
      return Promise.resolve({
        path: `/copies/${copyId}`,
        start: { head: OURS, tree: 't', index: 'i' },
        refs: 'r',
      } satisfies LookOnlyCopy);
    },
    removeLookOnlyCopy: (copy) => {
      removed.push(copy.path);
      return Promise.resolve();
    },
    mergeInLookOnlyCopy: (_copy, ours, theirs, paths) => {
      merges.push({ ours, theirs, paths });
      return Promise.resolve({ merged: true, sha: ours });
    },
  };
  return { git, opened, removed, merges };
}

const PROPOSAL: ProposedResolution[] = [
  { conflictId: 'c1', choice: 'merged', text: 'both one\n' },
  { conflictId: 'c2', choice: 'left' },
];

describe('conflict', () => {
  const facts: MergeResolutionRunFacts = {
    conflicts: () => conflictsListed(MERGE),
    conflict: (id) => conflictOf(MERGE, id),
    preview: () => Promise.reject(new Error('not here')),
    check: () => Promise.reject(new Error('not here')),
  };
  const handler = bindEntry(conflictTool, { mergeResolution: facts }).handler;

  it('lists the conflicts with the two shas, and answers one by id as the chat does', async () => {
    expect(await handler({}, CTX)).toMatchObject({
      leftSha: THEIRS,
      rightSha: OURS,
      conflicts: [
        { id: 'c1', path: 'src/picker.ts', kind: 'text' },
        { id: 'c2', path: 'logo.png', kind: 'file' },
      ],
      commits: [{ subject: 'Rename the picker' }],
    });
    expect(await handler({ id: 'c1' }, CTX)).toMatchObject({
      id: 'c1',
      left: 'theirs one\n',
      right: 'ours one\n',
    });
  });

  it('refuses an id the merge conflict does not have, naming the ones it has', async () => {
    await expect(handler({ id: 'c9' }, CTX)).rejects.toThrow(/No conflict c9; .*c1, c2/u);
  });
});

describe('preview_resolution', () => {
  it('composes each conflicted file with the merge writer’s composer', async () => {
    const { git } = fakeGit();
    const composed = await composeResolution({
      merge: MERGE,
      repositoryId: 'repo-1',
      resolutions: PROPOSAL,
      git,
    });
    expect(composed.files).toEqual([
      { path: 'src/picker.ts', content: 'head\nboth one\ntail\n' },
      { path: 'logo.png', content: `logo.png at b`, takes: 'left' },
    ]);
    const answer = await bindEntry(previewResolutionTool, {
      mergeResolution: {
        conflicts: () => ({}),
        conflict: () => ({}),
        preview: () => Promise.resolve(composed),
        check: () => Promise.reject(new Error('not here')),
      },
      responseLimit: responseLimitOf(20_000),
    }).handler({ resolutions: PROPOSAL }, CTX);
    expect(answer).toMatchObject({ leftSha: THEIRS, files: [{ path: 'src/picker.ts' }, {}] });
  });

  it('refuses what the submit would refuse, every problem at once, and a merge that moved', async () => {
    const { git } = fakeGit();
    const compose = (resolutions: ProposedResolution[]) =>
      composeResolution({ merge: MERGE, repositoryId: 'repo-1', resolutions, git });
    await expect(compose([{ conflictId: 'c2', choice: 'merged', text: 'x' }])).rejects.toThrow(
      /whole-file conflict[\s\S]*not answered: c1/u,
    );
    await expect(
      compose([
        { conflictId: 'c1', choice: 'merged', text: '<<<<<<< ours\n' },
        { conflictId: 'c2', choice: 'right' },
      ]),
    ).rejects.toThrow(/conflict-marker/u);
    const moved = fakeGit([TEXT]).git;
    await expect(
      composeResolution({
        merge: MERGE,
        repositoryId: 'repo-1',
        resolutions: PROPOSAL,
        git: moved,
      }),
    ).rejects.toThrow(/no longer leaves the conflicts/u);
  });

  it('the tool turns a refused proposal into the model’s refusal', async () => {
    const { git } = fakeGit();
    const handler = bindEntry(previewResolutionTool, {
      mergeResolution: {
        conflicts: () => ({}),
        conflict: () => ({}),
        preview: (resolutions) =>
          composeResolution({ merge: MERGE, repositoryId: 'repo-1', resolutions, git }),
        check: () => Promise.reject(new Error('not here')),
      },
      responseLimit: responseLimitOf(20_000),
    }).handler;
    await expect(
      handler({ resolutions: [{ conflictId: 'c1', choice: 'left' }] }, CTX),
    ).rejects.toBeInstanceOf(ToolCallRefusedError);
  });
});

describe('check_resolution', () => {
  const PACKAGE = JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' } });

  it('typechecks the merge in a look-only copy, installing first, and removes the copy', async () => {
    const { git, opened, removed, merges } = fakeGit();
    const verified: [string, VerifyOptions | undefined][] = [];
    const runner = {
      verify: (path: string, options?: VerifyOptions): Promise<VerificationResult> => {
        verified.push([path, options]);
        return Promise.resolve({
          packageManager: 'pnpm',
          checks: [
            { name: 'typecheck', command: 'pnpm typecheck', exitCode: 0, ok: true, outputTail: '' },
          ],
        });
      },
    };
    const ledger = new RunCheckLedger();
    const answer = await checkResolution(
      {
        merge: MERGE,
        repositoryId: 'repo-1',
        changeRequestId: 'cr-1',
        resolutions: PROPOSAL,
        waitMs: 1000,
      },
      {
        git,
        runner,
        ledger,
        sources: stubCheckSources({
          readWorking: (rel) => Promise.resolve(rel === 'package.json' ? PACKAGE : null),
        }),
        newCopyId: () => 'copy-1',
      },
    );
    expect(answer).toMatchObject({ check: 'check_resolution typecheck', state: 'passed' });
    expect(opened).toEqual(['copy-1']);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ ours: OURS, theirs: THEIRS });
    expect(merges[0]?.paths).toContainEqual({
      path: 'src/picker.ts',
      content: 'head\nboth one\ntail\n',
    });
    expect(verified).toHaveLength(1);
    expect(verified[0]?.[0]).toBe('/copies/copy-1');
    expect(verified[0]?.[1]).toMatchObject({ install: true, changeRequestId: 'cr-1' });
    expect(removed).toEqual(['/copies/copy-1']);
    // Kept on the run's ledger: `check_results` answers it.
    expect(ledger.lastEnded()?.label).toBe('check_resolution typecheck');
  });

  it('a merge the copy cannot settle is unavailable, the copy removed, nothing run', async () => {
    const { git, removed } = fakeGit();
    const unsettled = {
      ...git,
      mergeInLookOnlyCopy: () =>
        Promise.resolve({ merged: false as const, conflicts: ['src/x.ts'] }),
    };
    let ran = false;
    const answer = await checkResolution(
      {
        merge: MERGE,
        repositoryId: 'repo-1',
        changeRequestId: 'cr-1',
        resolutions: PROPOSAL,
        waitMs: 1000,
      },
      {
        git: unsettled,
        runner: {
          verify: () => {
            ran = true;
            return Promise.reject(new Error('never'));
          },
        },
        ledger: new RunCheckLedger(),
        sources: stubCheckSources({
          readWorking: (rel) => Promise.resolve(rel === 'package.json' ? PACKAGE : null),
        }),
        newCopyId: () => 'copy-2',
      },
    );
    expect(answer).toMatchObject({
      state: 'unavailable',
      reason: expect.stringContaining('src/x.ts'),
    });
    expect(ran).toBe(false);
    expect(removed).toEqual(['/copies/copy-2']);
  });

  it('the tool hands its resolutions and the call’s wait to the run’s check', async () => {
    const asked: [readonly ProposedResolution[], number][] = [];
    const answer = await bindEntry(checkResolutionTool, {
      mergeResolution: {
        conflicts: () => ({}),
        conflict: () => ({}),
        preview: () => Promise.reject(new Error('not here')),
        check: (resolutions, waitMs) => {
          asked.push([resolutions, waitMs]);
          return Promise.resolve({ id: 'k1', check: 'c', state: 'running', startedAt: '' });
        },
      },
    }).handler({ resolutions: PROPOSAL }, { callCeilingMs: 60_000 } as SessionToolContext);
    expect(answer).toMatchObject({ id: 'k1', state: 'running' });
    expect(asked[0]?.[0]).toEqual(PROPOSAL);
    expect(asked[0]?.[1]).toBe(45_000);
  });
});
