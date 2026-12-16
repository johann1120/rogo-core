// Nothing a panel member did is left out of the record (_plans/review-panels.md
// 5.3, Decisions): every audit fact type a single run emits, a member's run and
// the consolidator's run emit too, each carrying `panel: {role, key}` on its
// subject — a member its key, the consolidator none — and a single run's facts
// carry no panel at all. Through every seam a run's facts leave from, on the
// test app's fakes:
//
//   the activity interceptor        activity.started, activity.finished
//   the context gatherer            documents.delivered
//   the executor's attempt facts    step.attempt_started, git.delivered
//   the engine                      submit.rejected, gate.decided, review.decided
//   the agent's failure seam        harness.error, run.failed_over, agent.trace
//
// Each seam reads the panel from what it holds at that point: the activity's
// input (`ExecuteActivityInput.panel`), the gather's params, the record's own
// `inputData.panel`, the run's `AgentContext.panel`.

import type { AuditPanel } from '@rogo/audit-events';
import type { Context as ActivityContext } from '@temporalio/activity';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import type {
  RunResult,
  SubscriptionAttempt,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { recordFailedAttempt } from '../../src/agent-execution/infrastructure/agents/base-agent.js';
import type {
  PanelExecution,
  PanelInputData,
  PanelRunContext,
} from '../../src/change-requests/core/domain/activity-panel.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { getArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import type { ICrAttempts } from '../../src/change-requests/core/ports/CrStore.port.js';
import { getStepCommentService } from '../../src/change-requests/core/ports/StepCommentService.port.js';
import type {
  ActivityHost,
  EngineRunContext,
  ObtainInput,
  StructuredContract,
} from '../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  DraftState,
  toolWireName,
} from '../../src/change-requests/core/structured-contract/index.js';
import {
  emitGitDelivered,
  emitStepAttemptStarted,
} from '../../src/change-requests/infrastructure/agents/execution/attempt-facts.js';
import { activityRecordIdFor } from '../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { getDocumentCatalog } from '../../src/governance/core/ports/DocumentCatalog.port.js';
import type { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { AuditActivityInboundInterceptor } from '../../src/shared/infrastructure/temporal/auditInterceptor.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

let harness: TestHarness;

beforeEach(() => {
  harness = buildTestApp();
});

afterEach(() => {
  resetAllPorts();
});

// ── One run, in each of its three places ─────────────────────────────────────

interface Place {
  name: 'single' | 'member' | 'consolidator';
  // What the workflow puts on the activity's input.
  execution?: PanelExecution;
  // What the run records under `inputData.panel`.
  inputData?: PanelInputData;
  // What the executor sets on the agent's context, and the engine reads.
  run?: PanelRunContext;
  // What every fact the run emits must carry.
  tag?: AuditPanel;
}

const SINGLE: Place = { name: 'single' };
const MEMBER: Place = {
  name: 'member',
  execution: { role: 'member', key: 'm1', agentId: 'agent-m1' },
  inputData: { role: 'member', key: 'm1' },
  run: { role: 'member', key: 'm1' },
  tag: { role: 'member', key: 'm1' },
};
const CONSOLIDATOR: Place = {
  name: 'consolidator',
  execution: {
    role: 'consolidator',
    agentId: 'agent-c',
    assignmentId: 'assignment-1',
    level: 2,
    memberRecordIds: ['record-m1', 'record-m2'],
    panelKeys: ['m1', 'm2'],
  },
  inputData: {
    role: 'consolidator',
    keys: ['m1', 'm2'],
    memberRecordIds: ['record-m1', 'record-m2'],
    assignmentId: 'assignment-1',
    level: 2,
  },
  run: {
    role: 'consolidator',
    members: ['m1', 'm2'].map((key) => ({
      key,
      agentId: `agent-${key}`,
      agentName: key,
      family: 'anthropic',
      ranOnFamily: 'anthropic',
      recordId: `record-${key}`,
      stepKey: `default-cr-3--design_review_l2~${key}/cycle-1`,
      outputData: { decision: 'approved', structuredVerdict: { verdict: 'approve', note: 'ok' } },
    })),
  },
  tag: { role: 'consolidator' },
};

const TYPE = 'solution_architect';

// ── The interceptor ──────────────────────────────────────────────────────────

const temporal = {
  info: {
    activityId: '42',
    activityType: 'executeActivity',
    attempt: 1,
    workflowExecution: { workflowId: 'cr-abc', runId: 'run-1' },
  },
} as unknown as ActivityContext;

async function intercepted(place: Place, changeRequestId: string): Promise<void> {
  const interceptor = new AuditActivityInboundInterceptor(temporal, () => harness.audit);
  const input = {
    correlationId: 'corr-1',
    activityType: TYPE,
    changeRequestId,
    ...(place.execution !== undefined && { panel: place.execution }),
  };
  await interceptor.execute({ args: [input], headers: {} }, () => Promise.resolve('done'));
}

// ── The gatherer ─────────────────────────────────────────────────────────────

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

async function seedCrWithDocuments(): Promise<string> {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'A panel', requirements: 'R' },
    'tester',
  );
  const activity = harness.store.activities.get(TYPE);
  if (!activity) throw new Error(`seed missing ${TYPE}`);
  harness.store.activities.set(TYPE, {
    ...activity,
    contextRequirements: [{ kind: 'documents', mode: 'resolve' }] as unknown as Record<
      string,
      unknown
    >,
  });
  (getDocumentCatalog() as FakeDocumentCatalog).set(
    `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${cr.id}`,
    [],
  );
  return cr.id;
}

async function gathered(place: Place, changeRequestId: string): Promise<void> {
  await getContextGatherer().gather({
    correlationId: 'corr-1',
    activityType: TYPE,
    changeRequestId,
    activityRecordId: RECORD,
    stepKey: 'step-1/cycle-1',
    agentConfig: STUB_CONFIG,
    ...(place.execution !== undefined && { panel: place.execution }),
  });
}

// ── The executor's attempt facts ─────────────────────────────────────────────

const RECORD = 'record-1';

// The record as the executor wrote it before the attempt's facts, as the CR store's attempts
// read it back: its step key
// and, for a panel run, its `inputData.panel`.
function prismaWithRecord(place: Place): Pick<ICrAttempts, 'find'> {
  const record = {
    id: RECORD,
    status: 'running',
    startedAt: new Date(),
    errorMessage: null,
    inputData: {
      stepKey: 'step-1/cycle-1',
      ...(place.inputData !== undefined && { panel: place.inputData }),
    },
  };
  return { find: () => Promise.resolve([record as unknown as ActivityRecordRow]) };
}

async function attemptFacts(place: Place, changeRequestId: string): Promise<void> {
  await emitStepAttemptStarted(prismaWithRecord(place), {
    changeRequestId,
    activityRecordId: RECORD,
    activityType: TYPE,
    phaseId: null,
    stepId: 'step-1',
    stepKey: 'step-1/cycle-1',
    cycle: 1,
    temporalAttempt: 1,
    priorCommentCount: 0,
  });
  await emitGitDelivered({
    changeRequestId,
    activityRecordId: RECORD,
    activityType: TYPE,
    phaseId: null,
    repositoryId: TEST_IDS.repositoryId,
    headAtStart: null,
    deliveredSha: 'a1b2c3d4e5f6',
    ...(place.run !== undefined && { panel: place.run }),
  });
}

// ── The engine ───────────────────────────────────────────────────────────────

const schema = z.object({ verdict: z.enum(['approve', 'revise']), note: z.string().min(1) });
type Payload = z.infer<typeof schema>;
const SERVER = 'rogo_parity_test';
const SUBMIT = 'submit_parity_test';
const CONTRACT_ID = 'parity_test@1';

const reviewContract: StructuredContract<Payload, Record<string, never>> = {
  id: CONTRACT_ID,
  activityType: TYPE,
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
  gate: (payload) => (payload.note === 'forbidden' ? 'note is forbidden' : null),
  render: () => [],
  scenarios: ['minimal'],
  nullPayload: () => ({ verdict: 'approve', note: 'canned' }),
  toOutput: (payload) => ({
    shape: 'structured',
    summary: `verdict ${payload.verdict}`,
    contractId: CONTRACT_ID,
    payload,
    documents: [],
    decision: payload.verdict === 'approve' ? 'approved' : 'rejected',
    comments: payload.note,
  }),
  consolidate: {
    itemsOf: () => [],
    renderMembers: () => '',
    reviseBy: 'panel',
    owes: 'blockers',
    leadBlock: 'panel-consolidate.md',
  },
  allowedTools: [toolWireName(SERVER, SUBMIT)],
  disallowedTools: ['Write', 'Edit'],
};

// A model's two calls: one the gate refuses, one it accepts.
const refusedThenAccepted: ActivityHost = {
  obtainSubmission: async (input: ObtainInput) => {
    const tool = input.session.sessionTools.tools.find((t) => t.name === SUBMIT);
    if (tool === undefined) throw new Error('no submit tool');
    for (const payload of [
      { verdict: 'approve', note: 'forbidden' },
      { verdict: 'approve', note: 'sound' },
    ]) {
      try {
        await tool.handler(payload, {
          callId: payload.note,
          emitEvent: () => {
            // The engine's own facts are what this spec reads.
          },
          awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
        });
      } catch {
        // Refused; the engine recorded it.
      }
    }
    const payload = input.session.state.submitted();
    return payload === undefined
      ? { payload: undefined, degraded: false, reason: 'no_submit' }
      : { payload, degraded: false };
  },
};

async function judged(place: Place, changeRequestId: string): Promise<void> {
  harness.store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId,
    phaseId: null,
    activityType: TYPE,
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const context: EngineRunContext = {
    activityRecordId: RECORD,
    changeRequestId,
    phaseId: null,
    planPhaseId: null,
    activityType: TYPE,
    crNumber: 7,
    crSlug: 'panel',
    crTitle: 'A panel',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-panel',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-10',
    agentId: 'agent-1',
    ...(place.run !== undefined && { panel: place.run }),
  };
  const outcome = await createEngine({
    persister: getArtifactPersister(),
    comments: getStepCommentService(),
    audit: harness.audit,
  }).runActivity(
    { contract: reviewContract, activityRole: 'reviewer' },
    refusedThenAccepted,
    context,
  );
  expect(outcome.delivered).toBe(true);
}

// ── The agent's failure seam ─────────────────────────────────────────────────

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

const PARTIAL: RunResult = {
  finalText: '',
  sessionId: 'session-1',
  model: 'claude-sonnet-5-5',
  usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, cachedInputTokens: 0 },
  totalCostUsd: 0.01,
  numTurns: 1,
  durationMs: 900,
  stopReason: 'error',
  transcript: [],
  turns: [
    {
      index: 1,
      textBytes: 0,
      toolCalls: [{ toolUseId: 't1', name: 'Read', input: {}, resultSummary: 'x' }],
      startedAt: '2026-10-10T05:00:01.000Z',
      endedAt: '2026-10-10T05:00:01.500Z',
    },
  ],
};

const ATTEMPT: SubscriptionAttempt = {
  link: 0,
  harness: 'claude_code',
  model: 'claude-sonnet-5-5',
  error: new Error("You've hit your limit"),
  errorClass: 'exhausted',
  partial: PARTIAL,
  durationMs: 900,
};

async function failedOver(place: Place, changeRequestId: string): Promise<void> {
  const context = {
    correlationId: 'corr-1',
    activityType: TYPE,
    activityRecordId: RECORD,
    changeRequestId,
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-7-panel',
    stepKey: 'step-1/cycle-1',
    phase: null,
    agentConfig: config,
    ...(place.run !== undefined && { panel: place.run }),
  } as unknown as AgentContext;
  await recordFailedAttempt(config, context, ATTEMPT);
}

// ── Every fact, from every seam ──────────────────────────────────────────────

async function factsOf(place: Place): Promise<{ type: string; panel: AuditPanel | undefined }[]> {
  const changeRequestId = await seedCrWithDocuments();
  harness.audit.clear();
  await intercepted(place, changeRequestId);
  await gathered(place, changeRequestId);
  await attemptFacts(place, changeRequestId);
  await judged(place, changeRequestId);
  await failedOver(place, changeRequestId);
  return harness.audit.events.map((event) => ({ type: event.type, panel: event.subject.panel }));
}

const ALL_TYPES = [
  'activity.started',
  'activity.finished',
  'documents.delivered',
  'step.attempt_started',
  'git.delivered',
  'submit.rejected',
  'gate.decided',
  'review.decided',
  'harness.error',
  'agent.trace',
  'run.failed_over',
];

describe('a panel run emits every fact a single run does, tagged with its place', () => {
  it('a single run: every fact, none tagged', async () => {
    const facts = await factsOf(SINGLE);
    expect(new Set(facts.map((fact) => fact.type))).toEqual(new Set(ALL_TYPES));
    expect(facts.filter((fact) => fact.panel !== undefined)).toEqual([]);
  });

  it.each([
    MEMBER,
    CONSOLIDATOR,
  ])('a $name: the same facts, each carrying its panel', async (place) => {
    const single = (await factsOf(SINGLE)).map((fact) => fact.type);
    const facts = await factsOf(place);
    expect(facts.map((fact) => fact.type)).toEqual(single);
    expect(facts.filter((fact) => fact.panel === undefined).map((fact) => fact.type)).toEqual([]);
    expect(new Set(facts.map((fact) => JSON.stringify(fact.panel)))).toEqual(
      new Set([JSON.stringify(place.tag)]),
    );
  });

  it('the interceptor’s record id is still the Temporal identity’s, panel or not', async () => {
    const changeRequestId = await seedCrWithDocuments();
    harness.audit.clear();
    await intercepted(MEMBER, changeRequestId);
    expect(harness.audit.events.map((event) => event.subject.activityRecordId)).toEqual([
      activityRecordIdFor(temporal.info),
      activityRecordIdFor(temporal.info),
    ]);
  });
});
