// _plans/push-failure-and-redo-recovery.md 3.3 — a step's commit whose push dropped keeps the step
// done: the branch is marked push-pending, the next step pushes it before it starts, and nothing
// is rewound. CR-15 (prod, 2026-11-04) parked a finished round on one connect timeout.

import { describe, expect, it } from 'vitest';

import {
  pushOrDefer,
  pushPendingHead,
} from '../../../src/change-requests/core/pipeline/push-pending.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { pushPendingRef } from '../../../src/shared/core/ports/GitService.port.js';

const REPO = 'repo-1';
const BRANCH = 'feature/cr-15-x';
const HEAD = '1dac34bd43657b6386eb07a01c0eff12e7ef49a6';
const AT = { repositoryId: REPO, repoUrl: 'https://github.com/acme/app.git', branch: BRANCH };
const dropped = (): Error =>
  new Error('Connect Timeout Error (attempted address: api.github.com:443, timeout: 10000ms)');

function git(): FakeGitService {
  return new FakeGitService(createInMemoryStore());
}

const pushWith = (g: FakeGitService) => () => g.pushBranch(REPO, AT.repoUrl, BRANCH);

describe('pushOrDefer', () => {
  it('a push that lands: not deferred, nothing marked', async () => {
    const g = git();
    const out = await pushOrDefer(g, { ...AT, head: () => Promise.resolve(HEAD) }, pushWith(g));
    expect(out).toEqual({ deferred: false });
    expect(await g.headSha(REPO, pushPendingRef(BRANCH))).toBeNull();
  });

  it('a push that dropped its connection: the step stays done, the head is marked pending', async () => {
    const g = git();
    g.pushFailures.push(dropped());

    const out = await pushOrDefer(g, { ...AT, head: () => Promise.resolve(HEAD) }, pushWith(g));

    expect(out).toEqual({ deferred: true, head: HEAD });
    expect(await g.headSha(REPO, pushPendingRef(BRANCH))).toBe(HEAD);
  });

  it('a rejection is thrown as it came, and nothing is marked', async () => {
    const g = git();
    g.pushFailures.push(
      new Error(' ! [rejected] feature/cr-15-x -> feature/cr-15-x (fetch first)'),
    );

    await expect(
      pushOrDefer(g, { ...AT, head: () => Promise.resolve(HEAD) }, pushWith(g)),
    ).rejects.toThrow(/rejected/);
    expect(await g.headSha(REPO, pushPendingRef(BRANCH))).toBeNull();
  });
});

describe('pushPendingHead — before the next step starts', () => {
  it('nothing pending: no push', async () => {
    const g = git();
    expect(await pushPendingHead(g, AT)).toBe('none');
    expect(g.pushCalls).toHaveLength(0);
  });

  it('the earlier step’s head is pushed and the mark dropped; nothing forced, nothing rewound', async () => {
    const g = git();
    g.pushFailures.push(dropped());
    await pushOrDefer(g, { ...AT, head: () => Promise.resolve(HEAD) }, pushWith(g));

    expect(await pushPendingHead(g, AT)).toBe('pushed');

    expect(await g.headSha(REPO, pushPendingRef(BRANCH))).toBeNull();
    expect(g.pushCalls.at(-1)?.options.forceWithLease).toBeUndefined();
    expect(g.pushCalls.at(-1)?.options.sha).toBeUndefined();
    expect(g.forcedPushes).toHaveLength(0);
  });

  it('a push that still fails is said and left marked: the step is not failed', async () => {
    const g = git();
    g.pushFailures.push(dropped(), dropped());
    await pushOrDefer(g, { ...AT, head: () => Promise.resolve(HEAD) }, pushWith(g));

    expect(await pushPendingHead(g, AT)).toBe('pending');
    expect(await g.headSha(REPO, pushPendingRef(BRANCH))).toBe(HEAD);
  });
});
