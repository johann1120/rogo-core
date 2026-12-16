// Claude's proposals for a merge conflict (_plans/merge-conflict-with-main.md 2.3), on the
// harness's fakes: the Null agent's run stores `right` for every conflict and bumps; the run is
// opened under the merge conflict's owner, in the CR worktree, on the assigned agent, with an
// `analysis` lease; a model's merged text is stored and a side's is not; a run that fails or is
// refused ends `failed` with why; every slot busy leaves it queued; another holder's live lease
// is not taken and an expired one is; a superseded merge conflict or an ended CR's is not
// proposed; one whose CR still runs waits for it to park; the short lease is renewed while the run
// is alive, and a renewal refused stops the run; a lease lost mid-run stores nothing.

import type { SubmitMergeResolution } from '@rogo/api-schemas';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getEffectiveAgentResolver } from '../../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { ConflictProposer } from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import { getArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getBaseConflicts } from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import type {
  FeatureHeadlessRunInput,
  FeatureHeadlessRuns,
} from '../../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { getStepCommentService } from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import { getVerificationRunner } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  type ActivityHost,
  createNullHost,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { SubscriptionsUnavailableError } from '../../../src/models/core/domain/subscriptions/errors.js';
import { getOrgDirectory } from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { HEADLESS_MAX_FOLLOW_UPS } from '../../../src/platform/core/domain/settings/harnesses.js';
import { getAuditEmitter } from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { getFrozenSettings } from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { getSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { storedMergeConflict } from '../../_helpers/base-conflicts.js';
import { setCrFixtureStatus } from '../../_helpers/cr-fixture-status.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const REPO = TEST_IDS.repositoryId;
const logger = pino({ level: 'silent' });

// Feature runs whose host is the one given; every open recorded.
function runsWith(
  host: () => ActivityHost,
  opened: FeatureHeadlessRunInput[],
): FeatureHeadlessRuns {
  return {
    open: (input) => {
      opened.push(input);
      return Promise.resolve({ host: host(), usage: () => null, finish: () => Promise.resolve() });
    },
  };
}

// A model's run that submits this payload.
function submitting(payload: SubmitMergeResolution): () => ActivityHost {
  return () => ({ obtainSubmission: () => Promise.resolve({ payload, degraded: false }) });
}

function proposer(
  runs: FeatureHeadlessRuns,
  over: Partial<ConstructorParameters<typeof ConflictProposer>[0]> = {},
): ConflictProposer {
  return new ConflictProposer({
    conflicts: getBaseConflicts,
    featureRuns: () => runs,
    frozenSettings: (crId) => getFrozenSettings().read(crId),
    changeRequests: getChangeRequestService,
    git: getGitService,
    runner: getVerificationRunner,
    notifier: getCrChangeNotifier,
    customerOf: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
    agentFor: async (repositoryId) => {
      const resolved = await getEffectiveAgentResolver().resolve({
        activityType: 'merge_resolution',
        repositoryId,
      });
      return resolved?.assignment.agentId ?? null;
    },
    engine: () => ({
      ...specRunTools(),
      persister: getArtifactPersister(),
      comments: getStepCommentService(),
      audit: getAuditEmitter(),
    }),
    slotWaitMs: 0,
    newCopyId: () => 'copy-1',
    logger,
    ...over,
  });
}

// Resolves once `signal` is aborted.
function aborted(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal === undefined || signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => {
      resolve();
    });
  });
}

const WHY = ['Keeps both changes.', 'develop renamed it; this CR changed its value.'];

describe('ConflictProposer (merge-conflict-with-main 2.3)', () => {
  let harness: TestHarness;
  let opened: FeatureHeadlessRunInput[];
  beforeEach(() => {
    harness = buildTestApp();
    opened = [];
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('nothing queued: idle, nothing opened', async () => {
    expect(await proposer(runsWith(() => createNullHost('minimal'), opened)).runNext('api-1')).toBe(
      'idle',
    );
    expect(opened).toEqual([]);
  });

  it('keeps the change request’s limits when the repository’s live policy changes', async () => {
    const { crId } = await storedMergeConflict(harness);
    await getFrozenSettings().record(crId, { [HEADLESS_MAX_FOLLOW_UPS.key]: 2 });
    await getSettings().set(
      HEADLESS_MAX_FOLLOW_UPS.key,
      { level: 'repository', id: REPO },
      9,
      'operator',
    );
    expect(await proposer(runsWith(() => createNullHost('minimal'), opened)).runNext('api-1')).toBe(
      'proposed',
    );
    expect(opened[0]?.caps?.maxFollowUps).toBe(2);
  });

  it('the Null agent keeps this change request’s side of every conflict, stored and announced', async () => {
    const { crId, id } = await storedMergeConflict(harness);

    const outcome = await proposer(runsWith(() => createNullHost('minimal'), opened)).runNext(
      'api-1',
    );

    expect(outcome).toBe('proposed');
    const merge = await getBaseConflicts().get(id);
    expect(merge).toMatchObject({
      proposalState: 'proposed',
      leaseHolder: null,
      proposalError: null,
    });
    expect(merge?.proposedBy).toBe(TEST_IDS.nullAgentId);
    expect(merge?.items.map((i) => i.proposal)).toEqual([
      { choice: 'right', text: null, why: ["The Null agent keeps this change request's side."] },
      { choice: 'right', text: null, why: ["The Null agent keeps this change request's side."] },
    ]);
    expect(
      harness.store.publishedEvents.filter(
        (e) => e.type === 'cr.changed' && e.data['reason'] === 'base_conflict.proposed',
      ),
    ).toHaveLength(1);

    // How the run was opened: the merge conflict's own owner, the CR worktree, the agent
    // assigned to merge_resolution, an analysis lease and a look-only copy for a checked link.
    const [run] = opened;
    expect(run).toMatchObject({
      owner: { kind: 'feature', feature: 'merge-resolution', id },
      agentId: TEST_IDS.nullAgentId,
      workspace: {
        cwd: await getGitService().resolveWorktreePath(REPO, crId),
        readOnlyDirs: [],
      },
      correlationId: `merge-resolution:${id}`,
      nullScenario: 'minimal',
      subscription: { leaseKind: 'analysis', slotWaitMs: 0 },
    });
    expect(run?.subscription?.lookOnlyCopy).toBeDefined();
    expect(run?.signal).toBeInstanceOf(AbortSignal);
    expect(run?.prompt).toContain('### c1 — src/picker.ts, from line 1');
    expect(run?.prompt).toContain('### c2 — logo.png (whole file: binary; left or right only)');
    expect(run?.prompt).toContain('# Rename the picker');
    expect(run?.prompt).toContain('fix(web): the picker the other way');
    expect(run?.systemPrompt).toContain('submit_merge_resolution');
  });

  it('a model’s merged text is stored; a side keeps no text', async () => {
    const { id } = await storedMergeConflict(harness);
    const runs = runsWith(
      submitting({
        resolutions: [
          { conflictId: 'c1', choice: 'merged', text: 'export const picker = 4;\n', why: WHY },
          { conflictId: 'c2', choice: 'left', text: 'ignored', why: WHY },
        ],
      }),
      opened,
    );
    // A text beside a side on a whole-file conflict is refused; without it, it passes.
    expect(await proposer(runs).runNext('api-1')).toBe('failed');
    await getBaseConflicts().requeueProposal(id, null);
    const fixed = runsWith(
      submitting({
        resolutions: [
          { conflictId: 'c1', choice: 'merged', text: 'export const picker = 4;\n', why: WHY },
          { conflictId: 'c2', choice: 'left', why: WHY },
        ],
      }),
      opened,
    );

    expect(await proposer(fixed).runNext('api-1')).toBe('proposed');

    expect((await getBaseConflicts().get(id))?.items.map((i) => i.proposal)).toEqual([
      { choice: 'merged', text: 'export const picker = 4;\n', why: WHY },
      { choice: 'left', text: null, why: WHY },
    ]);
  });

  it('a run the gate refuses ends failed, saying why', async () => {
    const { id } = await storedMergeConflict(harness);
    const runs = runsWith(
      submitting({ resolutions: [{ conflictId: 'c1', choice: 'right', why: WHY }] }),
      opened,
    );

    expect(await proposer(runs).runNext('api-1')).toBe('failed');

    expect(await getBaseConflicts().get(id)).toMatchObject({
      proposalState: 'failed',
      leaseHolder: null,
    });
    expect((await getBaseConflicts().get(id))?.proposalError).toContain('not answered: c2');
  });

  it('a model that fails ends failed with its reason', async () => {
    const { id } = await storedMergeConflict(harness);
    const runs = runsWith(
      () => ({
        obtainSubmission: () => Promise.reject(new Error('the model ran out of turns')),
      }),
      opened,
    );

    expect(await proposer(runs).runNext('api-1')).toBe('failed');

    expect((await getBaseConflicts().get(id))?.proposalState).toBe('failed');
    expect((await getBaseConflicts().get(id))?.proposalError).toContain(
      'the model ran out of turns',
    );
  });

  it('every subscription slot busy: back in the queue for the next tick', async () => {
    const { id } = await storedMergeConflict(harness);
    const runs = runsWith(
      () => ({
        obtainSubmission: () => Promise.reject(new SubscriptionsUnavailableError('all_busy', [])),
      }),
      opened,
    );

    expect(await proposer(runs).runNext('api-1')).toBe('busy');

    expect(await getBaseConflicts().get(id)).toMatchObject({
      proposalState: 'queued',
      leaseHolder: null,
      leaseExpiresAt: null,
    });
  });

  it('another holder’s live lease is not taken; an expired one is', async () => {
    const { id } = await storedMergeConflict(harness);
    await getBaseConflicts().claimProposal('api-2', 60_000);
    const runs = runsWith(() => createNullHost('minimal'), opened);

    expect(await proposer(runs).runNext('api-1')).toBe('idle');
    expect((await getBaseConflicts().get(id))?.leaseHolder).toBe('api-2');

    // api-2 went away: its lease ran out.
    await getBaseConflicts().requeueProposal(id, 'api-2');
    await getBaseConflicts().claimProposal('api-2', -1);
    expect(await proposer(runs).runNext('api-1')).toBe('proposed');
  });

  it('a lease lost while the run ran stores nothing', async () => {
    const { id } = await storedMergeConflict(harness);
    const runs = runsWith(
      () => ({
        obtainSubmission: async ({ spec, gateContext }) => {
          // The lease went to api-2 while this run was still at it.
          await getBaseConflicts().requeueProposal(id, 'api-1');
          await getBaseConflicts().claimProposal('api-2', 60_000);
          return { payload: spec.contract.nullPayload('minimal', gateContext), degraded: false };
        },
      }),
      opened,
    );

    expect(await proposer(runs).runNext('api-1')).toBe('lost');

    const merge = await getBaseConflicts().get(id);
    expect(merge).toMatchObject({ proposalState: 'running', leaseHolder: 'api-2' });
    expect(merge?.items.every((i) => i.proposal === null)).toBe(true);
  });

  it('a superseded merge conflict is not proposed', async () => {
    const { crId } = await storedMergeConflict(harness);
    await getBaseConflicts().supersedeOpen(crId);

    expect(await proposer(runsWith(() => createNullHost('minimal'), opened)).runNext('api-1')).toBe(
      'idle',
    );
    expect(opened).toEqual([]);
  });

  it('an ended change request’s merge conflict is superseded, not proposed', async () => {
    const { crId, id } = await storedMergeConflict(harness);
    await setCrFixtureStatus(harness.store, crId, 'cancelled');

    expect(await proposer(runsWith(() => createNullHost('minimal'), opened)).runNext('api-1')).toBe(
      'superseded',
    );
    expect((await getBaseConflicts().get(id))?.status).toBe('superseded');
    expect(opened).toEqual([]);
  });

  it('waits for its change request to stop moving: proposed once it parks', async () => {
    const { crId, id } = await storedMergeConflict(harness);
    await setCrFixtureStatus(harness.store, crId, 'final_review');
    const runs = runsWith(() => createNullHost('minimal'), opened);

    expect(await proposer(runs).runNext('api-1')).toBe('idle');
    expect((await getBaseConflicts().get(id))?.proposalState).toBe('queued');

    await setCrFixtureStatus(harness.store, crId, 'blocked');
    expect(await proposer(runs).runNext('api-1')).toBe('proposed');
  });

  it('the lease is short — two minutes — unless the run renews it', () => {
    const p = new ConflictProposer({
      ...({} as ConstructorParameters<typeof ConflictProposer>[0]),
      runMs: 60_000,
    });
    expect(p.leaseMs).toBe(2 * 60_000);
  });

  it('a live run renews its lease while it holds it', async () => {
    const { id } = await storedMergeConflict(harness);
    const leases: number[] = [];
    const runs = runsWith(
      () => ({
        obtainSubmission: async ({ spec, gateContext }) => {
          leases.push((await getBaseConflicts().get(id))?.leaseExpiresAt?.getTime() ?? 0);
          await new Promise((r) => setTimeout(r, 60));
          leases.push((await getBaseConflicts().get(id))?.leaseExpiresAt?.getTime() ?? 0);
          return { payload: spec.contract.nullPayload('minimal', gateContext), degraded: false };
        },
      }),
      opened,
    );

    expect(await proposer(runs, { leaseMs: 5000, renewMs: 10 }).runNext('api-1')).toBe('proposed');

    const [claimed, renewed] = leases;
    expect(renewed).toBeGreaterThan(claimed ?? Number.POSITIVE_INFINITY);
  });

  it('a renewal refused stops the run: lost, nothing stored, the run’s signal aborted', async () => {
    const { id } = await storedMergeConflict(harness);
    const runs = runsWith(
      () => ({
        obtainSubmission: async () => {
          // Its lease ran out and api-2 took it while this run was still at it.
          await getBaseConflicts().requeueProposal(id, 'api-1');
          await getBaseConflicts().claimProposal('api-2', 60_000);
          await aborted(opened.at(-1)?.signal);
          throw new Error('the run was stopped');
        },
      }),
      opened,
    );

    expect(await proposer(runs, { renewMs: 10 }).runNext('api-1')).toBe('lost');

    expect(opened.at(-1)?.signal?.aborted).toBe(true);
    const merge = await getBaseConflicts().get(id);
    expect(merge).toMatchObject({ proposalState: 'running', leaseHolder: 'api-2' });
    expect(merge?.proposalError).toBeNull();
    expect(merge?.items.every((i) => i.proposal === null)).toBe(true);
  });
});
