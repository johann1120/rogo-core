import { renderSavedCompletion, savedCompletionOf } from '@rogo/api-schemas';
// The extra level uses the same engine and source declaration contract as production levels.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { completionSourceReceipt } from '../../../src/change-requests/core/doer-reviewer/completion-source-receipts.js';
import { DOCUMENT_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDoerDelivery,
  readReviewerVerdict,
  writeReviewerVerdict,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  buildSubmitTool,
  createEngine,
  createFinalizeHost,
  DraftState,
  type EngineRunContext,
  registerStructuredContract,
  resetStructuredContracts,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  type FixtureGateContext,
  type FixturePayload,
  fixtureDoerAdapter,
  fixtureDoerContract,
  fixtureDoerOutput,
  fixturePayloadSchema,
} from '../../_helpers/fixture-level/doer.js';
import { fixtureLevel } from '../../_helpers/fixture-level/level.js';
import { FIXTURE_REGISTRY } from '../../_helpers/fixture-level/registry.js';
import { fixtureReviewerAdapter } from '../../_helpers/fixture-level/reviewer.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const PAYLOAD: FixturePayload = {
  items: [{ id: 'i1', text: 'Inspect the requested wording', traces: 'P1' }],
};
const CONTRACT: StructuredContract<FixturePayload, FixtureGateContext> = {
  id: 'fixture@1',
  activityType: fixtureLevel.doer,
  serverName: 'rogo_fixture',
  submitTool: 'submit_fixture',
  schema: fixturePayloadSchema,
  buildTools: (input) => {
    const state = new DraftState<FixturePayload>('fixture@1');
    return {
      state,
      sessionTools: {
        serverName: 'rogo_fixture',
        tools: [
          buildSubmitTool({
            contract: { schema: fixturePayloadSchema, submitTool: 'submit_fixture' },
            description: 'Submit the fixture delivery.',
            inputSchemaShape: fixturePayloadSchema.shape,
            activityRecordId: input.activityRecordId,
            persister: input.persister,
            state,
          }),
        ],
      },
    };
  },
  buildGateContext: (input) =>
    Promise.resolve({
      parentIds: ['P1'],
      ...(input.reviewProtocol === undefined ? {} : { reviewProtocol: input.reviewProtocol }),
    }),
  gate: (payload, ctx) => fixtureDoerContract.gate(payload, ctx),
  reviewProtocol: fixtureDoerAdapter,
  recordedCompletion: {
    levelId: fixtureLevel.id,
    revision: DOCUMENT_COMPLETION.revision,
    checks: FIXTURE_REGISTRY.checksOf(fixtureLevel.id),
  },
  render: () => [],
  scenarios: ['minimal'],
  nullPayload: () => PAYLOAD,
  toOutput: fixtureDoerOutput,
  allowedTools: [],
  disallowedTools: [],
};

let memory: ReturnType<typeof createInMemoryStore>;
let persister: FakeArtifactPersister;
beforeEach(() => {
  memory = createInMemoryStore();
  persister = new FakeArtifactPersister(memory);
  registerStructuredContract(CONTRACT);
  registerDecisionMemory(new FakeDecisionMemory());
  registerPriorOutputReader(new FakePriorOutputReader(memory));
  const at = new Date('2026-11-13T17:00:00Z');
  memory.changeRequests.set('fixture-cr', { id: 'fixture-cr', title: 'Inspect wording' } as never);
  memory.activityRecords.set('fixture-record', {
    id: 'fixture-record',
    changeRequestId: 'fixture-cr',
    phaseId: null,
    activityType: fixtureLevel.doer,
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {
      stepKey: 'fixture-work/cycle-1',
      completionInput: { level: fixtureLevel.id, aggregate: false },
      upstream: [],
      completionGeneration: 0,
      completionPolicy: DOCUMENT_COMPLETION,
    },
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: null,
    createdAt: at,
    updatedAt: at,
  });
});
afterEach(() => {
  resetStructuredContracts();
  resetDecisionMemory();
  resetPriorOutputReader();
});

function context(): EngineRunContext {
  return {
    activityRecordId: 'fixture-record',
    changeRequestId: 'fixture-cr',
    phaseId: null,
    planPhaseId: null,
    activityType: fixtureLevel.doer,
    crNumber: 1,
    crSlug: 'fixture',
    crTitle: 'Inspect wording',
    worktreePath: '/fixture-completion',
    crDocsDir: '/fixture-completion/_rogo/change-requests/CR-1-fixture',
    stepKey: 'fixture-work/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-11-13',
    agentId: null,
    generation: 0,
    upstream: [],
    completionInput: { level: fixtureLevel.id, aggregate: false },
    completionPolicy: DOCUMENT_COMPLETION,
  };
}

async function run(payload = PAYLOAD, contract = CONTRACT) {
  return createEngine({
    persister,
    comments: new TestStepComments(memory),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(memory),
      definitionOf: () => Promise.resolve(null),
    },
  }).runActivity({ contract, activityRole: 'designer' }, createFinalizeHost(payload), context());
}

const reviewSchema = z.object({
  verdict: z.enum(['approve', 'revise']),
  comments: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        target: z.string(),
        blocking: z.boolean(),
      }),
    )
    .default([]),
});
type Review = z.infer<typeof reviewSchema>;
function reviewerContract(
  mode: 'advisory' | 'blocking',
): StructuredContract<Review, FixtureGateContext> {
  return {
    id: 'fixture-review@1',
    activityType: 'fixture_review_l2',
    serverName: 'rogo_fixture_review',
    submitTool: 'submit_fixture_review',
    schema: reviewSchema,
    buildTools: (input) => {
      const state = new DraftState<Review>('fixture-review@1');
      return {
        state,
        sessionTools: {
          serverName: 'rogo_fixture_review',
          tools: [
            buildSubmitTool({
              contract: { schema: reviewSchema, submitTool: 'submit_fixture_review' },
              description: 'Submit the fixture review.',
              inputSchemaShape: reviewSchema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
      };
    },
    buildGateContext: (input) =>
      Promise.resolve({
        parentIds: ['P1'],
        ...(input.reviewProtocol === undefined ? {} : { reviewProtocol: input.reviewProtocol }),
      }),
    reviewProtocol: fixtureReviewerAdapter,
    gate: () => null,
    recordedCompletion: {
      levelId: fixtureLevel.id,
      revision: DOCUMENT_COMPLETION.revision,
      checks: FIXTURE_REGISTRY.checksOf(fixtureLevel.id).map((check) => ({ ...check, mode })),
      approves: (payload) => payload.verdict === 'approve',
    },
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'approve', comments: [] }),
    toOutput: (payload) =>
      writeReviewerVerdict(
        deliveryContract({
          contractId: 'fixture-review@1',
          side: 'reviewer',
          levelId: fixtureLevel.id,
          payloadSchema: reviewSchema,
        }),
        {
          summary: 'Fixture review',
          payload,
          decision: payload.verdict === 'approve' ? 'approved' : 'rejected',
          comments: '',
          forWorkflow: {},
        },
        { identity: {} },
      ),
    allowedTools: [],
    disallowedTools: [],
  };
}

function reviewContext(
  over: { missingProducer?: boolean; revision?: string } = {},
): EngineRunContext {
  const source = memory.activityRecords.get('fixture-record');
  if (source === undefined) throw new Error('fixture source missing');
  memory.activityRecords.set(source.id, {
    ...source,
    status: 'success',
    completedAt: new Date('2026-11-13T17:00:01Z'),
  });
  const run: EngineRunContext = {
    ...context(),
    activityRecordId: 'fixture-review',
    activityType: 'fixture_review_l2',
    stepKey: 'fixture-review/cycle-1',
    ...(over.missingProducer === true
      ? {}
      : { reviewed: { level: fixtureLevel.id, recordId: source.id } }),
    upstream: [],
    completionPolicy: {
      ...DOCUMENT_COMPLETION,
      revision: over.revision ?? DOCUMENT_COMPLETION.revision,
    },
  };
  memory.activityRecords.set(run.activityRecordId, {
    ...source,
    id: run.activityRecordId,
    activityType: run.activityType,
    outputData: null,
    inputData: {
      stepKey: run.stepKey,
      reviewed: run.reviewed,
      upstream: run.upstream,
      completionInput: run.completionInput,
      completionGeneration: run.generation,
      completionPolicy: run.completionPolicy,
    },
  });
  return run;
}
async function review(
  contract: StructuredContract<Review, FixtureGateContext>,
  run: EngineRunContext,
  verdict: Review['verdict'],
) {
  return createEngine({
    persister,
    comments: new TestStepComments(memory),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(memory),
      definitionOf: () => Promise.resolve(null),
    },
  }).runActivity(
    { contract, activityRole: 'reviewer' },
    createFinalizeHost({ verdict, comments: [] }),
    run,
  );
}

describe('completion source extension through the real engine', () => {
  it('renders the final single saved assessment before writing and preserves it when paths are added', async () => {
    const rendered: string[] = [];
    const result = await run(PAYLOAD, {
      ...CONTRACT,
      render: (_payload, ctx) => {
        const text = ctx.completion === undefined ? '' : renderSavedCompletion(ctx.completion);
        rendered.push(text);
        return [
          {
            relativePath: '_rogo/change-requests/CR-1-fixture/review.md',
            content: text,
            artifactType: 'document',
          },
        ];
      },
    });
    expect(result.delivered).toBe(true);
    if (!result.delivered) throw new Error('fixture was not delivered');
    const view = savedCompletionOf(result.output);
    expect(view.state).toBe('saved');
    expect(view.assessments).toHaveLength(1);
    expect(rendered).toEqual([renderSavedCompletion(view)]);
    expect(rendered[0]).toContain('Completion eligible for submission');
    expect(persister.writtenArtifacts[0]?.artifact.content).toBe(renderSavedCompletion(view));
    expect(readDoerDelivery(result.output).delivered.documents).toContain(
      '_rogo/change-requests/CR-1-fixture/review.md',
    );
  });

  it('records the fixture level inspection without inventing execution or plan requirements', async () => {
    const result = await run();
    expect(result.delivered).toBe(true);
    const saved = readDoerDelivery(memory.activityRecords.get('fixture-record')?.outputData);
    expect(saved.identity).toMatchObject({ recordId: 'fixture-record', levelId: fixtureLevel.id });
    expect(saved.checks.map((check) => check.checkId)).toEqual(
      FIXTURE_REGISTRY.checksOf(fixtureLevel.id).map((check) => check.id),
    );
    const receipt = completionSourceReceipt(
      memory.activityRecords.get('fixture-record')?.outputData,
      'obligation',
    );
    expect(receipt).toMatchObject({
      transition: 'record_submission',
      eligible: true,
      binding: { generation: 0 },
    });
    expect(receipt?.conditions?.every((condition) => condition.source.kind === 'obligation')).toBe(
      true,
    );
    expect(saved.payload).toEqual(PAYLOAD);
  });
  it('keeps a new advisory source reviewable without turning its failed trace into mandatory scope', async () => {
    const payload = {
      items: PAYLOAD.items.map((item) => ({ ...item, traces: 'unrecognized-parent' })),
    };
    expect((await run(payload)).delivered).toBe(true);
    const saved = readDoerDelivery(memory.activityRecords.get('fixture-record')?.outputData);
    expect(saved.checks).toMatchObject([
      { checkId: 'fixture.trace', mode: 'advisory', items: [{ outcome: 'flagged' }] },
    ]);
    const receipt = completionSourceReceipt(
      memory.activityRecords.get('fixture-record')?.outputData,
      'obligation',
    );
    expect(receipt).toMatchObject({
      eligible: true,
      unresolved: [],
      advisory: [{ owner: { level: fixtureLevel.id, recordId: 'fixture-record' } }],
    });
    expect(receipt?.evidence).toEqual(
      expect.arrayContaining([expect.objectContaining({ state: 'failed' })]),
    );
    expect(saved.payload).toEqual(payload);
  });
  it('a declared mandatory fixture source refuses approve and retains an honest system-reason revise without a ledger', async () => {
    const payload = { items: PAYLOAD.items.map((item) => ({ ...item, traces: 'missing-parent' })) };
    expect((await run(payload)).delivered).toBe(true);
    const contract = reviewerContract('blocking');
    registerStructuredContract(contract);
    const at = reviewContext();
    const prepared = await createEngine({
      inspection: true,
      persister,
      comments: new TestStepComments(memory),
      audit: new FakeAuditEmitter(),
      reviewProtocol: {
        history: new FakeActivityRecordRepository(memory),
        definitionOf: () => Promise.resolve(null),
      },
    }).prepare({ contract, activityRole: 'reviewer' }, createFinalizeHost(null), at);
    expect(prepared.outputSchema).toContain('## Prepared completion');
    expect(prepared.outputSchema).toContain('Completion blocked for delivery approval.');
    expect(prepared.outputSchema).toContain('does not require an invented domain finding');
    const denied = await review(contract, at, 'approve');
    expect(denied).toMatchObject({ delivered: false, reason: 'invalid' });
    expect(denied.delivered ? '' : denied.message).toContain(
      'unresolved mandatory completion conditions',
    );
    const revised = await review(contract, at, 'revise');
    if (!revised.delivered) throw new Error(revised.message);
    const saved = readReviewerVerdict(revised.output);
    expect(saved.payload).toMatchObject({ verdict: 'revise', comments: [] });
    expect(saved.completion?.assessments).toEqual(
      expect.arrayContaining([expect.objectContaining({ eligible: false })]),
    );
    expect(saved.failedList).toMatchObject([
      {
        source: 'verifier',
        files: [],
        completion: { action: { owner: { level: fixtureLevel.id, recordId: 'fixture-record' } } },
      },
    ]);
    expect(
      readDoerDelivery(memory.activityRecords.get('fixture-record')?.outputData).payload,
    ).toEqual(payload);
  });
  it('the same fixture reviewer may approve advisory findings without making them mandatory', async () => {
    expect(
      (await run({ items: PAYLOAD.items.map((item) => ({ ...item, traces: 'missing-parent' })) }))
        .delivered,
    ).toBe(true);
    const contract = reviewerContract('advisory');
    registerStructuredContract(contract);
    const outcome = await review(contract, reviewContext(), 'approve');
    expect(outcome.delivered).toBe(true);
  });
  it('a modern reviewer cannot approve without its exact accepted producer input', async () => {
    expect((await run()).delivered).toBe(true);
    const contract = reviewerContract('advisory');
    registerStructuredContract(contract);
    await expect(
      review(contract, reviewContext({ missingProducer: true }), 'approve'),
    ).rejects.toThrow(/accepted.*delivery|producer|input/i);
  });
  it('an unsupported frozen policy revision revalidates ownership instead of applying the live declaration', async () => {
    expect((await run()).delivered).toBe(true);
    const contract = reviewerContract('advisory');
    registerStructuredContract(contract);
    await expect(
      review(contract, reviewContext({ revision: 'another-policy' }), 'approve'),
    ).rejects.toThrow(/revision|policy/i);
  });
});
