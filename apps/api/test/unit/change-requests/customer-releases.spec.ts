import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CustomerReleaseRefused,
  CustomerReleases,
} from '../../../src/change-requests/core/customer-releases/CustomerReleases.js';
import { PipelineChangeMerges } from '../../../src/change-requests/core/customer-releases/pipeline-change-merges.js';
import { OPERATOR_RELEASE_SOURCE } from '../../../src/change-requests/core/customer-releases/sources.js';
import {
  crFacts,
  recordFacts,
  StaticPipelineFacts,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { FakeCustomerReleaseStore } from '../../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseStore.js';
import type { ChangeMerge } from '../../../src/change-requests/core/ports/ChangeMerges.port.js';
import type { CrStateProjection } from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import { allReleased } from '../../../src/change-requests/core/ports/CustomerReleaseAnswers.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { commitAncestry } from '../../../src/shared/core/domain/commit-ancestry.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';

const REPO = randomUUID();
const OTHER = randomUUID();
const sha = (letter: string) => letter.repeat(40);
const ROOT = sha('0');
const ONE = sha('1');
const TWO = sha('2');
const THREE = sha('3');
const SIDE = sha('5');
const ALONE = sha('6');
const ELSEWHERE = sha('7');
const MISSING = sha('9');

function history(): FakeGitService {
  const git = new FakeGitService(createInMemoryStore());
  git.recordCommit(REPO, ROOT);
  git.recordCommit(REPO, ONE, [ROOT]);
  git.recordCommit(REPO, TWO, [ONE]);
  git.recordCommit(REPO, THREE, [TWO]);
  git.recordCommit(REPO, SIDE, [ONE]);
  git.recordCommit(REPO, ALONE);
  git.recordCommit(OTHER, ELSEWHERE);
  return git;
}

describe('commit ancestry', () => {
  const git = history();

  it('tells an ancestor from a commit that is not one', async () => {
    expect(await commitAncestry(git, REPO, ONE, THREE)).toBe('ancestor');
    expect(await commitAncestry(git, REPO, THREE, THREE)).toBe('ancestor');
    expect(await commitAncestry(git, REPO, THREE, ONE)).toBe('not_ancestor');
    expect(await commitAncestry(git, REPO, SIDE, THREE)).toBe('not_ancestor');
    expect(await commitAncestry(git, REPO, ALONE, THREE)).toBe('not_ancestor');
  });

  it('answers "unavailable" when it could not compare', async () => {
    expect(await commitAncestry(git, REPO, MISSING, THREE)).toBe('unavailable');
    expect(await commitAncestry(git, REPO, ELSEWHERE, THREE)).toBe('unavailable');
    const failing: Pick<IGitService, 'mergeBase' | 'commitParents'> = {
      mergeBase: () => Promise.reject(new Error('git is down')),
      commitParents: () => Promise.resolve([]),
    };
    expect(await commitAncestry(failing, REPO, ONE, THREE)).toBe('unavailable');
    const noParents: Pick<IGitService, 'mergeBase'> = { mergeBase: () => Promise.resolve(null) };
    expect(await commitAncestry(noParents, REPO, ONE, THREE)).toBe('unavailable');
  });
});

describe('customer releases', () => {
  let git: FakeGitService;
  let store: FakeCustomerReleaseStore;
  let audit: FakeAuditEmitter;
  let merges: Map<string, ChangeMerge>;
  let releases: CustomerReleases;
  let now: Date;

  beforeEach(() => {
    git = history();
    store = new FakeCustomerReleaseStore();
    audit = new FakeAuditEmitter();
    registerAuditEmitter(audit);
    merges = new Map();
    now = new Date('2026-12-01T10:00:00.000Z');
    releases = new CustomerReleases({
      store: () => store,
      git: () => git,
      merges: () => ({
        mergesOf: (ids) =>
          Promise.resolve(
            new Map(ids.flatMap((id) => (merges.has(id) ? [[id, merges.get(id)]] : []))) as Map<
              string,
              ChangeMerge
            >,
          ),
      }),
      now: () => now,
    });
    releases.registerSource(OPERATOR_RELEASE_SOURCE);
  });
  afterEach(resetAuditEmitter);

  const mark = (commit: string, repositoryId: string = REPO) =>
    releases.mark({ repositoryId, commit, source: 'operator', by: 'auth0|operator' });
  const change = (mergeSha: string | null, repositoryId: string = REPO) => {
    const id = randomUUID();
    merges.set(id, { repositoryId, mergeSha });
    return id;
  };

  it('answers for several changes at once: merged before, at and after the marked commit', async () => {
    const before = change(ONE);
    const at = change(TWO);
    const after = change(THREE);
    const unknown = randomUUID();
    await mark(TWO);
    const found = await releases.releasedOf([before, at, after, unknown, before]);
    expect([...found.keys()]).toEqual([before, at, after]);
    expect(found.get(before)).toEqual({ state: 'released', at: '2026-12-01T10:00:00.000Z' });
    expect(found.get(at)).toEqual({ state: 'released', at: '2026-12-01T10:00:00.000Z' });
    expect(found.get(after)).toEqual({ state: 'not_released' });
    now = new Date('2026-12-08T10:00:00.000Z');
    await mark(THREE);
    const later = await releases.releasedOf([before, after]);
    expect(later.get(before)).toEqual({ state: 'released', at: '2026-12-01T10:00:00.000Z' });
    expect(later.get(after)).toEqual({ state: 'released', at: '2026-12-08T10:00:00.000Z' });
  });

  it('never claims a change with no merge commit, or one of a repository with no records', async () => {
    const unmerged = change(null);
    const merged = change(ONE);
    expect(await releases.releasedOf([unmerged, merged])).toEqual(
      new Map([
        [unmerged, { state: 'not_released' }],
        [merged, { state: 'not_released' }],
      ]),
    );
    await mark(THREE);
    const found = await releases.releasedOf([unmerged, merged]);
    expect(found.get(unmerged)).toEqual({ state: 'not_released' });
    expect(found.get(merged)?.state).toBe('released');
  });

  it('does not count a release on a history the change is not in, or of another repository', async () => {
    const onMain = change(TWO);
    const elsewhere = change(ELSEWHERE, OTHER);
    await mark(SIDE);
    expect((await releases.releasedOf([onMain])).get(onMain)).toEqual({ state: 'not_released' });
    await mark(THREE);
    const found = await releases.releasedOf([onMain, elsewhere]);
    expect(found.get(onMain)?.state).toBe('released');
    expect(found.get(elsewhere)).toEqual({ state: 'not_released' });
  });

  it('answers "unavailable", never "no", when the comparison fails', async () => {
    const merged = change(ONE);
    const gone = change(MISSING);
    await mark(THREE);
    expect((await releases.releasedOf([gone])).get(gone)).toEqual({ state: 'unavailable' });
    const broken = new CustomerReleases({
      store: () => store,
      git: () => ({
        mergeBase: () => Promise.reject(new Error('git is down')),
        commitParents: () => Promise.resolve([]),
      }),
      merges: () => ({ mergesOf: () => Promise.resolve(new Map(merges)) }),
    });
    expect((await broken.releasedOf([merged])).get(merged)).toEqual({ state: 'unavailable' });
    const unread = new CustomerReleases({
      store: () => store,
      git: () => git,
      merges: () => ({ mergesOf: () => Promise.reject(new Error('store is down')) }),
    });
    expect(await unread.releasedOf([merged])).toEqual(
      new Map([[merged, { state: 'unavailable' }]]),
    );
  });

  it('counts a request with several changes released when all are', () => {
    const released = { state: 'released', at: '2026-12-01T10:00:00.000Z' } as const;
    const later = { state: 'released', at: '2026-12-08T10:00:00.000Z' } as const;
    expect(allReleased([released, later])).toEqual(later);
    expect(allReleased([released, { state: 'not_released' }])).toEqual({ state: 'not_released' });
    expect(allReleased([released, { state: 'unavailable' }])).toEqual({ state: 'unavailable' });
    expect(allReleased([{ state: 'unavailable' }, { state: 'not_released' }])).toEqual({
      state: 'not_released',
    });
    expect(allReleased([])).toEqual({ state: 'not_released' });
  });

  it('refuses a commit the repository does not hold and a source that is not registered', async () => {
    await expect(mark(MISSING)).rejects.toMatchObject({ reason: 'unknown_commit' });
    await expect(mark(ELSEWHERE)).rejects.toBeInstanceOf(CustomerReleaseRefused);
    await expect(
      releases.mark({ repositoryId: REPO, commit: ONE, source: 'github', by: 'system:x' }),
    ).rejects.toMatchObject({ reason: 'unknown_source' });
    releases.registerSource({ id: 'github', label: 'A GitHub release' });
    const marked = await releases.mark({
      repositoryId: REPO,
      commit: ONE,
      source: 'github',
      by: 'system:x',
    });
    expect(marked.release.source).toBe('github');
    expect(await store.ofRepositories([REPO, OTHER])).toHaveLength(1);
  });

  it('records a mark as an audit event once', async () => {
    const first = await mark(TWO);
    const again = await mark(TWO);
    expect(again).toEqual({ release: first.release, repeated: true });
    expect(audit.ofType('customer_release.marked')).toEqual([
      {
        type: 'customer_release.marked',
        subject: { ownerFeature: 'customer-releases', ownerId: first.release.id },
        payload: { by: 'auth0|operator', repositoryId: REPO, commit: TWO, source: 'operator' },
      },
    ]);
  });
});

describe('the merge commit of a change request', () => {
  it('is the one seen on the host, else the one its closer recorded, else none', async () => {
    const closer = recordFacts('cr_closer', null, { outputData: { mergeSha: sha('a') } });
    const closed = crFacts({ records: [closer] });
    const onHost = crFacts({ hostMerge: { sha: sha('b'), at: '2026-12-01T10:00:00.000Z' } });
    const open = crFacts();
    const projection = {
      state: { crId: closed.id, delivery: { mergeRecordRef: { id: closer.id } } },
    } as unknown as CrStateProjection;
    const reader = new PipelineChangeMerges({
      facts: new StaticPipelineFacts([closed, onHost, open]),
      states: () => ({
        readMany: (ids) =>
          Promise.resolve(
            [
              projection,
              ...[onHost, open].map(
                (cr) =>
                  ({
                    state: { crId: cr.id, delivery: { mergeRecordRef: null } },
                  }) as unknown as CrStateProjection,
              ),
            ].filter((entry) => ids.includes(entry.state.crId)),
          ),
      }),
    });
    const found = await reader.mergesOf([closed.id, onHost.id, open.id, randomUUID()]);
    expect(found).toEqual(
      new Map([
        [closed.id, { repositoryId: closed.repositoryId, mergeSha: sha('a') }],
        [onHost.id, { repositoryId: onHost.repositoryId, mergeSha: sha('b') }],
        [open.id, { repositoryId: open.repositoryId, mergeSha: null }],
      ]),
    );
  });
});
