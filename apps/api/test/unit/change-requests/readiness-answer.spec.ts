// A readiness answer in place of a whole resubmit (model-step-tools 3.4): bound to the accepted
// payload's digest and the tree it was accepted on, put through the submit itself when both hold,
// refused once either changed — and the turn's questions come back with a dry run.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  buildSubmitTool,
  composeContractSession,
  DraftState,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { withReadinessBinding } from '../../../src/change-requests/core/structured-contract/readiness.js';
import { diagnoseSubmission } from '../../../src/change-requests/core/structured-contract/submission-diagnostic.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const schema = z.object({
  note: z.string(),
  readyCheck: z.array(z.record(z.string(), z.unknown())).optional(),
});
type Payload = z.infer<typeof schema>;
const CTX = {
  callId: 'c',
  emitEvent: () => {
    /* no viewer */
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
} as SessionToolContext;

function contract(): StructuredContract<Payload, Record<string, never>> {
  return {
    id: 'ready@1',
    activityType: 'ready',
    serverName: 'ready',
    submitTool: 'submit_ready',
    schema,
    buildGateContext: () => Promise.resolve({}),
    gate: (payload) => (payload.note === 'bad' ? 'The note is bad.' : null),
    buildTools: (input) => {
      const state = new DraftState<Payload>('ready@1');
      return {
        state,
        sessionTools: {
          serverName: 'ready',
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: 'submit_ready' },
              description: 'Submit.',
              inputSchemaShape: schema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
      };
    },
    toOutput: (payload) => ({
      shape: 'structured',
      summary: 'Ready.',
      contractId: 'ready@1',
      payload,
      documents: [],
    }),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ note: 'fine' }),
    allowedTools: [],
    disallowedTools: [],
  };
}

function world() {
  const store = createInMemoryStore();
  const now = new Date();
  store.activityRecords.set('record', {
    id: 'record',
    changeRequestId: 'cr',
    phaseId: null,
    activityType: 'ready',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {},
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  const composed = composeContractSession({
    contract: contract(),
    activityRecordId: 'record',
    worktreePath: '/w',
    crDocsDir: '/w/_rogo/change-requests/CR-1-x',
    changeRequestId: 'cr',
    phaseId: null,
    planPhaseId: null,
    priorOutputs: {},
    gateContext: {},
    persister: new FakeArtifactPersister(store),
    renderContext: { crNumber: 1, crSlug: 'x', crTitle: 'X', degraded: false, today: '' },
  });
  const tree = { now: 'tree-1' };
  const bound = withReadinessBinding(composed, 'submit_ready', () => Promise.resolve(tree.now));
  const submit = bound.session.sessionTools.tools.find((t) => t.name === 'submit_ready');
  if (submit === undefined) throw new Error('no submit');
  return { bound, submit, tree, state: bound.session.state };
}

const READY = [{ ref: 'note', outcome: 'confirmed', proof: 'note: fine' }];

describe('a readiness answer', () => {
  it('is refused before any submit was accepted', async () => {
    const { bound } = world();
    await expect(bound.answer({ acceptedDigest: 'x', readyCheck: READY }, CTX)).rejects.toThrow(
      /nothing a readiness answer can answer/u,
    );
  });

  it('is taken in place of a whole resubmit while the payload and the tree are unchanged', async () => {
    const { bound, submit, state } = world();
    await submit.handler({ note: 'fine' }, CTX);
    const digest = payloadDigest(state.submitted());
    await bound.answer({ acceptedDigest: digest, readyCheck: READY }, CTX);
    expect(state.submitted()).toEqual({ note: 'fine', readyCheck: READY });
  });

  it('is refused naming the accepted digest when it answers another submit', async () => {
    const { bound, submit } = world();
    await submit.handler({ note: 'fine' }, CTX);
    await expect(bound.answer({ acceptedDigest: 'stale', readyCheck: READY }, CTX)).rejects.toThrow(
      /is not the accepted submit_ready/u,
    );
  });

  it('is refused once the work changed: the whole payload is revalidated instead', async () => {
    const { bound, submit, tree, state } = world();
    await submit.handler({ note: 'fine' }, CTX);
    const digest = payloadDigest(state.submitted());
    tree.now = 'tree-2';
    await expect(bound.answer({ acceptedDigest: digest, readyCheck: READY }, CTX)).rejects.toThrow(
      /The work changed/u,
    );
    // A whole resubmit is judged by the gate as ever, and binds again.
    await submit.handler({ note: 'fine', readyCheck: READY }, CTX);
    await expect(
      bound.answer({ acceptedDigest: payloadDigest(state.submitted()), readyCheck: READY }, CTX),
    ).resolves.toBeDefined();
  });
});

describe('the dry run returns the turn’s questions', () => {
  it('for an accepted candidate, from the turn the host would ask', async () => {
    const answer = await diagnoseSubmission({
      contract: contract(),
      gateContext: {},
      candidate: { note: 'fine' },
      readyQuestions: (payload) => `Are you ready on ${payload.note}?`,
    });
    expect(answer).toMatchObject({ kind: 'accepted', readyForReview: 'Are you ready on fine?' });
  });
});
