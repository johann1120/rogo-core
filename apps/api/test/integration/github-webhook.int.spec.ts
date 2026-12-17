import { getCustomerReleases } from '../../src/change-requests/core/customer-releases/CustomerReleases.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { env } from '../../src/env.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
// GitHub webhook ingress — a push on a CR branch WAKES the reconciler: the CR
// worktree fast-forwards from origin (the fake's `branchFiles` is "origin")
// and every pending step is evaluated from what Rogo's store holds for it — a
// person's own-editor result imported from their dev worktree first
// (_plans/cr-lands-as-one-commit.md 1.2, D6). A step file on origin is not a
// delivery: the CR folder never travels by git. The webhook never reads
// GitHub's API and never resolves anything itself.

import { createHmac } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  crBranch,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { changeRequestForPush } from '../../src/change-requests/core/reconcile/index.js';
import type { ChangeRequest, Repository } from '../../src/shared/core/domain/types.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const SECRET = 'test-webhook-secret'; // matches vitest.config.ts sharedEnv
const CR_ID = '00000000-0000-4000-8000-0000000000cc';
const REPO_ID = 'repo-1';
const OWNER = 'johann1120';
const REPO = 'rogo-mvp-test';
const BRANCH = crBranch(1, 'add-farewell');
const REF = `refs/heads/${BRANCH}`;
// A CR from before descriptive branch names: its RECORDED branch is the old
// uuid shape, and that is what its pushes still arrive on.
const LEGACY_CR_ID = '00000000-0000-4000-8000-0000000000cd';
const LEGACY_BRANCH = `feature/cr-${LEGACY_CR_ID}`;
const STEP_KEY = 'step-review/cycle-1';
const RESULT_PATH = stepFileRel(1, 'add-farewell', STEP_KEY, RESULT_MD);
const WORKTREE = `/fake/repos/${REPO_ID}/worktrees/cr-${CR_ID}`;

const sign = (body: string): string =>
  // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- a computed test HMAC, not a leaked credential
  `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;

const pushBody = (ref = REF): string =>
  JSON.stringify({ ref, repository: { full_name: `${OWNER}/${REPO}` } });

function seedRepo(
  harness: TestHarness,
  id: string,
  fullName: string,
  repoUrl = `https://github.com/${fullName}.git`,
): void {
  const repo: Repository = {
    id,
    projectId: 'proj-1',
    name: fullName.split('/')[1] ?? fullName,
    description: null,
    repoUrl,
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
  };
  harness.store.repositories.set(id, repo);
}

// A CR row with its branch RECORDED — the only thing the webhook resolves on.
function seedCr(harness: TestHarness, id: string, repositoryId: string, branch: string): void {
  const cr: ChangeRequest = {
    id,
    repositoryId,
    crNumber: 1,
    slug: 'add-farewell',
    title: 'Add farewell',
    description: null,
    status: 'planning',
    kind: null,
    targetBranch: 'main',
    autoMerge: true,
    featureBranchName: branch,
    worktreePath: `/fake/repos/${repositoryId}/worktrees/cr-${id}`,
    prUrl: null,
    createdBy: null,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
    revision: 0,
  };
  harness.store.changeRequests.set(id, cr);
  installStoredCrFixture(harness.store, id);
}

// A person working the step in their own editor (`user_session`): their result reaches Rogo from
// their dev worktree, never from a push.
function seedPendingTicket(
  harness: TestHarness,
  kind: InteractiveTicketRow['kind'] = 'user_session',
): string {
  const id = '00000000-0000-4000-8000-0000000000a1';
  const row: InteractiveTicketRow = {
    id,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'phase_planner',
    activityRecordId: 'rec-1',
    kind,
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'add-farewell',
    repositoryId: REPO_ID,
    worktreePath: WORKTREE,
    branch: BRANCH,
    stepKey: STEP_KEY,
    promptSeed: null,
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(id, row);
  // This ingress fixture runs the legacy unstructured planning activity in its frozen definition.
  const definition = harness.store.crDefinitions.get(CR_ID);
  if (definition === undefined) throw new Error('missing frozen definition');
  const crDefinition = {
    ...definition.cr,
    steps: definition.cr.steps.map((step) =>
      step.kind === 'activity' && step.activityType === 'release_planner'
        ? { ...step, id: 'step-review', activityType: 'phase_planner' }
        : step,
    ),
  };
  const snapshot = { cr: crDefinition, phase: definition.phase };
  harness.store.crDefinitions.set(CR_ID, { ...snapshot, hash: hashDefinitions(snapshot) });
  const cr = harness.store.changeRequests.get(CR_ID);
  if (cr === undefined) throw new Error('missing CR');
  harness.store.changeRequests.set(CR_ID, { ...cr, status: 'blocked' });
  installStoredCrFixture(harness.store, CR_ID);
  return id;
}

// "Push" a file to origin's copy of the CR branch.
function pushToOrigin(harness: TestHarness, files: Record<string, string>): void {
  harness.store.branchFiles.set(`${REPO_ID}:${BRANCH}`, new Map(Object.entries(files)));
}

// The person writes their result into the step folder of their own dev worktree.
async function personWrites(content: string): Promise<void> {
  const git = getGitService();
  const dev = await git.createDevWorktree(REPO_ID, CR_ID, BRANCH, 'johann');
  await git.writeFile(dev.path, RESULT_PATH, content);
}

const postPush = (harness: TestHarness, body: string, sig = sign(body)) =>
  request(harness.app)
    .post('/api/github/webhook')
    .set('Content-Type', 'application/json')
    .set('X-GitHub-Event', 'push')
    .set('X-GitHub-Delivery', 'del-1')
    .set('X-Hub-Signature-256', sig)
    .send(body);

describe('github webhook ingress', () => {
  let harness: TestHarness;
  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    seedRepo(harness, REPO_ID, `${OWNER}/${REPO}`);
    seedCr(harness, CR_ID, REPO_ID, BRANCH);
    await getGitService().createWorktree(REPO_ID, CR_ID, BRANCH, 'main');
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('marks a signed successful deployment once for an explicitly mapped repository and environment', async () => {
    const settings = env as { GITHUB_RELEASE_TARGETS?: string | undefined };
    const saved = settings.GITHUB_RELEASE_TARGETS;
    const name = `${OWNER}/${REPO}`;
    const sha = 'a'.repeat(40);
    (getGitService() as FakeGitService).recordCommit(REPO_ID, sha);
    const deliver = (
      state: string,
      environment = 'Live',
      commit = sha,
      fullName = name,
      signed = true,
    ) => {
      const body = JSON.stringify({
        action: 'created',
        repository: { full_name: fullName },
        deployment: { sha: commit, environment, production_environment: true },
        deployment_status: { state, environment },
      });
      return request(harness.app)
        .post('/api/github/webhook')
        .set('Content-Type', 'application/json')
        .set('X-GitHub-Event', 'deployment_status')
        .set('X-Hub-Signature-256', signed ? sign(body) : 'invalid')
        .send(body);
    };
    try {
      settings.GITHUB_RELEASE_TARGETS = '';
      await deliver('success').expect(204);
      settings.GITHUB_RELEASE_TARGETS = `${name}@Live`;
      await deliver('success', 'Live', sha, name, false).expect(401);
      await deliver('failure').expect(204);
      await deliver('success', 'Test').expect(204);
      await deliver('success', 'Live', sha, 'another/repo').expect(204);
      await deliver('success', 'Live', 'b'.repeat(40)).expect(204);
      expect(await getCustomerReleases().ofRepository(REPO_ID)).toHaveLength(0);
      await deliver('success').expect(204);
      await deliver('success').expect(204);
      expect(await getCustomerReleases().ofRepository(REPO_ID)).toMatchObject([
        { source: 'github', commit: sha },
      ]);
    } finally {
      settings.GITHUB_RELEASE_TARGETS = saved;
    }
  });

  it('resolves the parked ticket and signals the workflow when a push wakes it and the result is written', async () => {
    const ticketId = seedPendingTicket(harness);
    await personWrites('VERDICT: completed\n\nShip it.');

    const res = await postPush(harness, pushBody());

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ received: true, crId: CR_ID, reconciled: 1 });

    const ticket = harness.store.interactiveTickets.get(ticketId);
    expect(ticket?.status).toBe('resolved');
    expect(ticket?.outcome).toBe('completed');
    expect(ticket?.comments).toBe('Ship it.');

    const signal = projectedInputsOf(harness.store, 'verdict').at(-1);
    expect(signal?.workflowId).toBe(`cr-${CR_ID}`);
  });

  it('a duplicate delivery is a no-op: one signal, ever', async () => {
    seedPendingTicket(harness);
    await personWrites('VERDICT: completed');

    const first = await postPush(harness, pushBody());
    const second = await postPush(harness, pushBody());

    expect(first.body.reconciled).toBe(1);
    expect(second.body.reconciled).toBe(0);
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(1);
  });

  // A result committed and pushed on the CR branch is not how a step is delivered any more: the
  // CR folder is Rogo's and never in git, so the reconciler does not read it from there.
  it('leaves the ticket pending when the result exists only on origin', async () => {
    const ticketId = seedPendingTicket(harness, 'auto_session');
    pushToOrigin(harness, { [RESULT_PATH]: 'VERDICT: completed\n\nShip it.' });

    const res = await postPush(harness, pushBody());

    expect(res.status).toBe(202);
    expect(res.body.reconciled).toBe(0);
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict')).toEqual([]);
  });

  it('leaves the ticket pending when the result file is absent (mid-work)', async () => {
    const ticketId = seedPendingTicket(harness);
    pushToOrigin(harness, { 'src/wip.ts': 'export const wip = 1;' });

    const res = await postPush(harness, pushBody());

    expect(res.status).toBe(202);
    expect(res.body.reconciled).toBe(0);
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict').length > 0).toBe(false);
  });

  it('ignores a push from a repository Rogo does not know', async () => {
    const ticketId = seedPendingTicket(harness);
    await personWrites('VERDICT: completed');

    const res = await postPush(
      harness,
      JSON.stringify({ ref: REF, repository: { full_name: 'someone-else/fork' } }),
    );

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ received: true, crId: null, reconciled: 0 });
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
  });

  it('ignores a push on a branch that is not a CR branch', async () => {
    const ticketId = seedPendingTicket(harness);
    await personWrites('VERDICT: completed');

    const res = await postPush(harness, pushBody('refs/heads/claude/side'));

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ received: true, crId: null, reconciled: 0 });
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
  });

  it('leaves the ticket pending when the written result fails its deliverable spec', async () => {
    const ticketId = seedPendingTicket(harness);
    // a producer may not answer `approved`
    await personWrites('VERDICT: approved');

    await postPush(harness, pushBody());

    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict').length > 0).toBe(false);
  });

  // The mapping from a push to a CR is a LOOKUP of the recorded branch, never
  // a parse of its name — so the shape of the name is free to change and a CR
  // created under an older shape keeps resolving.
  describe('changeRequestForPush', () => {
    it('resolves the CR that recorded the pushed branch', async () => {
      expect(await changeRequestForPush(`${OWNER}/${REPO}`, REF)).toBe(CR_ID);
    });

    it('resolves a CR whose recorded branch has the legacy uuid shape', async () => {
      seedCr(harness, LEGACY_CR_ID, REPO_ID, LEGACY_BRANCH);
      expect(await changeRequestForPush(`${OWNER}/${REPO}`, `refs/heads/${LEGACY_BRANCH}`)).toBe(
        LEGACY_CR_ID,
      );
    });

    it('matches the repository full name case-insensitively, with or without .git', async () => {
      expect(await changeRequestForPush(`${OWNER.toUpperCase()}/${REPO}`, REF)).toBe(CR_ID);
      seedRepo(harness, 'repo-plain', 'acme/plain', 'https://github.com/acme/plain');
      seedCr(harness, 'cr-plain', 'repo-plain', BRANCH);
      expect(await changeRequestForPush('acme/plain', REF)).toBe('cr-plain');
    });

    it('picks the CR in the repository the push names when two repos share a branch name', async () => {
      seedRepo(harness, 'repo-2', 'acme/other');
      seedCr(harness, 'cr-in-other', 'repo-2', BRANCH);
      expect(await changeRequestForPush('acme/other', REF)).toBe('cr-in-other');
      expect(await changeRequestForPush(`${OWNER}/${REPO}`, REF)).toBe(CR_ID);
    });

    it('is null for an unknown repo, a branch no CR recorded, a tag, or no repo at all', async () => {
      expect(await changeRequestForPush('nobody/nothing', REF)).toBeNull();
      expect(await changeRequestForPush(`${OWNER}/${REPO}`, 'refs/heads/main')).toBeNull();
      expect(
        await changeRequestForPush(`${OWNER}/${REPO}`, 'refs/heads/dev/johann/cr-1'),
      ).toBeNull();
      expect(await changeRequestForPush(`${OWNER}/${REPO}`, 'refs/tags/v1')).toBeNull();
      expect(await changeRequestForPush(undefined, REF)).toBeNull();
    });
  });

  it('rejects a bad signature with 401', async () => {
    seedPendingTicket(harness);
    const res = await postPush(harness, pushBody(), 'sha256=deadbeef');
    expect(res.status).toBe(401);
  });
});
