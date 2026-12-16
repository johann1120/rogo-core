// The progress mark (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6a "Progress is recorded"): what moves `activity_records.last_progress_at`
// while a headless step works, so a quiet step can be told from a busy one.
//
// Throttled to one write per record every 30 s, the first event always
// writing; a failed write is logged and never fails the step. And the seam it
// hangs on is real: an ACP run's turns and tool calls reach it through the
// model agent's `onProgress`, the same callback that heartbeats.

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { registerSessionTracker } from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { registerActivityHeartbeat } from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import type { ICrAttempts } from '../../../src/change-requests/core/ports/CrStore.port.js';
import type { IPromptResolver } from '../../../src/change-requests/core/ports/PromptResolver.port.js';
import {
  CrStoreProgressMarks,
  PROGRESS_MARK_INTERVAL_MS,
} from '../../../src/change-requests/infrastructure/agents/execution/progress-mark.js';
import { getLogger } from '../../../src/logger.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

type UpdateWhile = ICrAttempts['updateWhile'];

// The CR store's attempts, `updateWhile` the given mock.
function attemptsWith(updateWhile: UpdateWhile): () => Pick<ICrAttempts, 'updateWhile'> {
  return () => ({ updateWhile });
}

function written(): ReturnType<typeof vi.fn<UpdateWhile>> {
  return vi.fn<UpdateWhile>(() => Promise.resolve(1));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CrStoreProgressMarks', () => {
  it('writes on the first event, moving only a record still running', async () => {
    const updateMany = written();
    const mark = new CrStoreProgressMarks(attemptsWith(updateMany), () => 1000).forRecord('rec-1');

    mark();

    await vi.waitFor(() => {
      expect(updateMany).toHaveBeenCalledTimes(1);
    });
    expect(updateMany).toHaveBeenCalledWith(['rec-1'], ['in_progress'], {
      lastProgressAt: new Date(1000),
    });
  });

  it('writes at most once every 30 s, however many events arrive', async () => {
    const updateMany = written();
    let now = 0;
    const mark = new CrStoreProgressMarks(attemptsWith(updateMany), () => now).forRecord('rec-1');

    for (const at of [0, 5000, 29_999, 30_000, 45_000, 59_999, 60_000, 60_001]) {
      now = at;
      mark();
    }

    await vi.waitFor(() => {
      expect(updateMany).toHaveBeenCalledTimes(3);
    });
    expect(updateMany.mock.calls.map((call) => call[2])).toEqual([
      { lastProgressAt: new Date(0) },
      { lastProgressAt: new Date(PROGRESS_MARK_INTERVAL_MS) },
      { lastProgressAt: new Date(2 * PROGRESS_MARK_INTERVAL_MS) },
    ]);
  });

  it('a new run of the record writes on its own first event', async () => {
    const updateMany = written();
    const marks = new CrStoreProgressMarks(attemptsWith(updateMany), () => 1000);

    marks.forRecord('rec-1')();
    marks.forRecord('rec-1')();

    await vi.waitFor(() => {
      expect(updateMany).toHaveBeenCalledTimes(2);
    });
  });

  it('logs a failed write and never throws into the run', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const updateMany = vi.fn<UpdateWhile>(() => Promise.reject(new Error('connection reset')));
    const mark = new CrStoreProgressMarks(attemptsWith(updateMany), () => 1000).forRecord('rec-1');

    expect(() => {
      mark();
    }).not.toThrow();

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        {
          activityRecordId: 'rec-1',
          err: expect.objectContaining({ message: 'connection reset' }),
        },
        'progress_mark.write.failed',
      );
    });
  });
});

// ── An ACP run, through the model agent ─────────────────────────────────────

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

// A launch profile for the fake agent: nothing on disk, no config options.
const fakeProfile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map([['bash', 'Bash']]),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

const prompts = {
  resolveWithMeta: () =>
    Promise.resolve({
      text: 'plan the phase',
      promptHash: 'sha256:000000000000',
      templateSha: '0000000000000000000000000000000000000000',
      source: 'global',
    }),
} as unknown as IPromptResolver;

// A prose document producer: the model agent's plainest headless path.
function context(): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'prose_planner_fixture',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 'Refresh README status stamp',
    changeRequestSlug: 'refresh-readme-status-stamp',
    changeRequestBranch: 'feature/cr-7-refresh-readme-status-stamp',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-7-refresh-readme-status-stamp',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-phase-0--prose_planner_fixture/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
  };
}

describe('an ACP run moves last_progress_at', () => {
  let host: SessionToolHttpHost;
  let heartbeat: FakeActivityHeartbeat;
  beforeAll(async () => {
    host = new SessionToolHttpHost(silentLogger);
    await host.start();
  });
  afterAll(async () => {
    await host.close();
  });
  beforeEach(() => {
    heartbeat = new FakeActivityHeartbeat();
    registerSessionTracker(new FakeSessionTracker(createInMemoryStore()));
    registerActivityHeartbeat(heartbeat);
  });

  it('on its tool calls and assistant messages, each one the heartbeat sees', async () => {
    const updateMany = written();
    // The clock moves 31 s on every read, so no event is throttled: every
    // progress event that reaches the mark writes once.
    let clock = 0;
    const marks = new CrStoreProgressMarks(attemptsWith(updateMany), () => {
      clock += PROGRESS_MARK_INTERVAL_MS + 1000;
      return clock;
    });
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'toolCall', title: 'bash' },
          { kind: 'toolCall', title: 'bash' },
          { kind: 'text', text: '# Phase 1 — Add/refresh README Status section\n' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const runner = new AcpHeadlessRunner(
      {
        profile: fakeProfile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );
    const agent = new ClaudeCodeHeadlessAgent(config, prompts, runner, marks);

    const result = await agent.execute(context());

    expect(result.status).toBe('success');
    const kinds = heartbeat.beats.map((b) => (b as { kind: string }).kind);
    expect(kinds.filter((k) => k === 'tool_use')).toHaveLength(2);
    expect(kinds).toContain('assistant');
    await vi.waitFor(() => {
      expect(updateMany).toHaveBeenCalledTimes(heartbeat.beats.length);
    });
    for (const [ids, statuses] of updateMany.mock.calls) {
      expect([ids, statuses]).toEqual([['rec-1'], ['in_progress']]);
    }
  });
});
