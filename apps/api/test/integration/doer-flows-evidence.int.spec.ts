import { afterEach, describe, expect, it, vi } from 'vitest';

import { reviewEvidenceStoreFor } from '../../src/change-requests/core/doer-flows/doer-review-and-do/evidence-store.js';
import { sessionPurposeOf } from '../../src/change-requests/core/domain/snapshot.js';
import {
  reviewEvidenceSummaryOf,
  reviewTurnField,
} from '../../src/change-requests/core/domain/snapshot-review-turn.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { reviewPinsFor } from '../../src/change-requests/core/scope/review-repositories.js';
import { isReviewRevision } from '../../src/change-requests/core/structured-contract/review-revision.js';
import type { EvidenceAssignment } from '../../src/change-requests/infrastructure/agents/execution/review-experiment.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import {
  FlowWorld,
  type ModelCall,
  PRODUCER,
  type Script,
  SUBMIT_REVIEW,
} from '../_helpers/doer-flow-executor.js';

type Json = Record<string, unknown>;

const CORRECTED = 'The parser trims its input before it validates.';
const TREE = { head: 'head-1', tree: 'tree-1' };

let world: FlowWorld;

afterEach(() => {
  vi.restoreAllMocks();
  world.close();
});

async function call(run: Parameters<Script>[0], tool: string, input: Json): Promise<unknown> {
  const answered = await run.invokeTool(tool, input);
  if (answered.outcome !== 'result') throw new Error(`${tool} refused: ${answered.message}`);
  return answered.value;
}

const approve: Script = async (run) => {
  await call(run, SUBMIT_REVIEW, { approval: {} });
};

const revise: Script = async (run) => {
  await call(run, SUBMIT_REVIEW, { revision: { ...world.designPayload(), summary: [CORRECTED] } });
};

async function open(assigned: EvidenceAssignment): Promise<void> {
  world = await FlowWorld.open({ evidence: assigned });
  vi.spyOn(getGitService(), 'snapshotWorktree').mockResolvedValue({ ...TREE, index: TREE.tree });
}

async function currentSource() {
  const cr = await getChangeRequestService().findById(world.crId);
  if (cr === null) throw new Error('the change request is seeded');
  return { ...TREE, pins: await reviewPinsFor(cr) };
}

async function hold(body: Json | null): Promise<void> {
  const store = await reviewEvidenceStoreFor(world.crId);
  const claim = await store.claim(world.designId, 'an-earlier-attempt');
  if (claim === null) throw new Error('the claim is free');
  if (body !== null) await store.save(world.designId, claim, body);
}

function probe(source: Json): Json {
  return {
    state: 'observed',
    deliveryId: world.designId,
    source,
    summary:
      'The draft says the parser rejects padded input. A temporary spec passed showing it accepts padded input.',
    agentSessionId: null,
    calls: [
      {
        callId: 'call-1',
        input: { specPath: 'test/parser.probe.spec.ts', edits: [] },
        result: { snapshot: TREE, exitCode: 0, output: '1 passed' },
      },
    ],
  };
}

function reviewerSaw(model: ModelCall | undefined): string {
  return model?.context.reviewExperiment ?? '';
}

function evidenceSessions() {
  return [...world.store.agentSessions.values()].filter(
    (session) => sessionPurposeOf(session.metadata) !== null,
  );
}

describe('review and fix with the independent evidence session', () => {
  it('off: no check is claimed, no verifier is asked for and the reviewer is told nothing', async () => {
    world = await FlowWorld.open();
    world.scripts.push(approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    const [first] = world.gateAttempts();
    expect(reviewerSaw(world.modelCalls[0])).toBe('');
    expect(reviewEvidenceSummaryOf(first?.inputData)).toBeNull();
    expect(await (await reviewEvidenceStoreFor(world.crId)).held(world.designId)).toEqual({
      claimed: false,
      evidenceId: null,
      body: null,
    });
    expect(evidenceSessions()).toEqual([]);
  });

  it('on, a passing probe that contradicts the draft: the first reviewer is shown it and corrects the design, and the fresh reviewer judges that exact delivery with no second check', async () => {
    const assigned = vi.fn<EvidenceAssignment>(() => Promise.resolve(null));
    await open(assigned);
    await hold(probe(await currentSource()));
    world.scripts.push(revise, approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    const [first, publish, second] = world.gateAttempts();
    if (first === undefined || publish === undefined || second === undefined)
      throw new Error('three attempts are expected');
    expect(reviewerSaw(world.modelCalls[0])).toContain('it accepts padded input');
    expect(reviewerSaw(world.modelCalls[0])).toContain('A passing test can still show a defect');
    expect(reviewerSaw(world.modelCalls[0])).toContain('test/parser.probe.spec.ts');
    expect(isReviewRevision(first.outputData)).toBe(true);
    expect(publish.activityType).toBe(PRODUCER);
    expect((second.inputData?.['reviewed'] as Json | undefined)?.['recordId']).toBe(publish.id);
    expect(reviewerSaw(world.modelCalls[1])).toBe('');
    expect(reviewEvidenceSummaryOf(second.inputData)).toBeNull();
    expect(assigned).not.toHaveBeenCalled();

    const summary = reviewEvidenceSummaryOf(first.inputData);
    expect(summary).toMatchObject({
      state: 'observed',
      deliveryId: world.designId,
      experiments: 1,
      source: TREE,
    });
    expect(JSON.stringify(first.inputData?.['reviewEvidence'])).not.toContain('1 passed');
    expect(
      reviewTurnField(
        { status: first.status, inputData: first.inputData, outputData: first.outputData },
        () => null,
      ).reviewTurn,
    ).toMatchObject({
      role: 'review',
      turn: 1,
      outcome: 'revised',
      evidence: { state: 'observed' },
    });
  });

  it('on, interrupted before it saved anything: the reviewer is told no observation exists and the check is not paid for again', async () => {
    const assigned = vi.fn<EvidenceAssignment>(() => Promise.resolve(null));
    await open(assigned);
    await hold(null);
    world.scripts.push(approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    const [first] = world.gateAttempts();
    expect(reviewerSaw(world.modelCalls[0])).toContain('The independent check was interrupted');
    expect(reviewEvidenceSummaryOf(first?.inputData)).toMatchObject({
      state: 'interrupted',
      experiments: 0,
      evidenceId: null,
    });
    expect(assigned).not.toHaveBeenCalled();
    expect(evidenceSessions()).toEqual([]);
  });

  it('on, the source moved since the check: its observations are withheld as stale', async () => {
    const assigned = vi.fn<EvidenceAssignment>(() => Promise.resolve(null));
    await open(assigned);
    await hold(probe({ ...(await currentSource()), tree: 'an-older-tree' }));
    world.scripts.push(approve);

    await world.gate();

    const [first] = world.gateAttempts();
    expect(reviewerSaw(world.modelCalls[0])).toContain('Previous observations are stale');
    expect(reviewerSaw(world.modelCalls[0])).not.toContain('it accepts padded input');
    expect(reviewEvidenceSummaryOf(first?.inputData)).toMatchObject({ state: 'stale' });
  });

  it('on, no verifier assigned: the check is claimed once, reported unavailable and the review still decides', async () => {
    const assigned = vi.fn<EvidenceAssignment>(() => Promise.resolve(null));
    await open(assigned);
    world.scripts.push(approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    const [first, ...rest] = world.gateAttempts();
    expect(rest).toEqual([]);
    expect(assigned).toHaveBeenCalledTimes(1);
    expect(assigned).toHaveBeenCalledWith(expect.objectContaining({ changeRequestId: world.crId }));
    expect(reviewerSaw(world.modelCalls[0])).toContain('The independent check is unavailable');
    expect(reviewEvidenceSummaryOf(first?.inputData)).toMatchObject({
      state: 'unavailable',
      summary: 'No verifier is assigned.',
    });
    const held = await (await reviewEvidenceStoreFor(world.crId)).held(world.designId);
    expect(held.claimed).toBe(true);
    expect(evidenceSessions()).toEqual([]);
  });
});
