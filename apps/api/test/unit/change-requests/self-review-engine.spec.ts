import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  unreportedWorkMessage,
  withWorkBinding,
} from '../../../src/change-requests/core/structured-contract/completion/self-review.js';
import type {
  ActivityHost,
  EngineRunContext,
  ObtainInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  DraftState,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { emptyValidationRecord } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const schema = z.object({ note: z.string().min(1) });
type Payload = z.infer<typeof schema>;

const SERVER = 'rogo_self_review_test';
const SUBMIT = 'submit_self_review_test';
const CONTRACT_ID = 'self_review_test@1';
const RECORD = 'record-1';
const FIRST: Payload = { note: 'first report' };
const SECOND: Payload = { note: 'report after the second look' };

function contract(
  over: Partial<StructuredContract<Payload, object>> = {},
): StructuredContract<Payload, object> {
  return {
    id: CONTRACT_ID,
    activityType: 'self_review_test',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema,
    buildTools: (input) => {
      const state = new DraftState<Payload>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: SUBMIT },
              description: 'Submit.',
              inputSchemaShape: schema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve({}),
    gate: (payload) => (payload.note === 'refused' ? 'the note is refused' : null),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => FIRST,
    toOutput: (payload) => ({
      shape: 'structured',
      summary: payload.note,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT)],
    disallowedTools: [],
    selfReview: { ask: 'Look at your work once more.' },
    ...over,
  };
}

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let tree: string | null;

function seedRecord(outputData: Record<string, unknown> | null = null): void {
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'self_review_test',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

function context(): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'self_review_test',
    crNumber: 7,
    crSlug: 'engine',
    crTitle: 'Engine',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-engine',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-12-23',
    agentId: 'agent-1',
  };
}

function engine() {
  return createEngine({
    persister,
    comments: new TestStepComments(store),
    audit: new FakeAuditEmitter(),
    workTree: { treeOf: () => Promise.resolve(tree) },
  });
}

function persisted(): Record<string, unknown> {
  const row = store.activityRecords.get(RECORD);
  if (row?.outputData === null || row?.outputData === undefined) throw new Error('no outputData');
  return row.outputData;
}

function boundDraft(payload: Payload, boundTree: string | null): Record<string, unknown> {
  const draft = new DraftState<Payload>(CONTRACT_ID);
  draft.recordSubmission(payload);
  draft.recordValidationRecord(
    withWorkBinding(
      emptyValidationRecord(RECORD),
      { digest: payloadDigest(payload), tree: boundTree },
      '2026-12-23T00:00:00.000Z',
    ),
  );
  return draft.draftPatch();
}

async function submit(input: ObtainInput, payload: unknown): Promise<void> {
  const tool = input.session.sessionTools.tools.find((candidate) => candidate.name === SUBMIT);
  if (tool === undefined) throw new Error('no submit tool');
  await tool.handler(
    payload as Record<string, unknown>,
    {
      callId: 'call-1',
      emitEvent: vi.fn(),
    } as unknown as SessionToolContext,
  );
}

function hostThat(act: (input: ObtainInput) => Promise<void>): ActivityHost & { asked: number } {
  const host = {
    asked: 0,
    obtainSubmission: async (input: ObtainInput) => {
      host.asked += 1;
      await act(input);
      return { payload: undefined, degraded: false };
    },
  };
  return host;
}

const spec = (over: Partial<StructuredContract<Payload, object>> = {}) => ({
  contract: contract(over),
  activityRole: 'developer',
});

beforeEach(() => {
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  registerDecisionMemory(new FakeDecisionMemory());
  registerPriorOutputReader(new FakePriorOutputReader());
  tree = 'tree-a';
  seedRecord();
});

afterEach(() => {
  resetDecisionMemory();
  resetPriorOutputReader();
});

describe('a self-reviewing run binds its accepted report to the work', () => {
  it('keeps the accepted payload digest and the tree on the draft', async () => {
    const host = hostThat((input) => submit(input, FIRST));
    const outcome = await engine().runActivity(spec(), host, context());
    expect(outcome.delivered).toBe(true);
    expect(persisted()['validationRecord']).toMatchObject({
      selfReview: { acceptedDigest: payloadDigest(FIRST), tree: 'tree-a' },
    });
  });

  it('binds the replacement, not the first report, once a second submit is accepted', async () => {
    const host = hostThat(async (input) => {
      await submit(input, FIRST);
      tree = 'tree-b';
      await submit(input, SECOND);
    });
    const outcome = await engine().runActivity(spec(), host, context());
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output.payload).toEqual(SECOND);
    expect(persisted()['validationRecord']).toMatchObject({
      selfReview: { acceptedDigest: payloadDigest(SECOND), tree: 'tree-b' },
    });
  });

  it('writes no binding for a contract that declares no self-review', async () => {
    const host = hostThat((input) => submit(input, FIRST));
    const withoutReview = contract();
    delete withoutReview.selfReview;
    const outcome = await engine().runActivity(
      { ...spec(), contract: withoutReview },
      host,
      context(),
    );
    expect(outcome.delivered).toBe(true);
    expect(persisted()).not.toHaveProperty('validationRecord.selfReview');
  });
});

describe('a run is handed over only on the tree its accepted report describes', () => {
  it('refuses the hand-off when the work changed and no replacement was accepted', async () => {
    const host = hostThat(async (input) => {
      await submit(input, FIRST);
      tree = 'tree-b';
    });
    const outcome = await engine().runActivity(spec(), host, context());
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.reason).toBe('invalid');
    expect(outcome.message).toContain(unreportedWorkMessage(SUBMIT));
  });

  it('refuses the hand-off after a refused replacement on a changed tree', async () => {
    const host = hostThat(async (input) => {
      await submit(input, FIRST);
      tree = 'tree-b';
      await submit(input, { note: 'refused' }).catch(vi.fn<() => void>());
    });
    const outcome = await engine().runActivity(spec(), host, context());
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.message).toContain(unreportedWorkMessage(SUBMIT));
  });

  it('delivers the accepted report when the tree cannot be read', async () => {
    const host = hostThat(async (input) => {
      await submit(input, FIRST);
      tree = null;
    });
    const outcome = await engine().runActivity(spec(), host, context());
    expect(outcome.delivered).toBe(true);
  });
});

describe('after a restart', () => {
  it('before the turn, on the same tree: the accepted report is delivered and the host is not asked', async () => {
    seedRecord(boundDraft(FIRST, 'tree-a'));
    const host = hostThat(() => Promise.resolve());
    const outcome = await engine().runActivity(spec(), host, context());
    expect(host.asked).toBe(0);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output.payload).toEqual(FIRST);
  });

  it('after an edit: the run is driven again and its replacement is delivered', async () => {
    seedRecord(boundDraft(FIRST, 'tree-a'));
    tree = 'tree-b';
    const host = hostThat((input) => submit(input, SECOND));
    const outcome = await engine().runActivity(spec(), host, context());
    expect(host.asked).toBe(1);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output.payload).toEqual(SECOND);
  });

  it('after a refused replacement: the first report is never handed over on the changed tree', async () => {
    seedRecord(boundDraft(FIRST, 'tree-a'));
    tree = 'tree-b';
    const host = hostThat((input) => submit(input, { note: 'refused' }).catch(vi.fn<() => void>()));
    const outcome = await engine().runActivity(spec(), host, context());
    expect(host.asked).toBe(1);
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.message).toContain(unreportedWorkMessage(SUBMIT));
  });

  it('a draft from before the binding keeps its recovery: delivered without asking the host', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(FIRST);
    seedRecord(draft.draftPatch());
    tree = 'tree-b';
    const host = hostThat(() => Promise.resolve());
    const outcome = await engine().runActivity(spec(), host, context());
    expect(host.asked).toBe(0);
    expect(outcome.delivered).toBe(true);
  });
});
