// What is stored for a step the headless host stopped `no_progress`
// (_plans/one-citation-reader-and-shared-helpers.md 1.4): the same surfaces a run the ACP runner
// stopped `rejected_submits` is stored on, each saying `no_progress` where that one says
// `rejected_submits` — the run's `harness.run.end` line, the step's `agent_sessions.stop_reason`,
// the attempt `explain_cr` puts together from it, the session driver's end (`failed`, as a
// refused-submit loop's) and the `harness.error` fact. Nothing reads `end_turn` or `delivered` for
// a run that delivered nothing.
//
// The whole chain is real but the model: the agent (`model-agent`), the engine and its submit tool,
// the headless host, the session driver of the step's seat, and the ACP runner over a scripted
// fake agent.

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  AgentConfig,
  AgentContext,
  HeadlessRunCaps,
} from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { seatSessionKey } from '../../../src/agent-execution/core/domain/session-anchor.js';
import type { SessionSeat } from '../../../src/agent-execution/core/domain/session-seat.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  type IHeadlessAgentRunner,
  type RunResult,
  withHostStop,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import {
  registerSessionLeaseStore,
  resetSessionLeaseStore,
} from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { IDENTICAL_RESUBMIT_NOTE } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  attemptOf,
  attemptSentence,
} from '../../../src/change-requests/core/agent-interface/attempt.js';
import { classifyFailure } from '../../../src/change-requests/core/domain/failure-class.js';
import {
  registerActivityHeartbeat,
  resetActivityHeartbeat,
} from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  DraftState,
  registerStructuredContract,
  resetStructuredContracts,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const schema = z.object({ verdict: z.enum(['ok', 'changes']) });
type Payload = z.infer<typeof schema>;
const CONTRACT_ID = 'test_no_progress@1';
const SERVER = 'rogo_test_no_progress';
const SUBMIT = 'submit_test_no_progress';
const RECORD = 'record-1';
const FINDING =
  'The verdict cites `plan.yaml#P1.S5`, which the check cannot read. Cite a place that exists.';

// One submit tool and one completion check that, on any accepted payload, finds the same thing.
function contract(): StructuredContract<Payload, Record<string, never>> {
  return {
    id: CONTRACT_ID,
    activityType: 'no_progress_review',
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
              description: 'Submit the verdict. THIS CALL is the deliverable.',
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
    gate: () => null,
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'ok' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `Verdict: ${payload.verdict}`,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT), 'Read'],
    disallowedTools: ['Write', 'Edit'],
    completionChecks: [
      {
        id: 'review.cited-section',
        check: (ctx) =>
          ctx.submitted === undefined
            ? null
            : { checkId: 'review.cited-section', message: FINDING },
      },
    ],
  };
}

const AGENT_CONFIG: AgentConfig = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-1',
  name: 'no-progress-agent',
  type: 'model',
});

const SEAT: SessionSeat = {
  changeRequestId: 'cr-1',
  stepId: 'physical--no_progress_review',
  phaseId: null,
  cycle: 1,
  activityType: 'no_progress_review',
  member: null,
};

function context(caps: HeadlessRunCaps): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'no_progress_review',
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    changeRequestNumber: 12,
    changeRequestTitle: 'Plan the release',
    changeRequestSlug: 'plan-the-release',
    changeRequestBranch: 'feature/cr-12-plan-the-release',
    repositoryId: 'repo-1',
    repositoryName: 'sample-repo',
    worktreePath: '/data/worktrees/cr-12',
    crDocsDir: '/data/worktrees/cr-12/_rogo/change-requests/CR-12-plan-the-release',
    activityRole: 'reviewer',
    activityOutputShape: 'document',
    structuredContract: CONTRACT_ID,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: AGENT_CONFIG,
    caps,
    // The step's seat: its run is a drive of the seat's session, through the session driver.
    seat: SEAT,
  };
}

const CAPS: HeadlessRunCaps = {
  softDeadlineMarginMs: 300_000,
  maxRejectedSubmits: 14,
  maxFollowUps: 5,
  maxUpstreamRetries: 2,
};

const profile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map(),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

let toolHost: SessionToolHttpHost;
beforeAll(async () => {
  toolHost = new SessionToolHttpHost(silentLogger);
  await toolHost.start();
});
afterAll(async () => {
  await toolHost.close();
});

// The real ACP runner over a scripted fake agent: what each run returned, and every line it wrote.
function acpRunner(script: FakeScript) {
  const fake = createFakeAcpAgent({ script });
  const lines: { msg: string; fields: Record<string, unknown> }[] = [];
  const write = (fields: Record<string, unknown>, msg: string) => lines.push({ msg, fields });
  const logger = { warn: write, info: write, error: write, debug: noop } as unknown as Logger;
  const acp = new AcpHeadlessRunner(
    {
      profile,
      routes: routesThrough('ollama'),
      host: toolHost,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    logger,
  );
  const runs: RunResult[] = [];
  const runner: IHeadlessAgentRunner = {
    run: async (params) => {
      const result = await acp.run(params);
      runs.push(result);
      return result;
    },
  };
  return { fake, runner, runs, said: (msg: string) => lines.filter((l) => l.msg === msg) };
}

// A turn that submits `verdict` and ends.
function submits(args: Record<string, unknown>, count = 1): FakeScript[number] {
  return [
    ...Array.from({ length: count }, () => ({ kind: 'mcpCall' as const, tool: SUBMIT, args })),
    { kind: 'end', stopReason: 'end_turn' },
  ];
}

let store: InMemoryStore;
let audit: FakeAuditEmitter;
let anchors: InMemoryHostedSessionStore;

beforeEach(() => {
  store = createInMemoryStore();
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'no_progress_review',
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
  audit = new FakeAuditEmitter();
  const leases = new InMemorySessionLeaseStore();
  anchors = new InMemoryHostedSessionStore(() => leases);
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerStepCommentService(new TestStepComments(store));
  registerAuditEmitter(audit);
  registerSessionTracker(new FakeSessionTracker(store));
  registerActivityHeartbeat(new FakeActivityHeartbeat());
  registerSessionLeaseStore(leases);
  registerHostedSessionStore(anchors);
  registerStructuredContract(contract());
});

afterEach(() => {
  resetArtifactPersister();
  resetStepCommentService();
  resetAuditEmitter();
  resetSessionTracker();
  resetActivityHeartbeat();
  resetSessionLeaseStore();
  resetHostedSessionStore();
  resetStructuredContracts();
});

// The step's stored attempt, read as `PrismaCrAttemptReader` reads its rows.
function storedAttempt() {
  const sessions = [...store.agentSessions.values()]
    .filter((row) => row.activityRecordId === RECORD)
    .map((row) => ({
      harness: row.harness ?? null,
      model: row.answeredModel ?? row.model ?? null,
      stopReason: row.stopReason ?? null,
      numTurns: row.numTurns ?? null,
      costUsd: row.apiCostUsd ?? null,
      startedAt: row.startedAt,
    }));
  const attempt = attemptOf({
    activityRecordId: RECORD,
    status: 'failed',
    errorDetail: null,
    submitAttempts: null,
    submitRejections: null,
    sessions,
    turnsRecorded: 0,
    toolCalls: [],
  });
  if (attempt === null) throw new Error('no attempt stored');
  return attempt;
}

describe('a step the host stopped `no_progress` is stored as stopped `no_progress`', () => {
  // The same accepted verdict three turns running, the same finding each time: the host stops the
  // run on the third. Beside it, the refused-submit loop the ACP runner stops: the surfaces match.
  it.each([
    {
      stop: 'no_progress',
      script: [submits({ verdict: 'ok' }), submits({ verdict: 'ok' }), submits({ verdict: 'ok' })],
      caps: CAPS,
    },
    {
      stop: 'rejected_submits',
      script: [submits({ verdict: 'maybe' }, 10)],
      caps: { ...CAPS, maxRejectedSubmits: 2 },
    },
  ] as const)('$stop: the run end, the session row, the attempt, the session end and the harness.error fact', async ({
    stop,
    script,
    caps,
  }) => {
    const { fake, runner, runs, said } = acpRunner(script.map((turn) => [...turn]));
    const agent = new ClaudeCodeHeadlessAgent(AGENT_CONFIG, new FakePromptResolver(), runner);

    const result = await agent.execute(context(caps));

    // The step failed on it, through the ceiling path, the doer's.
    expect(result.status).toBe('failed');
    const reason = (result.outputData as { reason?: unknown }).reason;
    expect(reason).toBe(stop);
    expect(classifyFailure({ at: 'agent_result', status: 'failed', reason: stop }).kind).not.toBe(
      'unknown',
    );
    // The runner's own result and its end line.
    expect(runs.map((run) => run.stopReason)).toEqual([stop]);
    expect(said('harness.run.end').map((line) => line.fields['stopReason'])).toEqual([stop]);
    // The step's session row, and the attempt `explain_cr` reads from it.
    const attempt = storedAttempt();
    expect(attempt.stopReason).toBe(stop);
    expect(attemptSentence(attempt)).toContain(`ended ${stop} after`);
    // The seat's session ended as a failure, never `delivered`.
    expect(anchors.rows.get(seatSessionKey(SEAT))?.endReason).toBe('failed');
    // The harness.error fact names it.
    expect(audit.ofType('harness.error').map((fact) => fact.payload.stopReason)).toEqual([stop]);
    if (stop === 'no_progress') {
      // Told the finding, then told it was a repeat; nothing after the third.
      expect(fake.prompts).toHaveLength(3);
      expect(fake.prompts[1]).toContain(FINDING);
      expect(fake.prompts[2]).toContain(IDENTICAL_RESUBMIT_NOTE);
      expect(result.errorMessage).not.toContain('before calling');
    }
  });

  it('a run that ends its turn with no stop of the caller’s keeps `end_turn`; a cap keeps its own name', () => {
    expect(withHostStop('end_turn', {})).toBe('end_turn');
    expect(withHostStop('end_turn', { hostStop: () => null })).toBe('end_turn');
    expect(withHostStop('end_turn', { hostStop: () => 'no_progress' })).toBe('no_progress');
    expect(withHostStop('max_turns', { hostStop: () => 'no_progress' })).toBe('max_turns');
    expect(withHostStop('stepped_in', { hostStop: () => 'no_progress' })).toBe('stepped_in');
  });
});
