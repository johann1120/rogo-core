// Decisions as repository precedent through the CR store (one-cr-store 9.6), on the fakes: a change
// request's write is its branch's alone until the repository holds it; a branch sees what its base
// had — the decisions merged by another change request once it is based on the merge, the set
// from before the store existed, a person's edit merged on the target — and its own writes over
// that; supersession across change requests holds, and a decision outlives the change request
// that made it.

import type { ProposedDecision } from '@rogo/api-schemas';
import { beforeEach, describe, expect, it } from 'vitest';

import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import {
  decisionPath,
  renderDecision,
} from '../../../src/governance/core/design-decision-driven-governance/render.js';
import { importRepositoryDecisions } from '../../../src/governance/core/design-decision-driven-governance/store-view.js';
import type { DecisionScope } from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { WorktreeDecisionMemory } from '../../../src/governance/infrastructure/git/worktree-docs/WorktreeDecisionMemory.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const REPO = 'repo-1';
const DATE = '2026-11-10';

function decision(slug: string, over: Partial<ProposedDecision> = {}): ProposedDecision {
  return {
    slug,
    title: `Decision ${slug}`,
    context: 'Why it came up.',
    decision: 'What was decided.',
    consequences: 'What follows.',
    reversibility: 'two_way',
    areas: [],
    tags: [],
    ...over,
  };
}

function file(
  crNumber: number,
  slug: string,
  status: 'proposed' | 'accepted' | 'superseded',
  over: { supersedes?: string; supersededBy?: string } = {},
) {
  return renderDecision({
    crNumber,
    decision: decision(slug, over.supersedes === undefined ? {} : { supersedes: over.supersedes }),
    status,
    date: DATE,
    ...(over.supersededBy !== undefined && { supersededBy: over.supersededBy }),
  });
}

// A repository's history, scripted: each commit's parent and its decision files.
class ScriptedGit {
  readonly commits = new Map<string, { parent: string | null; files: Map<string, string> }>();
  readonly bases = new Map<string, string>();
  head: string | null = null;
  reads = 0;

  commit(sha: string, parent: string | null, files: Record<string, string>): void {
    const before =
      parent === null ? new Map<string, string>() : new Map(this.commits.get(parent)?.files);
    for (const [path, content] of Object.entries(files)) before.set(path, content);
    this.commits.set(sha, { parent, files: before });
    this.head = sha;
  }

  private ancestors(sha: string): string[] {
    const out: string[] = [];
    let at: string | null = sha;
    while (at !== null) {
      out.push(at);
      at = this.commits.get(at)?.parent ?? null;
    }
    return out;
  }

  mergeBase = (_repo: string, a: string, b: string): Promise<string | null> => {
    if (a.startsWith('origin/')) return Promise.resolve(this.bases.get(b) ?? null);
    return Promise.resolve(this.ancestors(b).includes(a) ? a : null);
  };

  listFilesAtSha = (_repo: string, sha: string, prefix: string): Promise<string[]> => {
    this.reads += 1;
    return Promise.resolve(
      [...(this.commits.get(sha)?.files.keys() ?? [])].filter((path) =>
        path.startsWith(`${prefix}/`),
      ),
    );
  };

  readFileAtSha = (_repo: string, sha: string, path: string): Promise<string | null> =>
    Promise.resolve(this.commits.get(sha)?.files.get(path) ?? null);

  headSha = (): Promise<string | null> => Promise.resolve(this.head);
  ensureBareClone = (): Promise<void> => Promise.resolve();
}

interface World {
  memory: InMemoryStore;
  store: FakeCrStore;
  git: ScriptedGit;
  crs: Map<string, ChangeRequest>;
  decisions: WorktreeDecisionMemory;
  retention: CrDocumentRetention;
}

let w: World;

beforeEach(() => {
  const memory = createInMemoryStore();
  const store = new FakeCrStore(memory);
  const git = new ScriptedGit();
  const crs = new Map<string, ChangeRequest>();
  w = {
    memory,
    store,
    git,
    crs,
    decisions: new WorktreeDecisionMemory({
      decisions: () => store.decisions,
      changeRequests: () => ({ findById: (id: string) => Promise.resolve(crs.get(id) ?? null) }),
      git: () => git,
    }),
    retention: new CrDocumentRetention({
      git: {} as never,
      documents: new FakeProducedDocumentRepository(memory),
      changeRequests: { findById: () => Promise.resolve(null) },
      decisions: () => store.decisions,
    }),
  };
});

// A change request of the repository, its branch based on `base`.
function cr(id: string, crNumber: number, base: string): DecisionScope {
  const row = {
    id,
    repositoryId: REPO,
    crNumber,
    featureBranchName: `cr-${String(crNumber)}`,
    targetBranch: 'main',
  } as ChangeRequest;
  w.crs.set(id, row);
  w.memory.changeRequests.set(id, row);
  w.git.bases.set(`cr-${String(crNumber)}`, base);
  return { changeRequestId: id, worktreePath: `/worktrees/${id}` };
}

// What a change request's run writes: the decision file through the CR's documents.
async function write(scope: DecisionScope, artifact: { relativePath: string; content: string }) {
  await w.retention.retain({
    changeRequestId: scope.changeRequestId,
    activityRecordId: 'attempt',
    path: artifact.relativePath,
    content: artifact.content,
  });
}

const statusOf = async (scope: DecisionScope, id: string) =>
  (await w.decisions.byId(scope, id))?.status ?? null;

describe('decisions through the CR store', () => {
  it('a decision from before the store, and one merged by another change request, are visible', async () => {
    // The repository before the store: one accepted decision.
    const old = file(1, 'old-one', 'accepted');
    w.git.commit('c0', null, { [old.relativePath]: old.content });
    expect(
      await importRepositoryDecisions(
        { decisions: w.store.decisions, git: w.git },
        {
          id: REPO,
          repoUrl: 'file:///repo.git',
          defaultBranch: 'main',
        },
      ),
    ).toEqual({ sha: 'c0', landed: 1 });

    // CR-2 proposes and accepts a decision on its branch: its own, nobody else's.
    const two = cr('cr-2', 2, 'c0');
    const accepted = file(2, 'queue', 'accepted');
    await write(two, accepted);
    expect(await w.decisions.allIds(two)).toEqual(['dm-1-old-one', 'dm-2-queue']);
    const three = cr('cr-3', 3, 'c0');
    expect(await w.decisions.allIds(three)).toEqual(['dm-1-old-one']);

    // CR-2 merges; a change request based on the merge sees its decision.
    w.git.commit('c1', 'c0', { [accepted.relativePath]: accepted.content });
    const four = cr('cr-4', 4, 'c1');
    expect(await w.decisions.allIds(four)).toEqual(['dm-1-old-one', 'dm-2-queue']);
    // CR-3, still on the older base, does not: its base does not have it.
    expect(await w.decisions.allIds(three)).toEqual(['dm-1-old-one']);
  });

  it('supersession across change requests holds on the superseding branch, then on the merge', async () => {
    const queue = file(2, 'queue', 'accepted');
    w.git.commit('c1', null, { [queue.relativePath]: queue.content });
    const five = cr('cr-5', 5, 'c1');
    const other = cr('cr-6', 6, 'c1');
    // CR-5's approval accepts its decision and retires the one it supersedes.
    const successor = file(5, 'stream', 'accepted', { supersedes: 'dm-2-queue' });
    const retired = file(2, 'queue', 'superseded', { supersededBy: 'dm-5-stream' });
    await write(five, successor);
    await write(five, retired);
    expect(await statusOf(five, 'dm-2-queue')).toBe('superseded');
    expect(await statusOf(five, 'dm-5-stream')).toBe('accepted');
    expect((await w.decisions.index(five)).warnings).toEqual([]);
    // Another open branch keeps the base's view until CR-5 merges and it is based on the merge.
    expect(await statusOf(other, 'dm-2-queue')).toBe('accepted');
    w.git.commit('c2', 'c1', {
      [successor.relativePath]: successor.content,
      [retired.relativePath]: retired.content,
    });
    const seven = cr('cr-7', 7, 'c2');
    expect(await statusOf(seven, 'dm-2-queue')).toBe('superseded');
    expect(await w.decisions.allIds(seven)).toEqual(['dm-5-stream']);
  });

  it('a decision outlives the change request that made it', async () => {
    const queue = file(2, 'queue', 'accepted');
    w.git.commit('c0', null, {});
    const two = cr('cr-2', 2, 'c0');
    await write(two, queue);
    w.git.commit('c1', 'c0', { [queue.relativePath]: queue.content });
    // The change request is deleted: its row is gone, the repository's precedent is not.
    w.crs.delete('cr-2');
    w.memory.changeRequests.delete('cr-2');
    const eight = cr('cr-8', 8, 'c1');
    expect(await w.decisions.allIds(eight)).toEqual(['dm-2-queue']);
    expect(await w.decisions.allIds(two)).toEqual([]);
  });

  it('a person’s edit merged on the target is imported once, from the first branch based on it', async () => {
    const queue = file(2, 'queue', 'accepted');
    w.git.commit('c1', null, { [queue.relativePath]: queue.content });
    const nine = cr('cr-9', 9, 'c1');
    expect((await w.decisions.byId(nine, 'dm-2-queue'))?.decision).toBe('What was decided.');
    const edited = queue.content.replace('What was decided.', 'What a person corrected.');
    w.git.commit('c2', 'c1', { [decisionPath('dm-2-queue')]: edited });
    const ten = cr('cr-10', 10, 'c2');
    expect((await w.decisions.byId(ten, 'dm-2-queue'))?.decision).toBe('What a person corrected.');
    const landedAtC2 = w.memory.decisionRevisions.filter((row) => row.landedSha === 'c2');
    expect(landedAtC2.map((row) => row.decisionId)).toEqual(['dm-2-queue']);
    // Read again: the base is imported, nothing is read from git or landed again.
    const reads = w.git.reads;
    await w.decisions.allIds(ten);
    expect(w.git.reads).toBe(reads);
    expect(w.memory.decisionRevisions.filter((row) => row.landedSha === 'c2')).toHaveLength(1);
    // The branch on the older base still reads the decision as its base had it.
    expect((await w.decisions.byId(nine, 'dm-2-queue'))?.decision).toBe('What was decided.');
  });

  it('a change request’s write is kept once per bytes, and only for decision files', async () => {
    w.git.commit('c0', null, {});
    const two = cr('cr-2', 2, 'c0');
    const proposed = file(2, 'queue', 'proposed');
    await write(two, proposed);
    await write(two, proposed);
    await write(two, { relativePath: '_rogo/decisions/nested/x.md', content: 'not a decision' });
    await write(two, { relativePath: '_rogo/change-requests/CR-2-x/design.md', content: 'design' });
    expect(w.memory.decisionRevisions.map((row) => [row.decisionId, row.changeRequestId])).toEqual([
      ['dm-2-queue', 'cr-2'],
    ]);
    expect(await w.decisions.allIds(two, ['proposed'])).toEqual(['dm-2-queue']);
  });
});
