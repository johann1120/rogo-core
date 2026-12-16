import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { activityOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  buildSubmitTool,
  createEngine,
  createFinalizeHost,
  DraftState,
  evaluateSubmission,
  gateSubmit,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const schema = z.object({ citations: z.array(z.string()), deferredSpecs: z.array(z.string()) });
type Payload = z.infer<typeof schema>;
interface Facts {
  checked?: string[] | null;
}
const accepted = { citations: ['src/a.ts:1'], deferredSpecs: ['test/a.spec.ts'] };
const bad = { citations: ['src/missing.ts:1'], deferredSpecs: ['test/missing.spec.ts'] };
const CONTEXT: SessionToolContext = {
  callId: 'try',
  emitEvent: () => {
    /* This fixture has no event stream. */
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
};

function contract(): StructuredContract<Payload, Facts> {
  return {
    id: 'parity@1',
    activityType: 'parity',
    serverName: 'parity',
    submitTool: 'submit_parity',
    schema,
    buildGateContext: () => Promise.resolve({}),
    prepareGate: (payload, ctx) =>
      Promise.resolve({ ...ctx, checked: [...payload.citations, ...payload.deferredSpecs] }),
    gate: (_payload, ctx) =>
      ctx.checked?.some((entry) => entry.includes('missing'))
        ? 'Missing candidate evidence.'
        : null,
    gateFindings: (_payload, ctx) =>
      ctx.checked?.some((entry) => entry.includes('missing'))
        ? [{ code: 'missing_evidence', reason: 'Missing candidate evidence.' }]
        : [],
    buildTools: (input) => {
      const state = new DraftState<Payload>('parity@1');
      return {
        state,
        sessionTools: {
          serverName: 'parity',
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: 'submit_parity' },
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
      summary: 'A checked candidate.',
      contractId: 'parity@1',
      payload,
      documents: [],
    }),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => accepted,
    allowedTools: [],
    disallowedTools: [],
  };
}

describe('one evaluation sequence for live submit, finalize and try-submit', () => {
  it('refreshes candidate-dependent facts after normalization changes a citation or deferred spec', async () => {
    const c = contract();
    c.normalise = (raw) => ({
      ...raw,
      citations: ['src/missing.ts:1'],
      deferredSpecs: ['test/missing.spec.ts'],
    });
    const verdict = await evaluateSubmission(c, {}, accepted);
    expect(verdict.kind).toBe('gate');
    if (verdict.kind !== 'gate') throw new Error('expected refusal');
    expect(verdict.context.checked).toEqual([...bad.citations, ...bad.deferredSpecs]);
    expect(verdict.refusal.codes).toEqual(['missing_evidence']);
  });

  for (const candidate of [bad, accepted]) {
    it(`candidate-dependent citations and deferred specs: ${candidate === bad ? 'refused' : 'accepted'}`, async () => {
      const c = contract();
      const dry = await evaluateSubmission(c, {}, candidate);
      const live = gateSubmit(
        {
          name: c.submitTool,
          description: '',
          inputSchema: {},
          handler: () => Promise.resolve('accepted'),
        },
        c,
        {},
        () => Promise.resolve(),
      );
      await (dry.kind === 'accepted'
        ? expect(live.handler(candidate, CONTEXT)).resolves.toBe('accepted')
        : expect(live.handler(candidate, CONTEXT)).rejects.toThrow('Missing candidate evidence.'));
      const memory = createInMemoryStore();
      const now = new Date();
      memory.activityRecords.set('record', {
        id: 'record',
        changeRequestId: 'cr',
        phaseId: null,
        activityType: 'parity',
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
      const outcome = await createEngine({
        persister: new FakeArtifactPersister(memory),
        audit: new FakeAuditEmitter(),
        comments: new TestStepComments(memory),
      }).runActivity({ contract: c, activityRole: 'designer' }, createFinalizeHost(candidate), {
        owner: activityOwner('record', 'cr'),
        activityRecordId: 'record',
        changeRequestId: 'cr',
        phaseId: null,
        planPhaseId: null,
        activityType: 'parity',
        crNumber: 1,
        crSlug: 'parity',
        crTitle: 'Parity',
        worktreePath: '/unavailable-parity-worktree',
        crDocsDir: '/unavailable-parity-worktree/_rogo/change-requests/CR-1-parity',
        stepKey: 'parity/cycle-1',
        priorOutputs: {},
        stepParameters: {},
        documents: null,
        today: '2026-11-11',
        agentId: null,
      });
      expect(outcome.delivered).toBe(dry.kind === 'accepted');
      if (dry.kind === 'accepted')
        expect(dry.context.checked).toEqual([...candidate.citations, ...candidate.deferredSpecs]);
      else expect(dry.kind).toBe('gate');
    });
  }
});
