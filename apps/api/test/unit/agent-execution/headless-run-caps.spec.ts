// _plans/settings-registry/step-execution-limits.md 3.2–3.5 — the headless run
// caps on `AgentContext.caps` reach the code that uses them.
//
// The executor reads them (execute-activity-caps.spec.ts); from here on they
// are numbers on the context. `model-agent` turns the margin into the runner's
// `softDeadlineAt` on the structured AND the prose path, hands the
// refused-submit and follow-up caps to the headless host, and the upstream-retry
// cap to the runner. A context without caps (no change request) keeps the code
// defaults: 5 minutes, 14 rejected submits, 5 fix-ups per check and 2 retries.
//
// The non-default cases run the real ACP runner against a scripted fake agent,
// so a cap is shown to change what the run DOES, not only what it is told.
//
// The turn cap (_plans/agent-run-caps-as-settings.md 2.1, 2.5): an agent with no
// cap of its own runs with the change request's frozen setting in its harness's
// unit — model turns on Claude Code, tool calls over ACP — and the runner is told
// which key it came from; a context with no caps, and a snapshot predating the
// keys, run with 1000 (Decided). The configHash hashes the effective cap.

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  AgentConfig,
  AgentContext,
  HeadlessRunCaps,
} from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import type {
  IHeadlessAgentRunner,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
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
import { frozenValue } from '../../../src/platform/core/domain/settings/frozen.js';
import { headlessRunCapsOf } from '../../../src/platform/core/domain/settings/headless-limits.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

// ── A minimal structured contract: one submit tool, nothing beyond zod ──────

const schema = z.object({ verdict: z.enum(['ok', 'changes']) });
type Payload = z.infer<typeof schema>;
const CONTRACT_ID = 'test_caps@1';
const SERVER = 'rogo_test_caps';
const SUBMIT = 'submit_test_caps';

function contract(): StructuredContract<Payload, Record<string, never>> {
  return {
    id: CONTRACT_ID,
    activityType: 'caps_review',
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
  };
}

const AGENT_CONFIG: AgentConfig = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-1',
  name: 'caps-agent',
  type: 'model',
});

const DEFAULT_CAPS: HeadlessRunCaps = {
  softDeadlineMarginMs: 300_000,
  maxRejectedSubmits: 14,
  maxFollowUps: 5,
  maxUpstreamRetries: 2,
};

function context(overrides: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'caps_review',
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 5,
    changeRequestTitle: 'Tighten caps',
    changeRequestSlug: 'tighten-caps',
    changeRequestBranch: 'feature/cr-5-tighten-caps',
    repositoryId: 'repo-1',
    repositoryName: 'sample-repo',
    worktreePath: '/data/worktrees/cr-5',
    crDocsDir: '/data/worktrees/cr-5/_rogo/change-requests/CR-5-tighten-caps',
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
    ...overrides,
  };
}

// The prose path: a document producer with no structured contract.
function proseContext(overrides: Partial<AgentContext> = {}): AgentContext {
  return context({
    activityType: 'prose_planner_fixture',
    activityRole: 'planner',
    structuredContract: null,
    ...overrides,
  });
}

function agentWith(runner: IHeadlessAgentRunner): ClaudeCodeHeadlessAgent {
  return new ClaudeCodeHeadlessAgent(AGENT_CONFIG, new FakePromptResolver(), runner);
}

// A runner that submits a valid verdict at once (structured path) or answers
// prose (prose path), recording what it was handed.
function submittingRunner(): FakeClaudeCodeRunner {
  const runner = new FakeClaudeCodeRunner();
  runner.setHandler(async (params, run) => {
    if (params.sessionTools !== undefined) await run.invokeTool(SUBMIT, { verdict: 'ok' });
    return { finalText: '# Plan\n\nDone.\n' };
  });
  return runner;
}

async function paramsOf(ctx: AgentContext) {
  const runner = submittingRunner();
  const result = await agentWith(runner).execute(ctx);
  expect(result.status).toBe('success');
  expect(runner.calls).toHaveLength(1);
  const params = runner.calls[0];
  if (params === undefined) throw new Error('the runner was never called');
  return params;
}

beforeEach(() => {
  const store = createInMemoryStore();
  store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'caps_review',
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
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerStepCommentService(new TestStepComments(store));
  registerAuditEmitter(new FakeAuditEmitter());
  registerSessionTracker(new FakeSessionTracker(store));
  registerActivityHeartbeat(new FakeActivityHeartbeat());
  registerStructuredContract(contract());
});

afterEach(() => {
  resetArtifactPersister();
  resetStepCommentService();
  resetAuditEmitter();
  resetSessionTracker();
  resetActivityHeartbeat();
  resetStructuredContracts();
});

// ── What the runner is handed ───────────────────────────────────────────────

describe('the caps on the RunParams', () => {
  it('structured path, the default fix-up allowance covers each completion check', async () => {
    const deadlineAt = Date.now() + 60 * 60_000;

    const params = await paramsOf(context({ deadlineAt, caps: DEFAULT_CAPS }));

    expect(params.maxRejectedSubmits).toBe(14);
    // Both end-turn checks get five fix-ups; the runner covers their total.
    expect(params.maxFollowUps).toBe(10);
    expect(params.maxUpstreamRetries).toBe(2);
    expect(params.softDeadlineAt).toBe(deadlineAt - 5 * 60_000);
  });

  it('prose path, the default caps: a 5-minute soft deadline and 2 upstream retries', async () => {
    const deadlineAt = Date.now() + 60 * 60_000;

    const params = await paramsOf(proseContext({ deadlineAt, caps: DEFAULT_CAPS }));

    expect(params.softDeadlineAt).toBe(deadlineAt - 5 * 60_000);
    expect(params.maxUpstreamRetries).toBe(2);
  });

  it('structured path, every cap overridden: each value reaches the runner', async () => {
    const deadlineAt = Date.now() + 60 * 60_000;

    const params = await paramsOf(
      context({
        deadlineAt,
        caps: {
          softDeadlineMarginMs: 10 * 60_000,
          maxRejectedSubmits: 2,
          maxFollowUps: 1,
          maxUpstreamRetries: 4,
        },
      }),
    );

    expect(params.softDeadlineAt).toBe(deadlineAt - 10 * 60_000);
    expect(params.maxRejectedSubmits).toBe(2);
    expect(params.maxFollowUps).toBe(2);
    expect(params.maxUpstreamRetries).toBe(4);
  });

  it('prose path, a 10-minute margin and 0 upstream retries reach the runner', async () => {
    const deadlineAt = Date.now() + 60 * 60_000;

    const params = await paramsOf(
      proseContext({
        deadlineAt,
        caps: { ...DEFAULT_CAPS, softDeadlineMarginMs: 10 * 60_000, maxUpstreamRetries: 0 },
      }),
    );

    expect(params.softDeadlineAt).toBe(deadlineAt - 10 * 60_000);
    expect(params.maxUpstreamRetries).toBe(0);
  });

  it.each([
    ['structured', context],
    ['prose', proseContext],
  ] as const)('%s path, a margin of 0: no soft deadline at all', async (_path, build) => {
    const deadlineAt = Date.now() + 60 * 60_000;

    const params = await paramsOf(
      build({ deadlineAt, caps: { ...DEFAULT_CAPS, softDeadlineMarginMs: 0 } }),
    );

    expect(params).not.toHaveProperty('softDeadlineAt');
  });

  it('no caps on the context: the registry defaults reach the runner', async () => {
    const deadlineAt = Date.now() + 60 * 60_000;

    const structured = await paramsOf(context({ deadlineAt }));
    const prose = await paramsOf(proseContext({ deadlineAt }));

    expect(structured.maxRejectedSubmits).toBe(14);
    expect(structured.maxFollowUps).toBe(10);
    expect(structured.softDeadlineAt).toBe(deadlineAt - 5 * 60_000);
    expect(structured.maxUpstreamRetries).toBe(2);
    expect(prose.softDeadlineAt).toBe(deadlineAt - 5 * 60_000);
    expect(prose.maxUpstreamRetries).toBe(2);
  });
});

// ── The turn cap, from the frozen setting ───────────────────────────────────

// A headless Claude Code agent and a dsh one with no cap of their own: the
// agent rows once Phase 3 drops `agents.max_turns`.
const CLAUDE_UNCAPPED: AgentConfig = {
  ...agentConfigFromProfile('headless-claude-sonnet-5-5', {
    id: 'agent-claude',
    name: 'caps-claude',
    type: 'model',
  }),
  maxTurns: null,
};
const DSH_UNCAPPED: AgentConfig = { ...AGENT_CONFIG, maxTurns: null };

// CR-5's snapshot: taken before the caps were settings, so it holds none of them.
const WITHOUT_THE_KEYS = { 'planning.step.maxDoesEntries': 12 };

// What `config`'s run hands its runner, and the configHash its session records.
async function runOf(config: AgentConfig, ctx: AgentContext) {
  const runner = submittingRunner();
  const result = await new ClaudeCodeHeadlessAgent(
    config,
    new FakePromptResolver(),
    runner,
  ).execute({ ...ctx, agentConfig: config });
  expect(result.status).toBe('success');
  const params = runner.calls[0];
  if (params === undefined) throw new Error('the runner was never called');
  return { params, configHash: result.session?.configHash };
}

describe('the turn cap on the RunParams', () => {
  it('Claude Code with no cap of its own: the frozen maxTurns, its soft share and its key', async () => {
    const { params } = await runOf(
      CLAUDE_UNCAPPED,
      context({ caps: { ...DEFAULT_CAPS, maxTurns: 7, maxToolCalls: 40 } }),
    );

    expect(params.maxTurns).toBe(7);
    expect(params.softMaxTurns).toBe(Math.floor(7 * 0.9));
    expect(params.softMaxTurns).toBe(6);
    expect(params.maxTurnsSetting).toBe('harnesses.headless.maxTurns');
  });

  it('an ACP harness with no cap of its own: the frozen maxToolCalls and its key', async () => {
    const { params } = await runOf(
      DSH_UNCAPPED,
      context({ caps: { ...DEFAULT_CAPS, maxTurns: 7, maxToolCalls: 40 } }),
    );

    expect(params.maxTurns).toBe(40);
    expect(params.softMaxTurns).toBe(36);
    expect(params.maxTurnsSetting).toBe('harnesses.headless.maxToolCalls');
  });

  it('no caps on the context: 1000, and a soft cap of 900', async () => {
    const { params } = await runOf(CLAUDE_UNCAPPED, context());

    expect(params.maxTurns).toBe(1000);
    expect(params.softMaxTurns).toBe(900);
    expect(params.maxTurnsSetting).toBe('harnesses.headless.maxTurns');
  });

  it('a change request whose snapshot predates the keys runs with 1000', async () => {
    const caps = headlessRunCapsOf((setting) => frozenValue(WITHOUT_THE_KEYS, setting));

    const { params } = await runOf(CLAUDE_UNCAPPED, context({ caps }));

    expect(params.maxTurns).toBe(1000);
    expect(params.softMaxTurns).toBe(900);
  });

  it('caps carrying no turn cap (a legacy shape): 1000', async () => {
    const { params } = await runOf(CLAUDE_UNCAPPED, context({ caps: DEFAULT_CAPS }));

    expect(params.maxTurns).toBe(1000);
  });

  it('a fixed cap of its own: no setting overrides it, and none is named', async () => {
    const fixed: AgentConfig = { ...CLAUDE_UNCAPPED, maxTurns: 25 };

    const { params } = await runOf(fixed, context({ caps: { ...DEFAULT_CAPS, maxTurns: 7 } }));

    expect(params.maxTurns).toBe(25);
    expect(params.maxTurnsSetting).toBeNull();
  });

  it('the configHash hashes the effective cap: 7 and 1000 differ', async () => {
    const seven = await runOf(CLAUDE_UNCAPPED, context({ caps: { ...DEFAULT_CAPS, maxTurns: 7 } }));
    const thousand = await runOf(CLAUDE_UNCAPPED, context());
    const thousandAgain = await runOf(
      CLAUDE_UNCAPPED,
      context({ caps: { ...DEFAULT_CAPS, maxTurns: 1000 } }),
    );

    expect(seven.configHash).toMatch(/^sha256:[0-9a-f]{12}$/);
    expect(seven.configHash).not.toBe(thousand.configHash);
    expect(thousandAgain.configHash).toBe(thousand.configHash);
  });
});

// ── What the caps do, on the real ACP runner ────────────────────────────────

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

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// The real ACP runner over a scripted fake agent; `runs` keeps what each run
// returned, so a spec can read why it stopped.
function acpRunner(script: FakeScript) {
  const fake = createFakeAcpAgent({ script });
  const acp = new AcpHeadlessRunner(
    { profile, routes: routesThrough('ollama'), host, dataDir: '/data', spawn: () => fake.spawn() },
    silentLogger,
  );
  const runs: RunResult[] = [];
  const runner: IHeadlessAgentRunner = {
    run: async (params) => {
      const result = await acp.run(params);
      runs.push(result);
      return result;
    },
  };
  return { fake, runner, runs };
}

// A turn that sends the same refused payload `count` times.
function refusedSubmits(count: number): FakeScript[number] {
  return [
    ...Array.from({ length: count }, () => ({
      kind: 'mcpCall' as const,
      tool: SUBMIT,
      args: { verdict: 'maybe' },
    })),
    { kind: 'end', stopReason: 'end_turn' },
  ];
}

// A turn that ends in prose, without the submit.
const prose: FakeScript[number] = [
  { kind: 'text', text: 'Submitting the verdict.' },
  { kind: 'end', stopReason: 'end_turn' },
];

describe('a non-default cap changes what the run does', () => {
  it('maxRejectedSubmits 2: the run is stopped at the second refusal and the step fails', async () => {
    const { fake, runner, runs } = acpRunner([refusedSubmits(10)]);

    const result = await agentWith(runner).execute(
      context({ caps: { ...DEFAULT_CAPS, maxRejectedSubmits: 2 } }),
    );

    expect(result.status).toBe('failed');
    expect(runs.map((run) => run.stopReason)).toEqual(['rejected_submits']);
    // Stopped AT the ceiling, not run out to the end of the script.
    const refused = (runs[0]?.turns ?? [])
      .flatMap((turn) => turn.toolCalls)
      .filter((call) => call.name.endsWith(SUBMIT) && call.isError === true);
    expect(refused.length).toBeGreaterThanOrEqual(2);
    expect(refused.length).toBeLessThan(10);
    expect(fake.prompts).toHaveLength(1);
  });

  it('maxFollowUps 1: one follow-up, then the step fails', async () => {
    const { fake, runner } = acpRunner([prose, prose, prose, prose, prose]);

    const result = await agentWith(runner).execute(
      context({ caps: { ...DEFAULT_CAPS, maxFollowUps: 1 } }),
    );

    expect(result.status).toBe('failed');
    // The first prompt, then exactly one follow-up on the same session.
    expect(fake.prompts).toHaveLength(2);
    expect(fake.sessions.size).toBe(1);
  });

  it('the default maxFollowUps (5): five follow-ups before the step fails', async () => {
    const { fake, runner } = acpRunner([prose, prose, prose, prose, prose, prose, prose]);

    const result = await agentWith(runner).execute(context({ caps: DEFAULT_CAPS }));

    expect(result.status).toBe('failed');
    expect(fake.prompts).toHaveLength(6);
  });
});
